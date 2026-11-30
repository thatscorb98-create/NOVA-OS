#!/usr/bin/env bash
# Verify the deployed schema really carries the phase 1, phase 2 and phase 6
# objects. Extracted from the deploy workflow so the workflow file stays short;
# every check fails the job rather than trusting `db push`.
set -euo pipefail
conn=$(cat supabase/.temp/pooler-url)
conn=$(printf '%s' "$conn" | sed -E 's#://([^:/@]+):[^@]*@#://\1@#')
echo "psql host: $(printf '%s' "$conn" | sed -E 's#^[a-z]+://##; s#/.*$##')"
q() { psql -v ON_ERROR_STOP=1 -At "$conn" "$@"; }

echo "Migration versions:"
q -c "select version from supabase_migrations.schema_migrations where version in ('20261130120000','20261130140000','20261130150000','20261130200000') order by version;" | tee /tmp/versions.txt
[ "$(wc -l < /tmp/versions.txt | tr -d ' ')" = "4" ] || { echo "::error::Expected migrations 20261130120000, 20261130140000, 20261130150000 and 20261130200000 to be applied."; exit 1; }

echo "Rehearsal and scoreboard functions:"
q -c "select proname from pg_proc where proname in ('scoreboard','start_rehearsal_run','resume_rehearsal_run','record_rehearsal_stage','record_rehearsal_placement') order by proname;" | tee /tmp/functions.txt
[ "$(wc -l < /tmp/functions.txt | tr -d ' ')" = "5" ] || { echo "::error::Expected scoreboard() and the four rehearsal functions to exist."; exit 1; }

echo "New tables:"
q -c "select tablename from pg_tables where schemaname = 'public' and tablename in ('ai_ledger','audit_runs') order by tablename;" | tee /tmp/tables.txt
[ "$(wc -l < /tmp/tables.txt | tr -d ' ')" = "2" ] || { echo "::error::Expected ai_ledger and audit_runs to exist."; exit 1; }

echo "New columns:"
q -c "select table_name || '.' || column_name from information_schema.columns where (table_name = 'audit_runs' and column_name in ('kind','stage','next_action')) or (table_name = 'orders' and column_name = 'owner_minutes') or (table_name = 'discovery_runs' and column_name = 'provider_calls') order by 1;" | tee /tmp/columns.txt
[ "$(wc -l < /tmp/columns.txt | tr -d ' ')" = "5" ] || { echo "::error::Expected the phase 1 and phase 2 columns to exist."; exit 1; }

shape=$(q -c "select pg_get_function_result(oid) from pg_proc where proname = 'scoreboard';")
echo "scoreboard() returns: $shape"
[ "$shape" = "jsonb" ] || { echo "::error::scoreboard() should return jsonb, got '$shape'."; exit 1; }

# --- Phase 6: the controlled-sending ramp and the auto-send guard ----------

echo "Send ramp functions:"
q -c "select proname from pg_proc where proname in ('email_ramp_evidence','email_ramp_state','email_send_allowance') order by proname;" | tee /tmp/ramp_functions.txt
[ "$(wc -l < /tmp/ramp_functions.txt | tr -d ' ')" = "3" ] || { echo "::error::Expected email_ramp_evidence(), email_ramp_state() and email_send_allowance() to exist."; exit 1; }

for fn in email_ramp_evidence email_ramp_state email_send_allowance; do
  shape=$(q -c "select pg_get_function_result(oid) from pg_proc where proname = '$fn';")
  echo "$fn() returns: $shape"
  [ "$shape" = "jsonb" ] || { echo "::error::$fn() should return jsonb, got '$shape'."; exit 1; }
done

echo "business_settings.email_ramp_enabled:"
q -c "select coalesce(column_default, '') from information_schema.columns where table_schema = 'public' and table_name = 'business_settings' and column_name = 'email_ramp_enabled';" | tee /tmp/ramp_enabled.txt
[ -n "$(cat /tmp/ramp_enabled.txt)" ] || { echo "::error::business_settings.email_ramp_enabled is missing."; exit 1; }
[ "$(tr -d ' ' < /tmp/ramp_enabled.txt)" = "false" ] || { echo "::error::email_ramp_enabled should default to false, got '$(cat /tmp/ramp_enabled.txt)'."; exit 1; }

echo "Auto-send guard:"
q -c "select tgname || ' (' || (case tgenabled when 'O' then 'enabled'::text else tgenabled::text end) || ')' from pg_trigger where tgrelid = 'public.business_settings'::regclass and not tgisinternal and tgname = 'business_settings_guard_auto_send';" | tee /tmp/guard.txt
grep -q 'business_settings_guard_auto_send (enabled)' /tmp/guard.txt || { echo "::error::The business_settings_guard_auto_send trigger is missing or disabled."; exit 1; }
q -c "select proname from pg_proc where proname = 'guard_auto_send_outreach';" | tee /tmp/guard_fn.txt
grep -qx 'guard_auto_send_outreach' /tmp/guard_fn.txt || { echo "::error::guard_auto_send_outreach() is missing."; exit 1; }

# The functions are only real if they answer for a real owner. Reading one
# owner's evidence is a read-only call against the deployed database.
owner=$(q -c "select owner_id from public.business_settings order by owner_id limit 1;")
if [ -n "$owner" ]; then
  echo "email_ramp_evidence() keys for owner $owner:"
  keys=$(q -c "select string_agg(k, ',' order by k) from jsonb_object_keys(public.email_ramp_evidence('$owner')) k;")
  echo "$keys"
  for key in approvedSends step cleanDays autoSendReady missing; do
    printf '%s' "$keys" | tr ',' '\n' | grep -qx "$key" || { echo "::error::email_ramp_evidence() is missing the '$key' key."; exit 1; }
  done
else
  echo "::warning::No business_settings row yet, so the ramp functions were not called with an owner."
fi

# The guard is only real if it refuses an early arming. This runs in a
# transaction that is always rolled back, so no row actually changes: the
# expected outcome is a check_violation from guard_auto_send_outreach().
armed=$(q -c "select count(*) from public.business_settings where not coalesce(auto_send_outreach, false);")
if [ "${armed:-0}" = "0" ]; then
  echo "::warning::No business_settings row with auto_send_outreach off, so the guard was not exercised."
else
  echo "Guard refuses to arm auto-send on the live database:"
  guard_out=$(psql -At -v ON_ERROR_STOP=0 "$conn" 2>&1 <<'SQL' || true
begin;
update public.business_settings
   set auto_send_outreach = true
 where owner_id = (select owner_id from public.business_settings
                    where not coalesce(auto_send_outreach, false)
                    order by owner_id limit 1);
rollback;
SQL
)
  printf '%s\n' "$guard_out"
  if printf '%s' "$guard_out" | grep -q 'UPDATE 1'; then
    echo "::error::The auto-send guard allowed auto_send_outreach = true."
    exit 1
  fi
  if ! printf '%s' "$guard_out" | grep -q 'Auto-send stays off until'; then
    echo "::error::The auto-send guard did not refuse the arming with its expected message."
    exit 1
  fi
  echo "Guard refused the arming, and the transaction was rolled back."
fi
