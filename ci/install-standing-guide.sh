#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-BarunIj/docusend-papermaker}"
ISSUE_NUM="${2:-15}"
BODY_FILE="$(cd "$(dirname "$0")" && pwd)/standing-guide-issue.md"

echo "Syncing standing guide issue #${ISSUE_NUM} on ${REPO}..."
gh issue edit "${ISSUE_NUM}" --repo "${REPO}" --body-file "${BODY_FILE}"
echo "Standing guide issue #${ISSUE_NUM} updated."
