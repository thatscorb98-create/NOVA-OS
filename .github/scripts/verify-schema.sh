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
q -c "select proname || ':' || pg_get_function_result(oid) from pg_proc where proname in ('email_ramp_evidence','email_ramp_state','email_send_allowance') order by proname;" | tee /tmp/ramp_functions.txt
[ "$(cat /tmp/ramp_functions.txt)" = "$(printf 'email_ramp_evidence:jsonb\nemail_ramp_state:jsonb\nemail_send_allowance:jsonb')" ] \
  || { echo "::error::Expected email_ramp_evidence(), email_ramp_state() and email_send_allowance() to exist and return jsonb."; exit 1; }

ramp_default=$(q -c "select column_default from information_schema.columns where table_schema = 'public' and table_name = 'business_settings' and column_name = 'email_ramp_enabled';")
echo "business_settings.email_ramp_enabled defaults to: ${ramp_default:-<missing>}"
[ "${ramp_default// /}" = "false" ] || { echo "::error::email_ramp_enabled is missing or does not default to false."; exit 1; }

echo "Auto-send guard trigger:"
guard=$(q -c "select tgname || ':' || (tgenabled::text = 'O') from pg_trigger where tgrelid = 'public.business_settings'::regclass and tgname = 'business_settings_guard_auto_send';")
echo "${guard:-<missing>}"
[ "$guard" = "business_settings_guard_auto_send:true" ] || { echo "::error::The business_settings_guard_auto_send trigger is missing or disabled."; exit 1; }

# The functions are only real if they answer for a real owner. Reading one
# owner's evidence is a read-only call against the deployed database.
owner=$(q -c "select owner_id from public.business_settings order by owner_id limit 1;")
if [ -n "$owner" ]; then
  echo "email_ramp_evidence() for owner $owner:"
  q -c "select public.email_ramp_evidence('$owner');"
  missing=$(q -c "select coalesce(string_agg(v.k, ', '), '') from (values ('approvedSends'),('step'),('cleanDays'),('autoSendReady'),('missing')) v(k) where not (public.email_ramp_evidence('$owner') ? v.k);")
  [ -z "$missing" ] || { echo "::error::email_ramp_evidence() is missing keys: $missing"; exit 1; }

  # Phase 6's rule is that the deployed row stays disarmed until the exit test is
  # signed off. A run that only printed this state let an armed row through, so
  # it is a hard gate now: anything but `disarmed` fails the job, before the
  # guard test. The words come from SQL, not psql's `t`/`f` or boolean::text's
  # `true`/`false`, so the comparison cannot drift with how the value is printed.
  # The guard test below disarms inside its own rolled-back transaction, so it
  # would pass even against an armed row; this check is what stops that.
  armed=$(q -c "select case when coalesce(auto_send_outreach, false) then 'armed' else 'disarmed' end from public.business_settings where owner_id = '$owner';")
  echo "auto_send_outreach on the deployed owner row: ${armed:-<missing>}"
  if [ "${armed:-<missing>}" != "disarmed" ]; then
    echo "::error::auto_send_outreach is not false on the deployed owner row ($owner); the verifier fails while auto-send is armed."
    echo "Disarm it and run this workflow again: Company tab -> AUTOPILOT PIPELINE -> 'Disarm auto-send', or PROFIT ENGINE -> 'Stop engine'."
    echo "If neither button is shown, run this in the Supabase SQL editor: update public.business_settings set auto_send_outreach = false where owner_id = '$owner';"
    echo "Disarming is never blocked by the guard, and it changes nothing else on the row."
    exit 1
  fi
  echo "Auto-send is off on the deployed owner row."

  # The guard is only real if it refuses an arming. Each attempt runs in a
  # transaction that is always rolled back. It disarms the owner's row first
  # (always allowed) so the attempt is a real arming even if the row is armed
  # mid-run: arming is exactly the step the guard must refuse.
  echo "Guard refuses to arm auto-send for owner $owner (rolled back):"
  guard_out=$(psql -At -v ON_ERROR_STOP=0 "$conn" 2>&1 <<SQL || true
begin;
update public.business_settings set auto_send_outreach = false where owner_id = '$owner';
select 'ARM_ATTEMPT';
update public.business_settings set auto_send_outreach = true where owner_id = '$owner';
rollback;
SQL
)
  printf '%s\n' "$guard_out"
  # Only the arming attempt counts; the disarm above prints its own UPDATE 1.
  arm_out=$(printf '%s\n' "$guard_out" | sed -n '/^ARM_ATTEMPT$/,$p')
  if printf '%s' "$arm_out" | grep -q '^UPDATE 1$'; then
    echo "::error::The auto-send guard allowed auto_send_outreach = true."
    exit 1
  fi
  printf '%s' "$arm_out" | grep -q 'Auto-send stays off until' \
    || { echo "::error::The auto-send guard did not refuse the arming with its expected message."; exit 1; }
  echo "Guard refused the arming, and the transaction was rolled back."

  # The opt-in ramp switch must not be a bypass. This arms the same owner with
  # email_ramp_enabled = true set in the same transaction, so the ramp is on at
  # the moment of the attempt; the guard has to refuse exactly as it does with
  # the switch off. Rolled back like the attempt above.
  echo "Guard refuses to arm with email_ramp_enabled on for owner $owner (rolled back):"
  ramp_out=$(psql -At -v ON_ERROR_STOP=0 "$conn" 2>&1 <<SQL || true
begin;
update public.business_settings set auto_send_outreach = false, email_ramp_enabled = true where owner_id = '$owner';
select 'RAMP_ON_ARM_ATTEMPT';
select 'email_ramp_enabled=' || email_ramp_enabled::text || ' auto_send_outreach=' || auto_send_outreach::text from public.business_settings where owner_id = '$owner';
update public.business_settings set auto_send_outreach = true where owner_id = '$owner';
rollback;
SQL
)
  printf '%s\n' "$ramp_out"
  # Only the ramp-on attempt counts; the setup update above prints its own UPDATE 1.
  ramp_arm=$(printf '%s\n' "$ramp_out" | sed -n '/^RAMP_ON_ARM_ATTEMPT$/,$p')
  if printf '%s' "$ramp_arm" | grep -q '^UPDATE 1$'; then
    echo "::error::The auto-send guard allowed arming with email_ramp_enabled on."
    exit 1
  fi
  printf '%s' "$ramp_arm" | grep -q 'email_ramp_enabled=true auto_send_outreach=false' \
    || { echo "::error::The ramp-on arm attempt did not start with the ramp enabled and the row disarmed."; exit 1; }
  printf '%s' "$ramp_arm" | grep -q 'Auto-send stays off until' \
    || { echo "::error::The auto-send guard did not refuse the ramp-on arming with its expected message."; exit 1; }
  echo "Guard refused the ramp-on arming too, so the switch is not a bypass, and the transaction was rolled back."
else
  echo "::warning::No business_settings row yet, so the ramp functions and the guard were not exercised with an owner."
fi
