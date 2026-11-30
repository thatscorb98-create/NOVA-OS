/**
 * Phase 8 loop policy.
 *
 * The scheduler reads one snapshot per owner per minute, but it only queues a
 * `nova.orchestrate` cycle when the snapshot shows work. That keeps an idle
 * company to one read-only check instead of a job, a cycle row and an event
 * every minute.
 *
 * `urgent` means a customer or a paid order is waiting. It always bypasses the
 * idle backoff, so slowing the idle cadence can never delay due work. Discovery
 * is deliberately not urgent: it is checked on the backoff and at most once per
 * UTC day.
 */

export interface LoopNext {
  followUpId: string | null;
  replyEventId: number | null;
  production: { jobId: string; version: number } | null;
  delivery: { jobId: string; deliverableId: string } | null;
  approvedMessageId: string | null;
  leadId: string | null;
  deliveredMessageId: string | null;
}

export interface LoopCounts {
  leadsTotal: number;
  leadsQualified: number;
  leadsToday: number;
  leadsWithoutOutreach: number;
  draftsPending: number;
  approvedReady: number;
  dueFollowUps: number;
  repliesUndrafted: number;
  dealsReady: number;
  productionQueued: number;
  productionReady: number;
  deliveriesUnsent: number;
  deliveredWithoutPlan: number;
  discoveryToday: number;
  jobsQueued: number;
  jobsDead: number;
  ordersPaid: number;
}

export interface LoopSnapshot {
  mode: string;
  emailEnabled: boolean;
  discoveryEnabled: boolean;
  productionEnabled: boolean;
  dailyLeadCap: number;
  dailyEmailCap: number;
  aiBudgetCents: number;
  aiSpendCents: number;
  aiRemainingCents: number;
  counts: LoopCounts;
  next: LoopNext;
  serverTime: string;
}

export interface LoopUrgency {
  /** A customer, a reply, a paid order or a deliverable is waiting. */
  urgent: boolean;
  /** Anything the loop could act on, including discovery. */
  work: boolean;
}

export interface PipelineSnapshot {
  /** The owner let the loop approve the outreach it wrote. */
  autoSend: boolean;
  emailEnabled: boolean;
  paymentsLive: boolean;
  mode: string;
  drafts: number;
  nextDraftId: string | null;
  /** Accepted quotes with no payment link emailed yet. */
  checkoutQuotes: number;
  nextCheckoutQuoteId: string | null;
}

export const OUTREACH_MODES = new Set<string>(['outreach', 'sales', 'revenue', 'full']);

/**
 * The work the Phase 8 snapshot does not count: drafts the loop may send, and
 * accepted quotes waiting for their payment link.
 *
 * A quote waiting while payments are off is work (the loop records the hold
 * once) but not urgent, so it cannot wake the loop every minute.
 */
export function pipelineUrgency(pipeline: PipelineSnapshot | null | undefined): LoopUrgency {
  if (!pipeline) return { urgent: false, work: false };

  const acceptedWaiting = pipeline.checkoutQuotes > 0;
  const checkout = acceptedWaiting && pipeline.paymentsLive;
  const drafts =
    pipeline.autoSend && pipeline.emailEnabled && OUTREACH_MODES.has(pipeline.mode) && pipeline.drafts > 0;

  return { urgent: checkout || drafts, work: acceptedWaiting || drafts };
}

export function loopUrgency(snapshot: LoopSnapshot): LoopUrgency {
  if (snapshot.mode === 'paused') return { urgent: false, work: false };

  const canEmail = snapshot.emailEnabled && OUTREACH_MODES.has(snapshot.mode);
  const counts = snapshot.counts;

  const urgent =
    // Customer conversations.
    counts.dueFollowUps > 0 ||
    counts.repliesUndrafted > 0 ||
    // Paid work.
    (canEmail && counts.deliveriesUnsent > 0) ||
    (snapshot.productionEnabled && counts.productionQueued > 0) ||
    // Prospect work that is safe in any non-paused mode.
    counts.leadsWithoutOutreach > 0 ||
    counts.deliveredWithoutPlan > 0 ||
    (canEmail && counts.approvedReady > 0);

  // Discovery stays awake while today's cap has room. It used to wake only on a
  // day with no run at all, which meant one batch per day; the Profit Engine
  // fills the cap with consecutive runs and pauses on its own once the cap is
  // reached, so the check is the cap and nothing else. The loop's own cycle
  // backoff and discovery run budget stop repeated searches.
  const discoveryDue =
    snapshot.discoveryEnabled &&
    snapshot.dailyLeadCap > 0 &&
    counts.leadsToday < snapshot.dailyLeadCap;

  return { urgent, work: urgent || discoveryDue };
}
