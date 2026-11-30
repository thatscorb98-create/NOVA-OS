-- ---------------------------------------------------------------------------
-- Phase 4 — the lead analyst's inputs and its verdict.
--
-- `lead_facts` holds what research actually saw: one short, source-attributed
-- statement per row (a phone number, an address, opening hours, a service list,
-- a price signal, about copy, a contact address). Every row is written by
-- `atlas.research` from a fetched page or a search snippet. The model never
-- creates, edits or deletes a fact — it may only point at fact ids that already
-- exist for this lead, which is what the handler checks before saving a verdict.
--
-- `leads.analysis` holds STERLING's verdict: the chosen service, the fact ids it
-- was based on, a short rationale, a confidence and a disqualify flag, plus the
-- source ('model' or the deterministic 'fallback'). The recommendation still
-- lives in `recommended_service_key` so phases 5+ keep reading one field. A
-- price is never stored here: it is read from `service_catalog` when a quote is
-- built.
-- ---------------------------------------------------------------------------

create table if not exists public.lead_facts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  lead_id uuid not null references public.leads (id) on delete cascade,
  kind text not null
    check (kind in ('phone', 'address', 'hours', 'services', 'price_signal', 'about', 'contact')),
  value text not null check (length(btrim(value)) between 1 and 400),
  source_url text,
  fetched_at timestamptz not null default now(),
  verified boolean not null default false,
  created_at timestamptz not null default now()
);

-- The same statement from the same page is one fact, not two.
create unique index if not exists lead_facts_unique_idx
  on public.lead_facts (lead_id, kind, value);
create index if not exists lead_facts_lead_idx
  on public.lead_facts (lead_id, fetched_at desc);

alter table public.lead_facts enable row level security;

drop policy if exists "lead_facts: owner reads" on public.lead_facts;
create policy "lead_facts: owner reads"
  on public.lead_facts for select
  to authenticated
  using (owner_id = auth.uid());

revoke all on table public.lead_facts from public, anon, authenticated;
grant select on table public.lead_facts to authenticated;
grant all on table public.lead_facts to service_role;

alter table public.leads
  add column if not exists analysis jsonb,
  add column if not exists analysis_at timestamptz,
  add column if not exists analysis_confidence numeric(3, 2)
    check (analysis_confidence is null or analysis_confidence between 0 and 1);

comment on column public.leads.analysis is
  'Phase 4 verdict: {source, serviceId, serviceKey, serviceName, factIds, rationale, confidence, disqualify}.';
comment on column public.lead_facts.value is
  'One short statement copied from stored evidence. Never written by a model.';
