-- Phase 5 follow-up — tighten the grants the verifier found.
--
-- Supabase's default privileges grant EXECUTE on new functions in `public` to
-- `anon`, `authenticated` and `service_role`, and revoking from PUBLIC does not
-- take those explicit grants away. The verifier for 20261130190000 showed
-- `anon` could execute both phase 5 functions. Neither is a data leak —
-- `copy_variants()` refuses an anonymous caller and `outreach_variant()` is a
-- pure hash — but a client has no reason to call either, so both are closed.

revoke all on function public.copy_variants() from anon;
revoke all on function public.outreach_variant(uuid) from anon;
revoke all on function public.outreach_variant(uuid) from authenticated;

grant execute on function public.copy_variants() to authenticated;
grant execute on function public.outreach_variant(uuid) to service_role;
