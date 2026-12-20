#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-BarunIj/docusend-papermaker}"
RULES_FILE="$(cd "$(dirname "$0")" && pwd)/main-rules.json"

echo "Applying repository ruleset from ${RULES_FILE} to ${REPO}..."
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  "/repos/${REPO}/rulesets" \
  --input "${RULES_FILE}"
echo "Ruleset applied."
