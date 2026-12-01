"""Insert the Phase 0 step 3 run-log assertions into the local Postgres suite.

One-shot: the workflow that calls this deletes it together with itself after the
commit. Refuses to run twice and refuses if the marker is not unique, so it can
never silently corrupt the suite.
"""

from pathlib import Path
import sys

path = Path(sys.argv[1] if len(sys.argv) > 1 else "supabase/tests/local/postgres_suite.mjs")
suite = path.read_text()

if "phase 0, step 3: the run log" in suite.lower():
    print("already patched")
    raise SystemExit(0)

marker = r"  console.log(`\n${passed} passed, ${failures.length} failed`);"
if suite.count(marker) != 1:
    raise SystemExit(f"marker count is {suite.count(marker)}, expected 1")

block = r"""  // --- Phase 0, step 3: the run log -----------------------------------------
  const runA = one(
    await client.query(
      `insert into public.runs (owner_id, goal) values ($1, 'phase 0 run log smoke test') returning id, status`,
      [ownerA],
    ),
  );
  check('A run starts in status running', runA.status === 'running');

  await client.query(
    `insert into public.steps (owner_id, run_id, idx, kind, content)
     values ($1, $2, 0, 'model', '{"text":"hello"}'::jsonb)`,
    [ownerA, runA.id],
  );
  await expectError(
    'A duplicate step index inside one run is refused',
    () =>
      client.query(
        `insert into public.steps (owner_id, run_id, idx, kind, content)
         values ($1, $2, 0, 'tool', '{}'::jsonb)`,
        [ownerA, runA.id],
      ),
    'duplicate',
  );

  await client.query(
    `insert into public.tool_calls (owner_id, run_id, tool, input, output, risk, ok, duration_ms, idempotency_key)
     values ($1, $2, 'web_search', '{"query":"x"}'::jsonb, '{"count":1}'::jsonb, 'read', true, 12, 'tool:owner-a:1')`,
    [ownerA, runA.id],
  );
  await expectError(
    'The same idempotency key twice for one owner is refused',
    () =>
      client.query(
        `insert into public.tool_calls (owner_id, run_id, tool, idempotency_key)
         values ($1, $2, 'web_search', 'tool:owner-a:1')`,
        [ownerA, runA.id],
      ),
    'duplicate',
  );

  await client.query(
    `insert into public.approvals (owner_id, run_id, tool_call) values ($1, $2, '{"tool":"send_email"}'::jsonb)`,
    [ownerA, runA.id],
  );
  await expectError(
    'An approval with an unknown status is refused',
    () =>
      client.query(
        `insert into public.approvals (owner_id, run_id, tool_call, status)
         values ($1, $2, '{}'::jsonb, 'maybe')`,
        [ownerA, runA.id],
      ),
    'check constraint',
  );

  const runB = one(
    await client.query(
      `insert into public.runs (owner_id, goal) values ($1, 'another owner run log') returning id`,
      [ownerB],
    ),
  );
  await client.query(
    `insert into public.steps (owner_id, run_id, idx, kind, content)
     values ($1, $2, 0, 'note', '{}'::jsonb)`,
    [ownerB, runB.id],
  );

  const crossOwnerRuns = one(
    await asOwner(ownerB, 'select count(*)::int as n from public.runs where owner_id = $1', [ownerA]),
  );
  check('Another owner cannot read a run through RLS', crossOwnerRuns.n === 0);

  const crossOwnerSteps = one(
    await asOwner(ownerB, 'select count(*)::int as n from public.steps where run_id = $1', [runA.id]),
  );
  check('Another owner cannot read a run\'s steps', crossOwnerSteps.n === 0);

  const foreignInsert = await asOwner(ownerB, 'select 1 from public.runs limit 1').catch(() => null);
  check('RLS lets an owner query its own tables', Boolean(foreignInsert));

  await expectError(
    'An owner cannot delete run history from the app',
    () => asOwner(ownerA, 'delete from public.runs where id = $1', [runA.id]),
    'permission denied',
  );

  await client.query('delete from public.runs where id = $1', [runB.id]);
  const orphanSteps = one(
    await client.query('select count(*)::int as n from public.steps where run_id = $1', [runB.id]),
  );
  check('Deleting a run removes its steps', orphanSteps.n === 0);

"""

path.write_text(suite.replace(marker, block + marker))
print("patched")
