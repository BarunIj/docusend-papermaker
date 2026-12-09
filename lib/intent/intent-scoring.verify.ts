import assert from "node:assert/strict";

import {
  buildHotLeadFollowUpDraft,
  calculateLeadIntentScore,
} from "./intent-scoring";

// 1. Cold viewer: short bounce, low completion
const cold = calculateLeadIntentScore({
  totalDurationMs: 5_000,
  completionRate: 10,
});
assert.equal(cold.tier, "cold");
assert.equal(cold.isHotLead, false);
assert.ok(cold.score < 40, `Expected cold score < 40, got ${cold.score}`);

// 2. Warm viewer: decent dwell and completion, no repeat or download
const warm = calculateLeadIntentScore({
  totalDurationMs: 90_000,
  completionRate: 80,
  verifiedEmail: true,
});
assert.equal(warm.tier, "warm");
assert.equal(warm.isHotLead, false);
assert.ok(warm.score >= 40 && warm.score < 70, `Got ${warm.score}`);

// 3. Hot lead: strong dwell, high-intent page, repeat visit
const hot = calculateLeadIntentScore({
  totalDurationMs: 180_000,
  completionRate: 90,
  highIntentPageDwellMs: 45_000,
  repeatVisits: 2,
});
assert.equal(hot.isHotLead, true);
assert.ok(hot.score >= 70, `Expected hot score >= 70, got ${hot.score}`);
assert.ok(hot.signals.length >= 3);

// 4. On Fire lead: maxed out signals, clamped at 100
const onFire = calculateLeadIntentScore({
  totalDurationMs: 600_000,
  completionRate: 150, // tests upper clamping
  highIntentPageDwellMs: 120_000,
  repeatVisits: 5,
  downloaded: true,
  verifiedEmail: true,
});
assert.equal(onFire.score, 100);
assert.equal(onFire.tier, "on_fire");
assert.equal(onFire.isHotLead, true);

// 5. Custom threshold overrides classification
const customThreshold = calculateLeadIntentScore({
  totalDurationMs: 90_000,
  completionRate: 80,
  threshold: 30,
});
assert.equal(customThreshold.isHotLead, true);

// 6. Follow-up draft includes name, document, and lingered pages
const draft = buildHotLeadFollowUpDraft({
  viewerName: "Aarav Sharma",
  viewerEmail: "aarav@acme.io",
  documentName: "Q4 Enterprise Proposal",
  topPages: [4, 7],
  score: 88,
});
assert.ok(draft.subject.includes("Q4 Enterprise Proposal"));
assert.ok(draft.body.includes("Hi Aarav,"));
assert.ok(draft.body.includes("pages 4, 7"));

console.log("intent-scoring.verify: all checks passed");
