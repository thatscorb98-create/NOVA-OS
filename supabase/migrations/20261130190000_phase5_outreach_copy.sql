-- Phase 5 — guarded, A/B-tested outreach copy.
--
--   * `outreach_messages` records which arm wrote the body (`variant`), the fact
--     ids each sentence cited (`citations`) and, for the template arm, why the
--     model copy was not used (`fallback_reason`). A message written before this
--     migration keeps a null variant and is excluded from the comparison.
--   * `outreach_variant(lead_id)` is the single source of the split: the same
--     lead always lands in the same arm, so the follow-up inherits it and the
--     two arms see comparable leads. A hash, not a random draw.
--   * `copy_variants()` reports each arm to the Scoreboard. It reports counts,
--     not a winner: the roadmap forbids declaring one under ~500 sends per arm.

alter table public.outreach_messages
  add column if not exists variant text,
  add column if not exists citations jsonb,
  add column if not exists fallback_reason text;

alter table public.outreach_messages
  drop constraint if exists outreach_messages_variant_check;

alter table public.outreach_messages
  add constraint outreach_messages_variant_check
  check (variant is null or variant in ('template', 'llm'));

create index if not exists outreach_messages_variant_idx
  on public.outreach_messages (owner_id, variant);

-- Deterministic split: md5 of the lead id, low bit of the first 28 bits.
-- Immutable, so the handler, the follow-up and any future report agree.
create or replace function public.outreach_variant(p_lead_id uuid)
returns text
language sql
immutable
as $$
  select case
    when (('x' || substr(md5(p_lead_id::text), 1, 7))::bit(28)::int % 2) = 0 then 'template'
    else 'llm'
  end
$$;

revoke all on function public.outreach_variant(uuid) from public;

-- Only the worker (service role) assigns an arm; a client has no reason to.
grant execute on function public.outreach_variant(uuid) to service_role;

create or replace function public.copy_variants()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_arms jsonb;
begin
  if v_owner is null then
    raise exception 'sign in required';
  end if;

  with arms as (
    select
      m.variant,
      count(distinct m.id) filter (
        where m.status in ('sent', 'replied', 'bounced')
      ) as sent,
      count(distinct e.message_id) filter (where e.kind = 'delivered') as delivered,
      count(distinct e.message_id) filter (where e.kind = 'replied') as replied,
      count(distinct e.message_id) filter (
        where e.kind = 'replied'
          and e.intent in ('interested', 'question', 'pricing', 'negotiate')
      ) as positive
    from public.outreach_messages m
    left join public.email_events e
      on e.message_id = m.id
     and e.owner_id = m.owner_id
    where m.owner_id = v_owner
      and coalesce(m.is_test, false) = false
      and m.variant is not null
    group by m.variant
  ),
  -- Both arms always appear, even before anything has been sent, so the panel
  -- never has to invent a zero row. (`both` is a SQL keyword, hence the name.)
  arm_list as (
    select arm.variant, arms.sent, arms.delivered, arms.replied, arms.positive
    from (values ('template'), ('llm')) as arm(variant)
    left join arms on arms.variant = arm.variant
  )
  select jsonb_build_object(
    'min_sample', 500,
    'arms', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'variant', arm_list.variant,
          'sent', coalesce(arm_list.sent, 0),
          'delivered', coalesce(arm_list.delivered, 0),
          'replied', coalesce(arm_list.replied, 0),
          'positive', coalesce(arm_list.positive, 0)
        )
        order by arm_list.variant
      ),
      '[]'::jsonb
    )
  )
  into v_arms
  from arm_list;

  return v_arms;
end;
$$;

revoke all on function public.copy_variants() from public;
grant execute on function public.copy_variants() to authenticated;
