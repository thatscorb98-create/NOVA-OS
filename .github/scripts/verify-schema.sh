#!/usr/bin/env bash
# Verify phase 1 and phase 2 schema: extracted verbatim from the deploy workflow.
set -euo pipefail
conn=$(cat supabase/.temp/pooler-url)
conn=$(printf '%s' "$conn" | sed -E 's#://([^:/@]+):[^@]*@#://\1@#')
echo "psql host: $(printf '%s' "$conn" | sed -E 's#^[a-z]+://##; s#/.*$##')"
q() { psql -v ON_ERROR_STOP=1 -At "$conn" "$@"; }

echo "Migration versions:"
q -c "select version from supabase_migrations.schema_migrations where version in ('20261130120000','20261130140000','20261130150000') order by version;" | tee /tmp/versions.txt
[ "$(wc -l < /tmp/versions.txt | tr -d ' ')" = "3" ] || { echo "::error::Expected migrations 20261130120000, 20261130140000 and 20261130150000 to be applied."; exit 1; }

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
