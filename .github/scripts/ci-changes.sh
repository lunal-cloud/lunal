#!/usr/bin/env bash
set -euo pipefail

# Compare the PR merge commit to its base, or the entire push range.
# A missing base (e.g. a new branch) or diff error runs the checks.
changed() {
  if git diff --quiet "$BASE_SHA" HEAD -- "$@" 2>/dev/null; then
    echo false
  else
    echo true
  fi
}

workspace=(.npmrc .node-version package.json pnpm-lock.yaml pnpm-workspace.yaml patches .github/workflows/ci.yml .github/scripts/ci-changes.sh)
migrations=$(changed "${workspace[@]}" core/package.json core/prisma.config.ts core/prisma core/src/services/slack-* core/src/routes/slack* core/src/lib/slack* core/test/slack-*)
sandbox=$(changed "${workspace[@]}" daemon shared core/sandbox-image .github/scripts/smoke-sandbox.mts .github/scripts/smoke-desktop.mts .github/workflows/sandbox-image.yml)
{
  echo "migrations=$migrations"
  echo "sandbox=$sandbox"
  echo "workflows=$(changed .github/workflows .github/actions .github/actionlint.yaml .github/actionlint.yml)"
} >> "$GITHUB_OUTPUT"
