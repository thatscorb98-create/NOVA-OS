#!/usr/bin/env bash
# Check configuration: extracted verbatim from the deploy workflow.
set -euo pipefail
missing=""
[ -n "${TOKEN:-}" ] || missing="$missing SUPABASE_ACCESS_TOKEN"
[ -n "${PROJECT_REF:-}" ] || missing="$missing SUPABASE_PROJECT_REF"
[ -n "${DB_PASSWORD:-}" ] || missing="$missing SUPABASE_DB_PASSWORD"

if [ -n "$missing" ]; then
  echo "configured=false" >> "$GITHUB_OUTPUT"
  if [ "${GITHUB_EVENT_NAME}" = "workflow_dispatch" ]; then
    echo "::error::Cannot deploy. Missing repository secrets:$missing"
    echo "Add them under Settings → Secrets and variables → Actions → Secrets."
    exit 1
  fi
  echo "::warning::Skipping deploy. Missing repository secrets:$missing"
  {
    echo "### Supabase deploy skipped"
    echo ""
    echo "Missing secrets:$missing"
  } >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

echo "configured=true" >> "$GITHUB_OUTPUT"
