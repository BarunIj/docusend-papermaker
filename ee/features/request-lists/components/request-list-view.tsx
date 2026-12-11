import { type FormEvent, useState } from "react";

import { useTeam } from "@/context/team-context";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { buildClientUploadLink } from "../lib/client-upload-link";

type Task = {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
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

const documentRequests = {
  KYC: {
    title: "KYC documents",
    description:
      "Please upload the identity or company documents agreed with our team.",
  },
  Tax: {
    title: "Tax documents",
    description: "Please upload the tax documents agreed with our team.",
  },
  Onboarding: {
    title: "Onboarding documents",
    description:
      "Please upload the forms and supporting documents agreed with our team.",
  },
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
    clientLinks: { id: string; name: string | null; url: string }[];
  }>(key, async (url: string) => {
    const result = await fetch(url, { cache: "no-store" });
    if (!result.ok)
      throw new Error("Could not load the request list for this room.");
    return result.json();
  });
  const [saving, setSaving] = useState(false);
  const [requestType, setRequestType] = useState("UPLOAD");
  const [requestTitle, setRequestTitle] = useState("");
  const [requestDescription, setRequestDescription] = useState("");
  const [clientLinkId, setClientLinkId] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const clientLink =
    data?.clientLinks.find((link) => link.id === clientLinkId) ??
    data?.clientLinks[0];
  const [message, setMessage] = useState<string | null>(null);

  async function save(body: Record<string, unknown>) {
    if (!key) return null;
    setMessage(null);
    setSaving(true);
    try {
      const response = await fetch(key, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error();
      const created: { id: string } = await response.json();
      void mutate();
      return created;
    } catch {
      setMessage(
        "Could not save the request. Check the details and try again.",
      );
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const created = await save({
      ...Object.fromEntries(values),
      action: "create",
    });
    if (!created) return;
    setShareUrl(
      values.get("type") === "UPLOAD" && clientLink
        ? buildClientUploadLink(clientLink.url, created.id)
        : null,
    );
    setCopied(false);
    setRequestType("UPLOAD");
    setRequestTitle("");
    setRequestDescription("");
    form.reset();
  }

  async function copyUploadLink(url: string) {
    setShareUrl(url);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Keep the URL visible so it can still be copied manually.
    }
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
          <h3 className="font-medium">Request documents from a client</h3>
          <label className="grid gap-1 text-sm">
            Template
            <select
              name="category"
              defaultValue=""
              className="rounded-md border bg-background p-2"
              onChange={(event) => {
                const preset =
                  documentRequests[
                    event.target.value as keyof typeof documentRequests
                  ];
                if (preset) {
                  setRequestTitle(preset.title);
                  setRequestDescription(preset.description);
                  setRequestType("UPLOAD");
                }
              }}
            >
              <option value="">Custom</option>
              {Object.keys(documentRequests).map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Title
            <Input
              name="title"
              value={requestTitle}
              onChange={(event) => setRequestTitle(event.target.value)}
              maxLength={200}
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            Description
            <Textarea
              name="description"
              value={requestDescription}
              onChange={(event) => setRequestDescription(event.target.value)}
              maxLength={2000}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Assigned visitor email
            <Input name="email" type="email" maxLength={254} required />
          </label>
          <label className="grid gap-1 text-sm">
            Type
            <select
              name="type"
              value={requestType}
              onChange={(event) => setRequestType(event.target.value)}
              className="rounded-md border bg-background p-2"
            >
              <option value="UPLOAD">Upload a document</option>
              <option value="ACKNOWLEDGE">Acknowledge</option>
              <option value="TODO">Other action</option>
            </select>
          </label>
          {clientLink ? (
            <label className="grid gap-1 text-sm">
              Email-verified data room link
              <select
                className="rounded-md border bg-background p-2"
                value={clientLink.id}
                onChange={(event) => setClientLinkId(event.target.value)}
              >
                {data.clientLinks.map((link) => (
                  <option key={link.id} value={link.id}>
                    {link.name || link.url}
                  </option>
                ))}
              </select>
            </label>
          ) : data.enabled ? (
            <p className="text-sm text-muted-foreground">
              Create an active link with email verification to share an upload
              request.
            </p>
          ) : null}
          <Button type="submit" disabled={saving} className="w-fit">
            {saving ? "Saving…" : "Add request"}
          </Button>
        </form>
      )}
      {shareUrl && (
        <div className="grid gap-2 rounded-md border p-4">
          <label htmlFor="client-upload-link" className="text-sm font-medium">
            Client upload link
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="client-upload-link"
              className="min-w-0 flex-1"
              value={shareUrl}
              readOnly
              onFocus={(event) => event.target.select()}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => void copyUploadLink(shareUrl)}
            >
              Copy link
            </Button>
          </div>
          <p className="text-sm text-muted-foreground" role="status">
            {copied
              ? "Link copied."
              : "Share this link with the assigned client."}
          </p>
        </div>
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
            {task.type === "UPLOAD" && clientLink && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void copyUploadLink(
                    buildClientUploadLink(clientLink.url, task.id),
                  )
                }
              >
                Copy client upload link
              </Button>
            )}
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
