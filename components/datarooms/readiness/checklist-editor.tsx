import { useState } from "react";

import {
  MAX_READINESS_ITEMS,
  READINESS_SECTIONS,
  type ReadinessChecklist,
  type ReadinessItem,
  readinessChecklistSchema,
} from "@/lib/dataroom/readiness/schema";
import {
  READINESS_TEMPLATES,
  createReadinessChecklist,
} from "@/lib/dataroom/readiness/templates";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type EditableItem = Omit<ReadinessItem, "phrases"> & { phrasesText: string };

function editableItems(items: ReadinessItem[]): EditableItem[] {
  return items.map(({ phrases, ...item }) => ({
    ...item,
    phrasesText: phrases.join(", "),
  }));
}

const templateFamilies = Array.from(
  new Set(READINESS_TEMPLATES.map(({ family }) => family)),
).filter((family) => family !== null);
const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function ReadinessChecklistEditor({
  initial,
  saving,
  error,
  onSave,
  onClose,
}: {
  initial: ReadinessChecklist;
  saving: boolean;
  error: string | null;
  onSave: (checklist: ReadinessChecklist) => Promise<void>;
  onClose: () => void;
}) {
  const [items, setItems] = useState(() => editableItems(initial.items));
  const [sector, setSector] = useState(initial.sector);
  const [selectedSector, setSelectedSector] = useState(initial.sector);
  const [validationError, setValidationError] = useState<string | null>(null);

  function applyTemplate() {
    const template = createReadinessChecklist(selectedSector);
    if (!template) return;
    setSector(template.sector);
    setValidationError(null);
    setItems(editableItems(template.items));
  }

  function editItem(id: string, update: Partial<EditableItem>) {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, ...update } : item)),
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit readiness checklist</DialogTitle>
          <DialogDescription>
            Choose an industry template or customize the requirements and
            filename phrases for this room.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const checked = readinessChecklistSchema.safeParse({
              sector,
              items: items.map(({ phrasesText, ...item }) => ({
                ...item,
                phrases: [
                  ...new Set(
                    phrasesText
                      .split(",")
                      .map((phrase) => phrase.trim())
                      .filter(Boolean),
                  ),
                ],
              })),
            });
            if (!checked.success) {
              setValidationError(
                checked.error.issues[0]?.message ??
                  "Check the checklist details.",
              );
              return;
            }
            setValidationError(null);
            void onSave(checked.data);
          }}
        >
          <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
            <label className="grid min-w-[12rem] flex-1 gap-1 text-sm">
              Industry template
              <select
                className={selectClass}
                value={selectedSector}
                onChange={(event) => setSelectedSector(event.target.value)}
              >
                <option value="general">General M&amp;A</option>
                {templateFamilies.map((family) => (
                  <optgroup key={family} label={family}>
                    {READINESS_TEMPLATES.filter(
                      (template) => template.family === family,
                    ).map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <Button
              type="button"
              variant="outline"
              onClick={applyTemplate}
              disabled={saving}
            >
              Load template
            </Button>
            <p className="w-full text-xs text-muted-foreground">
              Loading a template replaces the draft checklist and its
              confirmations. Save to apply it to the room.
            </p>
          </div>

          {items.map((item, index) => (
            <div
              key={item.id}
              className="grid gap-2 rounded-md border p-3 sm:grid-cols-2"
            >
              <label className="grid gap-1 text-sm sm:col-span-2">
                Item name
                <Input
                  value={item.title}
                  maxLength={120}
                  required
                  onChange={(event) =>
                    editItem(item.id, {
                      title: event.target.value,
                      confirmation: undefined,
                    })
                  }
                />
              </label>
              <label className="grid gap-1 text-sm">
                Section
                <select
                  className={selectClass}
                  value={item.section}
                  onChange={(event) =>
                    editItem(item.id, {
                      section: event.target.value as ReadinessItem["section"],
                    })
                  }
                >
                  {READINESS_SECTIONS.map((section) => (
                    <option key={section}>{section}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                Requirement
                <select
                  className={selectClass}
                  value={item.requirement}
                  onChange={(event) =>
                    editItem(item.id, {
                      requirement: event.target
                        .value as ReadinessItem["requirement"],
                    })
                  }
                >
                  <option value="required">Required</option>
                  <option value="optional">Optional</option>
                  <option value="not-applicable">Not applicable</option>
                </select>
              </label>
              <label className="grid gap-1 text-sm sm:col-span-2">
                Filename phrases, separated by commas
                <Input
                  value={item.phrasesText}
                  maxLength={1224}
                  onChange={(event) =>
                    editItem(item.id, {
                      phrasesText: event.target.value,
                      confirmation: undefined,
                    })
                  }
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="justify-self-start"
                aria-label={`Remove ${item.title || `item ${index + 1}`}`}
                disabled={items.length < 2 || saving}
                onClick={() =>
                  setItems((current) =>
                    current.filter(({ id }) => id !== item.id),
                  )
                }
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={items.length >= MAX_READINESS_ITEMS || saving}
            onClick={() =>
              setItems((current) => [
                ...current,
                {
                  id: crypto.randomUUID(),
                  title: "",
                  section: "Industry",
                  requirement: "required",
                  phrasesText: "",
                },
              ])
            }
          >
            Add checklist item
          </Button>
          {(validationError || error) && (
            <p role="alert" className="text-sm text-destructive">
              {validationError || error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save checklist"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
