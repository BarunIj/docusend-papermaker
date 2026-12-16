import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ViewerUploadComponent } from "@/components/viewer-upload-component";

import { useViewerRequestList } from "../../lib/swr/use-viewer-request-list";

export function RequestListSheet({
  linkId,
  dataroomId,
  viewerId,
  requestedTaskId,
  isOpen,
  onOpenChange,
}: {
  linkId: string;
  dataroomId: string;
  viewId?: string;
  viewerId?: string | null;
  requestedTaskId?: string | null;
  isOpen: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const { data, isLoading, error, mutate, key } = useViewerRequestList({
    linkId,
    dataroomId,
    viewerId,
    requestedTaskId,
  });
  const tasks = (data?.tasks ?? []).filter(
    (task) =>
      !requestedTaskId ||
      (task.id === requestedTaskId && task.type === "UPLOAD"),
  );
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(taskId: string) {
    if (!key) return;
    setMessage(null);
    setSubmitting(taskId);
    try {
      const response = await fetch(key, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId }),
      });
      if (!response.ok) throw new Error();
      await mutate();
    } catch {
      setMessage("The request could not be submitted. Reload and try again.");
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <Sheet open={isOpen} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>
            {requestedTaskId ? "Client document upload" : "Requests"}
          </SheetTitle>
          <SheetDescription>
            {requestedTaskId
              ? "Upload the files requested by the data room team."
              : "Items shared with you by the data room team."}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-6 space-y-3">
          {isLoading && <p role="status">Loading requests…</p>}
          {(error || message) && (
            <p role="alert" className="text-destructive">
              {message || "Could not load requests."}
            </p>
          )}
          {!isLoading && !error && !tasks.length && (
            <p className="text-sm text-muted-foreground">
              {requestedTaskId
                ? "This request is unavailable for your account."
                : "No requests are assigned to you."}
            </p>
          )}
          {tasks.map((task) => {
            const actionable =
              !data?.frozen && ["OPEN", "IN_PROGRESS"].includes(task.status);
            return (
              <section
                className="space-y-2 rounded-md border p-4"
                key={task.id}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="font-medium">{task.title}</h3>
                  <span className="text-xs capitalize text-muted-foreground">
                    {task.status.toLowerCase().replace("_", " ")}
                  </span>
                </div>
                {task.description && (
                  <p className="whitespace-pre-wrap break-words text-sm">
                    {task.description}
                  </p>
                )}
                {task.dueDate && (
                  <p className="text-xs text-muted-foreground">
                    Due {new Date(task.dueDate).toLocaleDateString()}
                  </p>
                )}
                {actionable && task.type === "UPLOAD" && viewerId && (
                  <ViewerUploadComponent
                    viewerData={{ id: viewerId, linkId, dataroomId }}
                    teamId="visitor-upload"
                    taskId={task.id}
                    onUploadSuccess={() => void mutate()}
                  />
                )}
                {actionable && task.type !== "UPLOAD" && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={submitting !== null}
                    onClick={() => void submit(task.id)}
                  >
                    {submitting === task.id
                      ? "Submitting…"
                      : task.type === "ACKNOWLEDGE"
                        ? "Acknowledge"
                        : "Submit for review"}
                  </Button>
                )}
              </section>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}
