import { resolveCaller } from '../_shared/auth.ts';
import { fail, json, methodNotAllowed, preflight } from '../_shared/http.ts';
import {
  loopUrgency,
  pipelineUrgency,
  type LoopSnapshot,
  type PipelineSnapshot,
} from '../_shared/loop-policy.ts';
import { adminClient, SERVICE_VERSION } from '../_shared/supabase.ts';
import { runQueue } from '../_shared/worker.ts';

/**
 * Scheduler.
 *
 * Runs on a cron trigger with the shared secret (or the service role), never
 * from the phone. Each tick:
 *   1. enqueues one recovery sweep per owner, idempotent within a 5-minute bucket
 *   2. reads one owner snapshot and queues a Phase 8 company cycle only when the
 *      snapshot shows work; urgent customer work bypasses the idle backoff
 *   3. drains the queue itself, so work advances even when the app is closed
 *
 * An idle owner therefore costs a read-only snapshot per minute and writes no
 * job, cycle row or event. The employee does not sit in the database.
 */

const SWEEP_BUCKET_MS = 5 * 60 * 1000;
const LOOP_BUCKET_MS = 60 * 1000;
const INBOX_BUCKET_MS = 10 * 60 * 1000;

const BACKOFF_MINUTES: Record<string, number> = {
  action: 1,
  blocked: 30,
  idle: 60,
  error: 15,
};

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  if (req.method !== 'POST') return methodNotAllowed();

  const caller = await resolveCaller(req);
  if (!caller) return fail('Not authorized.', 401);
  if (caller.mode === 'user') {
    return fail('The scheduler runs with the cron secret or the service role.', 403);
  }

  try {
    const admin = adminClient();
    const sweepBucket = Math.floor(Date.now() / SWEEP_BUCKET_MS);
    const loopBucket = Math.floor(Date.now() / LOOP_BUCKET_MS);

    const { data: owners, error } = await admin
      .from('business_settings')
      .select('owner_id, autonomy_mode');
    if (error) throw new Error(`Could not list owners: ${error.message}`);

    let enqueued = 0;
    let loops = 0;
    let idle = 0;

    for (const row of owners ?? []) {
      const owner = row as { owner_id: string; autonomy_mode: string };

      const { error: enqueueError } = await admin.rpc('enqueue_agent_job', {
        p_kind: 'system.health_sweep',
        p_payload: { scheduledBy: 'scheduler', bucket: sweepBucket },
        p_idempotency_key: `health_sweep:${sweepBucket}`,
        p_run_after: new Date().toISOString(),
        p_priority: 200,
        p_owner_id: owner.owner_id,
      });

      if (enqueueError) {
        throw new Error(`Could not enqueue the sweep for ${owner.owner_id}: ${enqueueError.message}`);
      }

      enqueued += 1;

      if (owner.autonomy_mode === 'paused') continue;

      // A reply is a live customer. Poll the inbox on its own cadence so a
      // missing webhook cannot hide a reply; the job itself never sends.
      const inboxBucket = Math.floor(Date.now() / INBOX_BUCKET_MS);
      const { error: inboxError } = await admin.rpc('enqueue_agent_job', {
        p_kind: 'closer.check_inbox',
        p_payload: { scheduledBy: 'scheduler', bucket: inboxBucket },
        p_idempotency_key: `check_inbox:${inboxBucket}`,
        p_priority: 150,
        p_owner_id: owner.owner_id,
      });

      if (inboxError) {
        throw new Error(`Could not enqueue the inbox check for ${owner.owner_id}: ${inboxError.message}`);
      }

      // One pending cycle at a time. A slow worker would otherwise let ticks pile
      // identical orchestration jobs on top of each other.
      const { data: inFlight, error: inFlightError } = await admin
        .from('agent_jobs')
        .select('id')
        .eq('owner_id', owner.owner_id)
        .eq('kind', 'nova.orchestrate')
        .in('status', ['queued', 'running'])
        .limit(1);

      if (inFlightError) {
        throw new Error(`Could not check the company cycle for ${owner.owner_id}: ${inFlightError.message}`);
      }

      if ((inFlight ?? []).length > 0) continue;

      const { data: snapshotData, error: snapshotError } = await admin.rpc('nova_loop_snapshot', {
        p_owner_id: owner.owner_id,
      });

      if (snapshotError) {
        throw new Error(`Could not read the company snapshot for ${owner.owner_id}: ${snapshotError.message}`);
      }

      const urgency = loopUrgency(snapshotData as LoopSnapshot);

      // Drafts the loop may send, and accepted quotes waiting for a payment
      // link, are not in the Phase 8 snapshot. Read them only when the loop
      // would otherwise stay asleep.
      let work = urgency.work;
      let urgent = urgency.urgent;

      if (!work) {
        const { data: pipelineData, error: pipelineError } = await admin.rpc(
          'nova_pipeline_snapshot',
          { p_owner_id: owner.owner_id },
        );

        if (pipelineError) {
          throw new Error(
            `Could not read the pipeline snapshot for ${owner.owner_id}: ${pipelineError.message}`,
          );
        }

        const pipeline = pipelineUrgency(pipelineData as PipelineSnapshot);
        work = pipeline.work;
        urgent = pipeline.urgent;
      }

      if (!work) {
        idle += 1;
        continue;
      }

      // A recurring blocker or an empty discovery day must not write a row every
      // minute. Anything a customer is waiting on is urgent and ignores this.
      if (!urgent) {
        const { data: lastCycle, error: lastError } = await admin
          .from('company_cycles')
          .select('status, created_at')
          .eq('owner_id', owner.owner_id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (lastError) {
          throw new Error(`Could not read the last company cycle for ${owner.owner_id}: ${lastError.message}`);
        }

        const backoff = lastCycle ? BACKOFF_MINUTES[String(lastCycle.status)] ?? 0 : 0;
        const since = lastCycle ? Date.now() - Date.parse(String(lastCycle.created_at)) : Infinity;

        if (backoff > 0 && since < backoff * 60_000) {
          idle += 1;
          continue;
        }
      }

      const { error: loopError } = await admin.rpc('enqueue_agent_job', {
        p_kind: 'nova.orchestrate',
        p_payload: { scheduledBy: 'scheduler', cycleKey: `scheduler:${loopBucket}`, bucket: loopBucket },
        p_idempotency_key: `nova_loop:${loopBucket}`,
        p_run_after: new Date().toISOString(),
        p_priority: 120,
        p_owner_id: owner.owner_id,
      });

      if (loopError) {
        throw new Error(`Could not enqueue the company cycle for ${owner.owner_id}: ${loopError.message}`);
      }

      loops += 1;
    }

    const run = await runQueue({
      admin,
      workerId: `scheduler-${crypto.randomUUID()}`,
      limit: 10,
      ownerId: null,
    });

    return json({
      ok: true,
      version: SERVICE_VERSION,
      owners: owners?.length ?? 0,
      enqueued,
      loops,
      idle,
      run,
    });
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return fail(message, 500);
  }
});
