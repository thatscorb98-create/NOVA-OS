-- ---------------------------------------------------------------------------
-- Phase 0, step 3 — the run log (super-agent roadmap)
--
-- Four new tables: runs, steps, tool_calls, approvals. Nothing existing is
-- altered, dropped or backfilled, and no behaviour changes: the tables are empty
-- until Phase 1 writes to them.
--
-- Deviations from the roadmap's sketch, all deliberate and additive:
--   * `owner_id` on every table. The roadmap's sketch has none; this repo is
--     owner-scoped, so every row belongs to exactly one owner and RLS filters
--     on it.
--   * the tool_calls idempotency key is unique per owner, not globally, so two
--     owners may use the same key. It is still unique per owner, so a retried
--     call cannot be logged twice.
--   * `created_at` on approvals, so the approval queue can be ordered.
--
-- RLS is on for all four. An owner may read and insert; may update a run's
-- status and an approval's decision; cannot delete history. The service role
-- writes from edge functions and bypasses RLS as usual.
-- ---------------------------------------------------------------------------

-- 1. runs --------------------------------------------------------------------
create table if not exists public.runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  goal text not null,
  status text not null default 'running'
    constraint runs_status_check check (status in ('running', 'waiting_approval', 'done', 'failed', 'stopped')),
  tokens_in int not null default 0 constraint runs_tokens_in_check check (tokens_in >= 0),
  tokens_out int not null default 0 constraint runs_tokens_out_check check (tokens_out >= 0),
  cost_usd numeric(10, 4) not null default 0 constraint runs_cost_check check (cost_usd >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

comment on table public.runs is
  'One agent run: the goal, the status, the tokens spent and the cost. Phase 1 writes here.';
comment on column public.runs.status is
  'running | waiting_approval | done | failed | stopped. A capped run is stopped, never silently continued.';
comment on column public.runs.finished_at is
  'Set when the run reaches done, failed or stopped. Null while it is running or paused for approval.';

create index if not exists runs_owner_created_idx
  on public.runs (owner_id, created_at desc);
create index if not exists runs_owner_open_idx
  on public.runs (owner_id, status)
  where status in ('running', 'waiting_approval');

-- 2. steps -------------------------------------------------------------------
create table if not exists public.steps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  run_id uuid not null references public.runs (id) on delete cascade,
  idx int not null constraint steps_idx_check check (idx >= 0),
  kind text not null constraint steps_kind_check check (kind in ('model', 'tool', 'note')),
  content jsonb not null,
  created_at timestamptz not null default now(),
  constraint steps_run_idx_unique unique (run_id, idx)
);

comment on table public.steps is
  'The ordered log of one run: model replies, tool calls and notes. Unique per (run_id, idx), so a retried step cannot be logged twice.';

create index if not exists steps_run_idx on public.steps (run_id, idx);

-- 3. tool_calls --------------------------------------------------------------
create table if not exists public.tool_calls (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  run_id uuid not null references public.runs (id) on delete cascade,
  tool text not null,
  input jsonb,
  output jsonb,
  risk text constraint tool_calls_risk_check check (risk is null or risk in ('read', 'write', 'external_send', 'spend')),
  ok boolean,
  duration_ms int constraint tool_calls_duration_check check (duration_ms is null or duration_ms >= 0),
  idempotency_key text,
  created_at timestamptz not null default now()
);

comment on table public.tool_calls is
  'One executed tool call: input, structured output, risk class, result and duration. Inputs and outputs are redacted by the caller before they arrive here.';

create unique index if not exists tool_calls_owner_idempotency_idx
  on public.tool_calls (owner_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists tool_calls_run_idx on public.tool_calls (run_id, created_at);
create index if not exists tool_calls_owner_tool_idx on public.tool_calls (owner_id, tool, created_at desc);

-- 4. approvals ---------------------------------------------------------------
create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  run_id uuid not null references public.runs (id) on delete cascade,
  tool_call jsonb not null,
  status text not null default 'pending'
    constraint approvals_status_check check (status in ('pending', 'approved', 'rejected', 'edited')),
  edited_input jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

comment on table public.approvals is
  'A paused action waiting for the owner: the exact tool call, the decision, and the edited input when the owner changed it.';

create index if not exists approvals_run_idx on public.approvals (run_id, created_at);
create index if not exists approvals_owner_pending_idx
  on public.approvals (owner_id, created_at)
  where status = 'pending';

-- 5. RLS ---------------------------------------------------------------------
alter table public.runs enable row level security;
alter table public.steps enable row level security;
alter table public.tool_calls enable row level security;
alter table public.approvals enable row level security;

-- runs: the owner starts a run and may close it; history is not deletable.
drop policy if exists runs_select on public.runs;
create policy runs_select on public.runs
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists runs_insert on public.runs;
create policy runs_insert on public.runs
  for insert to authenticated with check (owner_id = auth.uid());

drop policy if exists runs_update on public.runs;
create policy runs_update on public.runs
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- steps: append-only from the app's point of view.
drop policy if exists steps_select on public.steps;
create policy steps_select on public.steps
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists steps_insert on public.steps;
create policy steps_insert on public.steps
  for insert to authenticated with check (owner_id = auth.uid());

-- tool_calls: written by the worker, read by the owner.
drop policy if exists tool_calls_select on public.tool_calls;
create policy tool_calls_select on public.tool_calls
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists tool_calls_insert on public.tool_calls;
create policy tool_calls_insert on public.tool_calls
  for insert to authenticated with check (owner_id = auth.uid());

-- approvals: the owner decides; the decision is the only thing that changes.
drop policy if exists approvals_select on public.approvals;
create policy approvals_select on public.approvals
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists approvals_insert on public.approvals;
create policy approvals_insert on public.approvals
  for insert to authenticated with check (owner_id = auth.uid());

drop policy if exists approvals_update on public.approvals;
create policy approvals_update on public.approvals
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

grant select, insert, update on public.runs to authenticated;
grant select, insert on public.steps to authenticated;
grant select, insert on public.tool_calls to authenticated;
grant select, insert, update on public.approvals to authenticated;
