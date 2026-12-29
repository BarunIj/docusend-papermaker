#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-BarunIj/docusend-papermaker}"
RULES_FILE="$(cd "$(dirname "$0")" && pwd)/../.github/rulesets/main.json"

# Refuse duplicate rules or silent replacements. The admin reviews a diff first.
if gh api --paginate "/repos/${REPO}/rulesets" --jq '.[].name' | grep -Fx "$(jq -r .name "$RULES_FILE")"; then
  echo "Rule exists. Compare the active configuration to $RULES_FILE and preserve stronger controls." >&2
  exit 1
fi
echo "Creating the repository ruleset in ${REPO}..."
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  "/repos/${REPO}/rulesets" \
  --input "${RULES_FILE}"
echo "Ruleset applied."
