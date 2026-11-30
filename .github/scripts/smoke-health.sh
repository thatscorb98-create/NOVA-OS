#!/usr/bin/env bash
# Smoke test the health endpoint: extracted verbatim from the deploy workflow.
set -euo pipefail
url="https://${PROJECT_REF}.supabase.co/functions/v1/health"
body=$(curl -fsS --max-time 60 -H 'accept: application/json' "$url")
echo "$body" | jq .
echo "$body" | jq -e '.ok == true' >/dev/null

{
  echo "### Supabase backend deployed"
  echo ""
  echo "- Migrations applied"
  printf -- '- Functions: '
  for name in $FUNCTIONS; do printf '\`%s\` ' "$name"; done
  echo ""
  echo "- Health: \`$url\` returned ok"
  echo ""
  echo "Next: open **Cloud → Open setup guide** in the app and paste the Project URL and Publishable key."
} >> "$GITHUB_STEP_SUMMARY"
