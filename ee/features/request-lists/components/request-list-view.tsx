import { type FormEvent, useState } from "react";

import { useTeam } from "@/context/team-context";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Task = {
  id: string;
  title: string;
  description: string | null;
  type: string;
  status: string;
  assignments: {
    email: string | null;
    group: { name: string } | null;
    link: { name: string | null } | null;
    viewer: { email: string } | null;
  }[];
  _count: { uploads: number };
};

const statuses = [
  ["OPEN", "Open"],
  ["IN_PROGRESS", "In progress"],
  ["SUBMITTED", "Submitted"],
  ["COMPLETED", "Completed"],
];

export function RequestListView({ dataroomId }: { dataroomId: string }) {
  const team = useTeam()?.currentTeam;
  const key = team
    ? `/api/teams/${team.id}/datarooms/${dataroomId}/request-list`
    : null;
  const { data, error, isLoading, mutate } = useSWR<{
    tasks: Task[];
    frozen: boolean;
    enabled: boolean;
  }>(key, async (url: string) => {
    const result = await fetch(url, { cache: "no-store" });
    if (!result.ok)
      throw new Error("Could not load the request list for this room.");
    return result.json();
  });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save(body: Record<string, unknown>) {
    if (!key) return false;
    setMessage(null);
    setSaving(true);
    try {
      const response = await fetch(key, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error();
      await mutate();
      return true;
    } catch {
      setMessage(
        "Could not save the request. Check the details and try again.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    if (await save({ ...Object.fromEntries(values), action: "create" }))
      form.reset();
  }

  if (error) return <p role="alert">{error.message}</p>;
  if (!data || isLoading) return <p role="status">Loading requests…</p>;
  return (
    <div className="space-y-4">
      {!data.enabled && (
        <p className="text-sm text-muted-foreground">
          Visitor requests are disabled. You can enable them in the data room
          settings.
        </p>
      )}
      {data.frozen && (
        <p className="text-sm text-muted-foreground">
          This room is frozen, so requests are read only.
        </p>
      )}
      {!data.frozen && (
        <form onSubmit={create} className="grid gap-3 rounded-md border p-4">
          <h3 className="font-medium">New request</h3>
          <label className="grid gap-1 text-sm">
            Title
            <Input name="title" maxLength={200} required />
          </label>
          <label className="grid gap-1 text-sm">
            Description
            <Textarea name="description" maxLength={2000} />
          </label>
          <label className="grid gap-1 text-sm">
            Assigned visitor email
            <Input name="email" type="email" maxLength={254} required />
          </label>
          <label className="grid gap-1 text-sm">
            Type
            <select
              name="type"
              defaultValue="UPLOAD"
              className="rounded-md border bg-background p-2"
            >
              <option value="UPLOAD">Upload a document</option>
              <option value="ACKNOWLEDGE">Acknowledge</option>
              <option value="TODO">Other action</option>
            </select>
          </label>
          <Button type="submit" disabled={saving} className="w-fit">
            {saving ? "Saving…" : "Add request"}
          </Button>
        </form>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      {!data.tasks.length && (
        <p className="text-sm text-muted-foreground">No requests yet.</p>
      )}
      {data.tasks.map((task) => (
        <article key={task.id} className="space-y-2 rounded-md border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{task.title}</h3>
            <select
              aria-label={`Status for ${task.title}`}
              disabled={saving || data.frozen}
              className="rounded-md border bg-background p-2 text-sm"
              value={task.status}
              onChange={(event) =>
                void save({
                  action: "status",
                  id: task.id,
                  status: event.target.value,
                })
              }
            >
              {statuses.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {task.description && (
            <p className="whitespace-pre-wrap break-words text-sm">
              {task.description}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            {task.assignments
              .map(
                (assignment) =>
                  assignment.email ||
                  assignment.viewer?.email ||
                  assignment.group?.name ||
                  assignment.link?.name ||
                  "Link",
              )
              .join(", ") || "Unassigned"}
            {task.type === "UPLOAD" &&
              ` · ${task._count.uploads} upload${task._count.uploads === 1 ? "" : "s"}`}
          </p>
        </article>
      ))}
    </div>
  );
}
