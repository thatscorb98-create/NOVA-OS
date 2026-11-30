/** Shapes returned by the Phase 1 cloud schema and RPCs. */

export type AutonomyMode =
  | 'paused'
  | 'intelligence'
  | 'outreach'
  | 'sales'
  | 'revenue'
  | 'full';

export type CloudJobStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'dead'
  | 'cancelled';

export interface CloudQueueStats {
  queued: number;
  running: number;
  failed: number;
  dead: number;
  succeeded24h: number;
}

export interface CloudWorkerStatus {
  worker_id: string;
  status: 'idle' | 'working' | 'error';
  version: string | null;
  last_seen_at: string;
  alive: boolean;
}

export interface CloudSettings {
  autonomy_mode: AutonomyMode;
  company_name: string;
  discovery_enabled: boolean;
  industries: string[];
  geography: string[];
  daily_lead_cap: number;
  daily_email_cap: number;
  max_concurrency: number;
  score_threshold: number;
  /** Prospect criteria the engine searches for and rewards. */
  lead_criteria: string[];
  /** Optional free-text discovery query that replaces the industry/area seed. */
  discovery_query: string | null;
  ai_budget_cents: number;
  ai_spend_cents: number;
  email_enabled: boolean;
  /** Phase 0 compliance footer. Empty values block every cold email. */
  sender_name: string | null;
  postal_address: string | null;
  reply_to: string | null;
  production_enabled: boolean;
  payments_live: boolean;
  stripe_live_mode: boolean;
  /** The owner let the loop approve the outreach it wrote. */
  auto_send_outreach: boolean;
  updated_at: string;
}

export interface CloudCounts {
  leads: number;
  deals: number;
  memories: number;
  events24h: number;
}

export interface CloudHealth {
  ok: boolean;
  owner_id: string;
  phase: string;
  queue: CloudQueueStats;
  worker: CloudWorkerStatus | null;
  settings: CloudSettings | null;
  counts: CloudCounts;
  checked_at: string;
}

export interface CloudJob {
  id: string;
  kind: string;
  status: CloudJobStatus;
  attempts: number;
  max_attempts: number;
  created_at: string;
  finished_at: string | null;
  last_error: string | null;
  /** What the agent was given: leadId, messageId, quoteId, jobId, … */
  payload: Record<string, unknown> | null;
  /** What the agent reported back when it finished. */
  result: Record<string, unknown> | null;
}

export interface CloudEvent {
  id: number;
  kind: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  created_at: string;
  /** The job this log line belongs to, so the activity screen can show steps. */
  job_id: string | null;
  agent_id: string | null;
  data: Record<string, unknown> | null;
}

/** The one server-side answer to "may this company send email right now?". */
export interface CloudEmailAllowance {
  /** The cap that applies: the owner's setting, or the ramp step when lower. */
  dailyCap: number;
  /** The owner's typed cap, before the ramp. */
  dailyCapSetting?: number;
  weeklyCap: number;
  sentToday: number;
  sentThisWeek: number;
  remainingToday: number;
  remainingThisWeek: number;
  senderNameSet?: boolean;
  postalAddressSet?: boolean;
  /** Trailing 30-day deliverability, computed by email_send_allowance. */
  breaker?: {
    tripped: boolean;
    bounceRate: number;
    bounces: number;
    complaints: number;
    samples: number;
    windowDays: number;
    reason: string | null;
  } | null;
  /** Phase 6: the controlled-sending ramp behind the effective cap. */
  ramp?: CloudSendRamp | null;
  allowed: boolean;
  reason: string | null;
}

/**
 * Phase 6 evidence. The step is derived from history, so this reads rather than
 * stores: 5 a day, 10 after three clean days, 20 after six, and back to 5 the
 * moment the breaker trips.
 */
export interface CloudSendRamp {
  enabled: boolean;
  dailyCapSetting: number;
  effectiveDailyCap: number;
  step: number;
  cleanDays: number;
  approvedSends: number;
  overrides: number;
  breakerClear: boolean;
  bounceRate: number;
  bounces: number;
  complaints: number;
  samples: number;
  windowDays: number;
  autoSendReady: boolean;
  /** What still stands between the owner and arming auto-send. */
  missing: string[];
}

/** One stored observation, shown next to the sentence that cites it. */
export interface CloudLeadFact {
  id: string;
  kind: string;
  value: string;
  source_url: string | null;
  fetched_at: string;
}

export interface CloudResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

export type LeadStatus = 'discovered' | 'researched' | 'qualified' | 'rejected' | 'archived';

export interface CloudLead {
  id: string;
  business_name: string;
  website: string | null;
  domain: string | null;
  industry: string | null;
  location: string | null;
  status: LeadStatus;
  score: number | null;
  research_confidence: number | null;
  recommended_service: string | null;
  recommended_service_key: string | null;
  score_breakdown: Record<string, unknown> | null;
  /** What research observed on this lead's site. null means not observed. */
  signals: Record<string, boolean | null> | null;
  /** The discovery job that returned this business. */
  discovered_by_job_id: string | null;
  /** SENTINEL: true = business page, false = rejected, null = could not check. */
  verified: boolean | null;
  verification: Record<string, unknown> | null;
  verification_reason: string | null;
  discovered_at: string;
  qualified_at: string | null;
}

export interface CloudCatalogService {
  id: string;
  key: string;
  name: string;
  description: string;
  pricing_model: 'fixed' | 'range';
  price_cents: number | null;
  min_price_cents: number | null;
  max_price_cents: number | null;
  delivery_days: number;
  revisions: number;
  requirements: string[];
  enabled: boolean;
}

export interface CloudDiscoveryRun {
  id: string;
  provider: string;
  query: string;
  status: 'running' | 'completed' | 'failed' | 'skipped';
  found: number;
  inserted: number;
  skipped: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface CloudCompanySettings {
  autonomy_mode: AutonomyMode;
  discovery_enabled: boolean;
  email_enabled: boolean;
  production_enabled: boolean;
  payments_live: boolean;
  auto_send_outreach: boolean;
  /** Phase 6: the ramp may lower the daily cap, never raise it. */
  email_ramp_enabled: boolean;
  daily_lead_cap: number;
  daily_email_cap: number;
  score_threshold: number;
  lead_criteria: string[];
  discovery_query: string | null;
  industries: string[];
  geography: string[];
}

export type LeadCriterion = 'outdated_site' | 'unanswered_reviews' | 'no_ai_offer';

/**
 * The Profit Engine dashboard. Every figure is a count over real rows; a ratio
 * is null when its denominator is zero, so the app can say "no sends yet"
 * instead of showing a confident 0%.
 */
export interface CloudMetrics {
  day: string;
  leads_today: number;
  leads_week: number;
  leads_total: number;
  qualified_total: number;
  emails_sent_today: number;
  emails_sent_week: number;
  replies_week: number;
  quotes_sent_week: number;
  quotes_accepted_week: number;
  deals_won_week: number;
  orders_week: number;
  revenue_cents_week: number;
  revenue_cents_total: number;
  cost_cents_week: number;
  cost_cents_total: number;
  reply_rate: number | null;
  close_rate: number | null;
  quote_close_rate: number | null;
  computed_at: string;
}

export type OutreachStatus =
  | 'draft'
  | 'approved'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'bounced'
  | 'replied'
  | 'cancelled';

export interface CloudOutreachMessage {
  id: string;
  lead_id: string | null;
  to_email: string;
  to_name: string | null;
  subject: string;
  body: string;
  status: OutreachStatus;
  /** Phase 5 arm that wrote the body; null for anything written before it. */
  variant: 'template' | 'llm' | null;
  /** Fact ids each assembled sentence cited. */
  citations: { opener: string[]; value: string[] } | null;
  /** Why the template arm wrote this one, when the model's copy was refused. */
  fallback_reason: string | null;
  created_at: string;
  approved_at: string | null;
  sent_at: string | null;
  failed_reason: string | null;
}

export interface CloudEmailAccount {
  provider: string;
  from_name: string | null;
  from_email: string | null;
  reply_to: string | null;
  inbox_id: string | null;
  verified: boolean;
  enabled: boolean;
}

export const OUTREACH_STATUS_LABEL: Record<OutreachStatus, string> = {
  draft: 'DRAFT',
  approved: 'APPROVED',
  sending: 'SENDING',
  sent: 'SENT',
  failed: 'FAILED',
  bounced: 'BOUNCED',
  replied: 'REPLIED',
  cancelled: 'CANCELLED',
};

export interface CloudContact {
  id: string;
  lead_id: string | null;
  name: string | null;
  email: string | null;
  email_normalized: string | null;
  verified: boolean;
  opted_out: boolean;
}

/**
 * A lead that can be drafted now, with the one address we would write to.
 *
 * Returned by `ready_to_draft_leads`, so the decision sees every contact the
 * owner has instead of only the first page the app loaded.
 */
export interface CloudReadyLead extends CloudLead {
  contact_id: string | null;
  contact_email: string | null;
}

/* -------------------------------------------------------------- Phase 4 */

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired';

export interface CloudQuote {
  id: string;
  lead_id: string | null;
  deal_id: string | null;
  service_key: string | null;
  title: string;
  scope: string;
  deliverables: string;
  terms: string;
  requirements: string[];
  discount_cents: number;
  amount_cents: number;
  currency: string;
  status: QuoteStatus;
  delivery_days: number;
  expires_at: string | null;
  sent_at: string | null;
  accepted_at: string | null;
  accepted_via: 'link' | 'email' | 'manual' | null;
  created_at: string;
}

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  draft: 'DRAFT',
  sent: 'WAITING',
  accepted: 'ACCEPTED',
  declined: 'DECLINED',
  expired: 'EXPIRED',
};

export type PaymentIntentStatus =
  | 'requires_payment'
  | 'checkout_created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'partially_refunded';

export interface CloudPaymentIntent {
  id: string;
  quote_id: string;
  amount_cents: number;
  currency: string;
  provider: 'none' | 'stripe';
  status: PaymentIntentStatus;
  checkout_url: string | null;
  checkout_session_id: string | null;
  paid_at: string | null;
  refunded_cents: number;
  created_at: string;
}

export const PAYMENT_STATUS_LABEL: Record<PaymentIntentStatus, string> = {
  requires_payment: 'AWAITING CHECKOUT',
  checkout_created: 'CHECKOUT OPEN',
  pending: 'PENDING',
  succeeded: 'PAID',
  failed: 'FAILED',
  cancelled: 'CANCELLED',
  refunded: 'REFUNDED',
  partially_refunded: 'PART REFUNDED',
};

/** A paid order exists only after Stripe's signed webhook confirmed the money. */
export interface CloudOrder {
  id: string;
  quote_id: string;
  payment_intent_id: string;
  lead_id: string | null;
  amount_cents: number;
  currency: string;
  status: 'paid' | 'fulfilled' | 'refunded' | 'partially_refunded';
  paid_at: string;
  created_at: string;
}

export const ORDER_STATUS_LABEL: Record<CloudOrder['status'], string> = {
  paid: 'PAID',
  fulfilled: 'FULFILLED',
  refunded: 'REFUNDED',
  partially_refunded: 'PART REFUNDED',
};

export interface CloudFinanceSummary {
  grossRevenueCents: number;
  netRevenueCents: number;
  refundedCents: number;
  pendingCents: number;
  expensesCents: number;
  aiSpendCents: number;
  profitCents: number;
  pendingCount: number;
  paidCount: number;
  failedCount: number;
  orderCount: number;
  paymentsLive: boolean;
  stripeLiveMode: boolean;
}

export type ExpenseCategory = 'software' | 'ads' | 'contractor' | 'tools' | 'other';

export interface CloudExpense {
  id: string;
  category: ExpenseCategory;
  note: string;
  amount_cents: number;
  incurred_on: string;
  created_at: string;
}

export const EXPENSE_CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  software: 'SOFTWARE',
  ads: 'ADS',
  contractor: 'CONTRACTOR',
  tools: 'TOOLS',
  other: 'OTHER',
};

/* -------------------------------------------------------------- Phase 5 */

export type DealStage =
  | 'discovered'
  | 'researched'
  | 'qualified'
  | 'contacted'
  | 'replied'
  | 'interested'
  | 'offer_prepared'
  | 'negotiating'
  | 'ready_to_purchase'
  | 'won'
  | 'lost'
  | 'do_not_contact';

export interface CloudDeal {
  id: string;
  lead_id: string | null;
  contact_id: string | null;
  stage: DealStage;
  service_key: string | null;
  price_cents: number | null;
  currency: string;
  scope: string | null;
  next_action: string | null;
  updated_at: string;
}

export type ReplyIntent = 'interested' | 'question' | 'not_interested' | 'unsubscribe' | 'other';

export interface CloudReply {
  id: number;
  message_id: string | null;
  kind: string;
  intent: ReplyIntent | null;
  detail: string | null;
  /** The provider payload, including the reply text when AgentMail supplied it. */
  payload: Record<string, unknown> | null;
  created_at: string;
}

export const REPLY_INTENT_LABEL: Record<ReplyIntent, string> = {
  interested: 'INTERESTED',
  question: 'QUESTION',
  not_interested: 'NOT INTERESTED',
  unsubscribe: 'OPTED OUT',
  other: 'REPLY',
};

export const DEAL_STAGE_LABEL: Record<DealStage, string> = {
  discovered: 'DISCOVERED',
  researched: 'RESEARCHED',
  qualified: 'QUALIFIED',
  contacted: 'CONTACTED',
  replied: 'REPLIED',
  interested: 'INTERESTED',
  offer_prepared: 'OFFER PREPARED',
  negotiating: 'NEGOTIATING',
  ready_to_purchase: 'READY TO BUY',
  won: 'WON',
  lost: 'LOST',
  do_not_contact: 'DO NOT CONTACT',
};

/* -------------------------------------------------------------- Phase 6 */

export type DeliverableStatus =
  | 'pending'
  | 'in_progress'
  | 'delivered'
  | 'accepted'
  | 'revision_requested'
  | 'cancelled';

export interface CloudDeliverable {
  id: string;
  quote_id: string;
  deal_id: string | null;
  lead_id: string | null;
  title: string;
  scope: string;
  status: DeliverableStatus;
  due_at: string | null;
  started_at: string | null;
  delivered_at: string | null;
  accepted_at: string | null;
  revisions_included: number;
  revisions_used: number;
  artifact_url: string | null;
  revision_note: string | null;
  delivery_message_id: string | null;
  created_at: string;
}

export interface CloudDeliveryLink {
  id: string;
  deliverable_id: string;
  expires_at: string;
  revoked_at: string | null;
  access_count: number;
  last_accessed_at: string | null;
  created_at: string;
}

export interface CloudCustomerHistory {
  lead_id: string;
  business_name: string;
  orders_count: number;
  paid_cents: number;
  deliverables_count: number;
  accepted_count: number;
  last_delivered_at: string | null;
}

export const DELIVERABLE_STATUS_LABEL: Record<DeliverableStatus, string> = {
  pending: 'NOT STARTED',
  in_progress: 'IN PROGRESS',
  delivered: 'DELIVERED',
  accepted: 'ACCEPTED',
  revision_requested: 'REVISION ASKED',
  cancelled: 'CANCELLED',
};

/* -------------------------------------------------------------- Phase 3 */

export type FollowUpStatus = 'scheduled' | 'drafted' | 'sent' | 'cancelled' | 'skipped';

export interface CloudFollowUp {
  id: string;
  message_id: string;
  lead_id: string | null;
  contact_id: string | null;
  kind: 'follow_up' | 'retention';
  status: FollowUpStatus;
  due_at: string;
  note: string | null;
  draft_message_id: string | null;
  created_at: string;
}

export const FOLLOW_UP_STATUS_LABEL: Record<FollowUpStatus, string> = {
  scheduled: 'SCHEDULED',
  drafted: 'DRAFTED',
  sent: 'SENT',
  cancelled: 'CANCELLED',
  skipped: 'SKIPPED',
};

/* -------------------------------------------------------------- Phase 8 loop */

export type CompanyCycleStatus = 'action' | 'idle' | 'paused' | 'blocked' | 'error';

export interface CloudCompanyCycle {
  id: string;
  cycle_key: string;
  status: CompanyCycleStatus;
  decision: string;
  detail: Record<string, unknown>;
  job_id: string | null;
  created_at: string;
}

export interface CloudLoopSnapshot {
  mode: AutonomyMode;
  emailEnabled: boolean;
  discoveryEnabled: boolean;
  productionEnabled: boolean;
  dailyLeadCap: number;
  dailyEmailCap: number;
  aiBudgetCents: number;
  aiSpendCents: number;
  aiRemainingCents: number;
  counts: {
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
    jobsQueued: number;
    jobsDead: number;
    ordersPaid: number;
  };
  next: {
    followUpId: string | null;
    replyEventId: number | null;
    production: { jobId: string; version: number } | null;
    delivery: { jobId: string; deliverableId: string } | null;
    approvedMessageId: string | null;
    leadId: string | null;
    deliveredMessageId: string | null;
  };
  serverTime: string;
}

/* -------------------------------------------------------------- Phase 6 studio */

export type ProductionStatus =
  | 'queued'
  | 'generating'
  | 'qa'
  | 'ready'
  | 'needs_attention'
  | 'delivered'
  | 'cancelled';

export interface CloudProductionJob {
  id: string;
  order_id: string;
  quote_id: string;
  service_key: string | null;
  title: string;
  status: ProductionStatus;
  attempts: number;
  max_attempts: number;
  version: number;
  qa_notes: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface CloudProductionFile {
  id: string;
  job_id: string;
  version: number;
  name: string;
  mime: string;
  bytes: number;
  kind: 'primary' | 'preview' | 'asset';
  storage_path: string;
  created_at: string;
}

export interface CloudProductionQa {
  id: number;
  job_id: string;
  version: number;
  verdict: 'pass' | 'fail';
  checks: { name: string; pass: boolean; detail: string }[];
  notes: string | null;
  created_at: string;
}

export const PRODUCTION_STATUS_LABEL: Record<ProductionStatus, string> = {
  queued: 'QUEUED',
  generating: 'GENERATING',
  qa: 'IN QA',
  ready: 'READY',
  needs_attention: 'NEEDS ATTENTION',
  delivered: 'DELIVERED',
  cancelled: 'CANCELLED',
};

/* -------------------------------------------------------------- Phase 9 audit */

export type AuditRunStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'passed'
  | 'failed'
  | 'blocked';
export type AuditCheckStatus = 'pass' | 'fail' | 'blocked' | 'waiting';

export interface CloudAuditCheck {
  key: string;
  status: AuditCheckStatus;
  detail: string;
  data: Record<string, unknown>;
  at: string;
}

export interface CloudAuditRun {
  id: string;
  status: AuditRunStatus;
  dry_run: boolean;
  /** 'dry_run' for the phase 9 audit, 'rehearsal' for the phase 1 harness. */
  kind?: 'dry_run' | 'rehearsal';
  /** The stage the rehearsal runner will execute next. */
  stage?: string | null;
  /** The step only the owner can do, phrased for the app. */
  next_action?: string | null;
  lead_domain?: string | null;
  seed_gmail?: string | null;
  seed_outlook?: string | null;
  checks: CloudAuditCheck[];
  summary: Record<string, unknown>;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export const AUDIT_STATUS_LABEL: Record<AuditRunStatus, string> = {
  queued: 'QUEUED',
  running: 'RUNNING',
  waiting: 'WAITING ON YOU',
  passed: 'PASSED',
  failed: 'FAILED',
  blocked: 'BLOCKED',
};

/* ------------------------------------------------- Autonomy phase 2 scoreboard */

export interface ScoreboardStage {
  stage: string;
  n: number;
}

/** Phase 5 copy test: sent/delivered/replied/positive for one arm. */
export interface CloudCopyArm {
  variant: 'template' | 'llm';
  sent: number;
  delivered: number;
  replied: number;
  positive: number;
}

export interface CloudCopyVariants {
  /** Sends per arm below which no winner may be declared. */
  min_sample: number;
  arms: CloudCopyArm[];
}

export interface CloudScoreboard {
  generated_at: string;
  funnel: ScoreboardStage[];
  deliverability: {
    window_days: number;
    bounced: number;
    complained: number;
    bounce_pct: number | null;
    complaint_pct: number | null;
    suppressed: number;
  };
  cost: {
    revenue_cents: number;
    refund_cents: number;
    expenses_cents: number;
    ai_cents: number;
    provider_calls: number;
    leads: number;
    orders: number;
    owner_minutes: number;
    cost_per_lead_cents: number | null;
    cost_per_order_cents: number | null;
    revenue_per_owner_hour_cents: number | null;
  };
  health: {
    cycles_7d: Record<string, number>;
    jobs_30d: { kind: string; total: number; failed: number; failed_pct: number }[];
    worker: { last_seen_at: string | null; gap_seconds: number | null; alive: boolean };
  };
  headline: {
    verified_revenue_cents: number;
    costs_cents: number;
    net_cents: number;
    owner_minutes: number;
    cents_per_owner_minute: number | null;
  };
}

/** Rates are only shown once the sample is big enough to mean something. */
export const SCOREBOARD_MIN_SAMPLE = 30;

export const FUNNEL_LABELS: Record<string, string> = {
  sent: 'Sent',
  delivered: 'Delivered',
  replied: 'Replied',
  positive_reply: 'Positive reply',
  quote_sent: 'Quote sent',
  quote_accepted: 'Quote accepted',
  paid: 'Paid',
  delivered_final: 'Delivered',
};

/* ------------------------------------------------ Autonomy phase 3: AI gateway */

export interface CloudAiCall {
  id: string;
  purpose: string;
  model: string;
  cents: number;
  status: string;
  validator: 'pass' | 'fail' | 'skipped' | null;
  tokens_in: number;
  tokens_out: number;
  attempts: number;
  error: string | null;
  created_at: string;
}

/** Exactly what `ai_gateway_state()` returns, in cents. */
export interface CloudAiGatewayState {
  aiEnabled: boolean;
  budgetCents: number;
  spendCents: number;
  remainingCents: number;
  recent: CloudAiCall[];
}

export const AUTONOMY_MODES: { key: AutonomyMode; label: string; note: string }[] = [
  { key: 'paused', label: 'Paused', note: 'Nothing runs except recovery jobs.' },
  { key: 'intelligence', label: 'Intelligence', note: 'Discover, research, score and draft only.' },
  { key: 'outreach', label: 'Outreach', note: 'Adds limited email and inbox monitoring.' },
  { key: 'sales', label: 'Sales', note: 'Adds reply handling and approved quotes.' },
  { key: 'revenue', label: 'Revenue', note: 'Adds checkout and verified payments.' },
  { key: 'full', label: 'Full', note: 'Adds production, QA, delivery and retention.' },
];
