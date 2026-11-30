import type { AuditChecklistItem } from "./contracts";

/** Omit unchanged fields, particularly those that require manager permissions. */
export function checklistUpdate(
  item: AuditChecklistItem,
  values: FormData,
  canConfigure: boolean,
) {
  const update: Record<string, unknown> = { itemId: item.id };
  const previousStatus =
    item.status === "VERIFIED" ? "VERIFIED_BY_REVIEWER" : item.status;
  const status = values.get("status");
  if (status && status !== previousStatus) update.status = status;

  const title = values.get("title");
  if (typeof title === "string" && title.trim() !== item.title) {
    update.title = title.trim();
  }

  const assigneeId = values.get("assigneeId") || null;
  if (assigneeId !== (item.assigneeId ?? null)) update.assigneeId = assigneeId;

  const dueDate = values.get("dueAt");
  if ((dueDate || "") !== (item.dueAt?.slice(0, 10) || "")) {
    update.dueAt = dueDate ? new Date(String(dueDate)).toISOString() : null;
  }

  const resolution = String(values.get("resolution") || "").trim();
  if (resolution !== (item.resolution || "") || (update.status && resolution)) {
    update.resolution = resolution;
  }

  const matched = [...new Set(values.getAll("matchedDocumentIds").map(String))];
  const previousMatches = new Set(item.matchedDocumentIds ?? []);
  if (
    matched.length !== previousMatches.size ||
    matched.some((id) => !previousMatches.has(id))
  ) {
    update.matchedDocumentIds = matched;
  }

  if (canConfigure) {
    const required = values.has("required");
    if (required !== item.required) {
      update.required = required;
      if (!required && resolution) update.resolution = resolution;
    }
    const category = values.get("category");
    if (category && category !== item.category) update.category = category;
    const requestedWeight = values.get("weight");
    if (requestedWeight && Number(requestedWeight) !== (item.weight ?? 1)) {
      update.weight = Number(requestedWeight);
    }
  }
  return update;
}
