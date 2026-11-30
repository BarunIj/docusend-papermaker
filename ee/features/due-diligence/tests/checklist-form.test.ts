import assert from "node:assert/strict";
import { test } from "node:test";

import { auditActionSchema } from "../api/validation";
import { checklistUpdate } from "../components/checklist-form";
import type { AuditChecklistItem } from "../components/contracts";

const item: AuditChecklistItem = {
  id: "check-1",
  title: "Revenue report",
  category: "REVENUE_REPORT",
  required: true,
  weight: 1,
  status: "PRESENT",
  matchedDocumentIds: ["document-1"],
};

function form(values: Record<string, string>) {
  const result = new FormData();
  for (const [name, value] of Object.entries(values)) result.set(name, value);
  return result;
}

test("a reviewer submits a valid verification and never sets manager-only checklist fields", () => {
  const update = checklistUpdate(
    item,
    form({
      title: item.title,
      status: "VERIFIED_BY_REVIEWER",
      matchedDocumentIds: "document-1",
      resolution: "Checked the signed source.",
      weight: "9",
      category: "OTHER",
    }),
    false,
  );
  const request = auditActionSchema.parse({
    action: "updateChecklist",
    ...update,
  });
  assert.equal(request.action, "updateChecklist");
  assert.deepEqual(request, {
    action: "updateChecklist",
    itemId: "check-1",
    resolution: "Checked the signed source.",
    status: "VERIFIED_BY_REVIEWER",
  });
});

test("a manager's decision to make a requirement optional includes its explanation", () => {
  const update = checklistUpdate(
    { ...item, resolution: "Reviewed scope with counsel." },
    form({
      title: item.title,
      status: "PRESENT",
      matchedDocumentIds: "document-1",
      resolution: "Reviewed scope with counsel.",
      weight: "1",
      category: item.category!,
    }),
    true,
  );
  assert.deepEqual(
    auditActionSchema.parse({ action: "updateChecklist", ...update }),
    {
      action: "updateChecklist",
      itemId: "check-1",
      required: false,
      resolution: "Reviewed scope with counsel.",
    },
  );
});
