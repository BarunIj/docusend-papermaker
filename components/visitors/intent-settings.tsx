import { useState } from "react";

import { toast } from "sonner";

import type { IntentSettings } from "@/lib/intent/visit-intent";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function IntentSettingsDialog({
  teamId,
  documentId,
  settings,
  isVideo,
  onSave,
}: {
  teamId: string;
  documentId: string;
  settings: IntentSettings;
  isVideo: boolean;
  onSave: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="ml-auto" variant="outline" size="sm">
          Intent settings
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Hot leads for this document</DialogTitle>
          <DialogDescription>
            Visitors who reach the threshold get a hot lead badge. Subscribe to
            Hot Lead in webhook settings to receive one alert per visit.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const pages = String(form.get("pages") ?? "").trim();
            const keyPages = pages ? pages.split(",").map(Number) : [];
            if (
              keyPages.length > 50 ||
              keyPages.some((p) => !Number.isSafeInteger(p) || p < 1)
            ) {
              toast.error(
                "Enter up to 50 positive page numbers separated by commas.",
              );
              return;
            }
            setSaving(true);
            try {
              const response = await fetch(
                `/api/teams/${teamId}/documents/${documentId}/intent`,
                {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    threshold: Number(form.get("threshold")),
                    keyPages,
                  }),
                },
              );
              if (!response.ok) {
                const result = await response.json().catch(() => null);
                toast.error(result?.error ?? "Could not save intent settings.");
                return;
              }
              onSave();
              setOpen(false);
              toast.success("Intent settings updated.");
            } catch {
              toast.error("Could not save intent settings.");
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="intent-threshold">Score threshold (1–100)</Label>
            <Input
              id="intent-threshold"
              name="threshold"
              type="number"
              min={1}
              max={100}
              required
              defaultValue={settings.threshold}
            />
          </div>
          {!isVideo && (
            <div className="space-y-2">
              <Label htmlFor="intent-pages">Key pages (optional)</Label>
              <Input
                id="intent-pages"
                name="pages"
                placeholder="3, 7, 10"
                defaultValue={settings.keyPages.join(", ")}
              />
              <p className="text-sm text-muted-foreground">
                Choose pages such as pricing or terms. Leave blank to use the
                most viewed page if the visitor spends at least 30 seconds on
                it.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save settings"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
