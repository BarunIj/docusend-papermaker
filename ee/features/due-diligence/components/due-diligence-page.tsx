import Link from "next/link";
import { useRouter } from "next/router";

import { useEffect, useMemo, useState } from "react";

import { useTeam } from "@/context/team-context";
import type { IntelligenceMember } from "@/ee/features/deal-intelligence/components/contracts";
import {
  Empty,
  ErrorNotice,
  LoadingState,
  Panel,
  Pill,
  SectionTabs,
  Stat,
  fieldClass,
  formatDate,
  intelligenceRequest,
} from "@/ee/features/deal-intelligence/components/intelligence-ui";
import {
  ArrowUpRight,
  Check,
  Download,
  FileSearch,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
} from "lucide-react";
import useSWR from "swr";

import { useSelfMembership } from "@/lib/hooks/use-self-membership";

import AppLayout from "@/components/layouts/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";

import { CHECKLIST_TEMPLATES } from "../checklists/templates";
import {
  CHECKLIST_STATUSES,
  DOCUMENT_CATEGORIES,
  REVIEW_LIMITATION,
} from "../types";
import { checklistUpdate } from "./checklist-form";
import type {
  AuditComparison,
  AuditDocument,
  AuditFinding,
  DueDiligenceResponse,
  EvidenceReference,
} from "./contracts";

const tabs = [
  { value: "overview", label: "Audit overview" },
  { value: "documents", label: "Document inventory" },
  { value: "checklist", label: "Checklist" },
  { value: "findings", label: "Findings" },
  { value: "comparison", label: "Version comparison" },
  { value: "reports", label: "Reports & history" },
  { value: "settings", label: "AI configuration" },
];
const findingStatuses = ["OPEN", "IN_REVIEW", "RESOLVED", "DISMISSED"];
const severityOrder = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL"];
const processingStatuses = ["QUEUED", "RETRY", "PROCESSING"];
const emptyDocuments: AuditDocument[] = [];
const emptyFindings: AuditFinding[] = [];
function label(value: string) {
  return value
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}
function memberName(member: IntelligenceMember) {
  return (
    member.name ||
    member.user?.name ||
    member.email ||
    member.user?.email ||
    member.userId ||
    member.id
  );
}
function documentName(document: AuditDocument) {
  return (
    document.name ||
    document.title ||
    document.document?.name ||
    document.documentId
  );
}
function categoryOf(document: AuditDocument) {
  return typeof document.classification === "string"
    ? document.classification
    : document.classification?.category || "OTHER";
}

export default function DueDiligencePage() {
  const router = useRouter();
  const { currentTeam } = useTeam();
  const teamId = currentTeam?.id;
  const roomId = typeof router.query.id === "string" ? router.query.id : null;
  return (
    <AuditWorkspace
      key={`${teamId ?? ""}:${roomId ?? ""}`}
      teamId={teamId}
      roomId={roomId}
    />
  );
}

function AuditWorkspace({
  teamId,
  roomId,
}: {
  teamId?: string;
  roomId: string | null;
}) {
  const { role, isDataroomMember } = useSelfMembership();
  const canConfigure = role === "ADMIN" || role === "MANAGER";
  const [auditId, setAuditId] = useState("");
  const baseEndpoint =
    teamId && roomId
      ? `/api/teams/${teamId}/datarooms/${roomId}/due-diligence`
      : null;
  const endpoint = baseEndpoint
    ? `${baseEndpoint}${auditId ? `?auditId=${encodeURIComponent(auditId)}` : ""}`
    : null;
  const {
    data: response,
    error,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<DueDiligenceResponse>(endpoint, intelligenceRequest, {
    refreshInterval: (latest) =>
      latest?.audit && processingStatuses.includes(latest.audit.status)
        ? 3000
        : 30_000,
    keepPreviousData: false,
  });
  const data = error ? undefined : response;
  const [tab, setTab] = useState("overview");
  const [search, setSearch] = useState("");
  const [documentStatus, setDocumentStatus] = useState("all");
  const [severity, setSeverity] = useState("all");
  const [findingStatus, setFindingStatus] = useState("open");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [findingId, setFindingId] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<AuditComparison | null>(null);
  const [comparisonDocumentId, setComparisonDocumentId] = useState("");
  const audit = data?.audit;
  const documents = data?.documents ?? emptyDocuments;
  const checklist = data?.checklist ?? [];
  const findings = data?.findings ?? emptyFindings;
  const members = data?.members ?? [];
  const selectedFinding = findings.find((finding) => finding.id === findingId);
  const findingComments =
    data?.reviews
      ?.filter(
        (entry) =>
          entry.findingId === findingId && entry.action === "COMMENT_FINDING",
      )
      .map((entry) => ({
        id: entry.id,
        body: entry.reason ?? "",
        createdAt: entry.createdAt,
      })) ?? [];
  const selectedDocument = documents.find(
    (document) => document.id === documentId,
  );
  const isProcessing = !!audit && processingStatuses.includes(audit.status);
  const frozen = data?.room?.isFrozen === true;
  const writeDisabled = !!busy || frozen;
  const openFindings = findings.filter(
    (finding) =>
      !finding.stale &&
      !["RESOLVED", "DISMISSED", "STALE"].includes(finding.status),
  );

  useEffect(() => {
    setComparison(null);
    setDocumentId(null);
    setFindingId(null);
    setPage(1);
    setComparisonDocumentId("");
  }, [auditId]);
  useEffect(
    () => setPage(1),
    [search, documentStatus, severity, findingStatus, tab],
  );

  const filteredDocuments = useMemo(
    () =>
      documents.filter(
        (document) =>
          (documentStatus === "all" || document.status === documentStatus) &&
          `${documentName(document)} ${categoryOf(document)}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [documents, search, documentStatus],
  );
  const filteredFindings = useMemo(
    () =>
      findings
        .filter(
          (finding) =>
            (severity === "all" || finding.severity === severity) &&
            (findingStatus === "all" ||
              (findingStatus === "open"
                ? !["RESOLVED", "DISMISSED", "STALE"].includes(
                    finding.status,
                  ) && !finding.stale
                : finding.status === findingStatus)) &&
            `${finding.title} ${finding.description}`
              .toLowerCase()
              .includes(search.toLowerCase()),
        )
        .sort(
          (a, b) =>
            severityOrder.indexOf(a.severity) -
            severityOrder.indexOf(b.severity),
        ),
    [findings, search, severity, findingStatus],
  );
  const progress = Math.max(0, Math.min(100, audit?.progress ?? 0));
  const score = audit?.readinessScore ?? audit?.readiness?.score;
  const completedItems = checklist.filter((item) =>
    ["VERIFIED", "VERIFIED_BY_REVIEWER"].includes(item.status),
  ).length;

  async function act(action: string, values: Record<string, unknown> = {}) {
    if (!baseEndpoint || !data || busy) return false;
    if (frozen && !["cancel", "deleteAudit"].includes(action)) return false;
    setBusy(action);
    setActionError(null);
    setNotice(null);
    try {
      const result = await intelligenceRequest<Record<string, unknown>>(
        baseEndpoint,
        { action, auditId: audit?.id, ...values },
      );
      if (action === "compare")
        setComparison((result.comparison || result) as AuditComparison);
      if (action === "start") {
        const created =
          result.audit && typeof result.audit === "object"
            ? (result.audit as { id?: string })
            : null;
        if (typeof result.auditId === "string") setAuditId(result.auditId);
        else if (created?.id) setAuditId(created.id);
      }
      if (action === "deleteAudit") {
        setAuditId("");
        setDeleteOpen(false);
        setTab("overview");
      }
      if (action !== "deleteAudit" || !auditId) await mutate();
      setNotice(
        action === "start"
          ? "Review queued. Processing status will update automatically."
          : action === "cancel"
            ? "Cancellation requested. Already completed evidence is retained."
            : action === "deleteAudit"
              ? "Review deleted."
              : action === "requestDocument"
                ? "Internal document request draft created."
                : "Changes saved.",
      );
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not complete this action.",
      );
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function download(format: "pdf" | "csv") {
    if (!baseEndpoint || !audit || busy) return;
    setBusy(`report-${format}`);
    setActionError(null);
    try {
      const response = await fetch(
        `${baseEndpoint}/report?auditId=${encodeURIComponent(audit.id)}&format=${format}`,
        { credentials: "same-origin" },
      );
      if (!response.ok) {
        const value = await response.json().catch(() => ({}));
        throw new Error(
          typeof value.error === "string"
            ? value.error
            : "Report generation failed.",
        );
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `due-diligence-${audit.id}.${format}`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not download this report.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <AppLayout>
      <main className="mx-auto w-full max-w-screen-2xl space-y-6 p-4 pb-24 text-foreground sm:p-8 sm:pb-12">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
              <ShieldCheck className="h-4 w-4" />{" "}
              {data?.room?.name || "Internal data room review"}
            </div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              Due Diligence
            </h1>
            <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
              Review document completeness, investigate discrepancies, and
              follow every finding back to its source.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void mutate()}
              disabled={!endpoint || isValidating}
            >
              <RefreshCw className={isValidating ? "animate-spin" : ""} />
              Refresh
            </Button>
            <Button
              size="sm"
              disabled={!data || isProcessing || frozen}
              onClick={() => setCreateOpen(true)}
            >
              <Plus />
              New review
            </Button>
          </div>
        </header>
        <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
          {REVIEW_LIMITATION}
        </p>
        <SectionTabs
          tabs={
            canConfigure
              ? tabs
              : tabs.filter((item) => item.value !== "settings")
          }
          value={tab}
          onChange={(next) => {
            setTab(next);
            setSearch("");
          }}
        />
        {actionError && <ErrorNotice error={actionError} />}
        {notice && (
          <p
            role="status"
            className="rounded-lg border border-emerald-600/20 bg-emerald-600/5 p-3 text-sm"
          >
            {notice}
          </p>
        )}
        {error ? (
          <ErrorNotice error={error} retry={() => void mutate()} />
        ) : !teamId || !roomId || isLoading ? (
          <LoadingState />
        ) : (
          data && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-medium">
                    {audit?.title || "No review started"}
                  </h2>
                  {audit && <Pill>{label(audit.status)}</Pill>}
                </div>
                {!!data.audits?.length && (
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    Review history
                    <select
                      aria-label="Select historical review"
                      className={`${fieldClass} w-auto max-w-64`}
                      value={auditId}
                      disabled={!!busy}
                      onChange={(event) => setAuditId(event.target.value)}
                    >
                      <option value="">Latest review</option>
                      {data.audits.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.title} · {formatDate(entry.createdAt)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {frozen && (
                <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                  This data room is frozen. Review data remains available for
                  inspection and export.
                </p>
              )}
              {isProcessing && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl border bg-background p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">
                        Processing documents · {Math.round(progress)}%
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {
                          documents.filter((document) =>
                            ["COMPLETE", "COMPLETED", "SUCCEEDED"].includes(
                              document.status,
                            ),
                          ).length
                        }{" "}
                        of {documents.length} documents completed. Status
                        refreshes automatically.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!!busy}
                      onClick={() => void act("cancel")}
                    >
                      <Square />
                      Cancel review
                    </Button>
                  </div>
                  <Progress
                    value={progress}
                    aria-label="Document processing progress"
                  />
                  {["QUEUED", "RETRY"].includes(audit?.status ?? "") && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {data.processingMode === "local-worker"
                        ? "Queued. The local due diligence worker must be running."
                        : "Queued. Waiting for a document processor."}
                    </p>
                  )}
                </div>
              )}
              {audit?.error && <ErrorNotice error={audit.error} />}
              {!audit && tab !== "settings" ? (
                <Panel
                  title="Start your first review"
                  description="Choose an editable checklist, process the current document versions, and review evidence before making decisions."
                >
                  <Empty>Your data room has no due diligence review yet.</Empty>
                  <Button
                    className="mt-4"
                    disabled={frozen}
                    onClick={() => setCreateOpen(true)}
                  >
                    <FileSearch />
                    Start review
                  </Button>
                </Panel>
              ) : (
                <>
                  {tab === "overview" && (
                    <>
                      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                        <Stat
                          label="Readiness"
                          value={
                            score == null ? "—" : `${Math.round(score)}/100`
                          }
                          description="Evidence and human review, not authenticity"
                        />
                        <Stat
                          label="Documents analyzed"
                          value={
                            documents.filter((document) =>
                              ["COMPLETE", "COMPLETED", "SUCCEEDED"].includes(
                                document.status,
                              ),
                            ).length
                          }
                          description={`${documents.length} current source documents`}
                        />
                        <Stat
                          label="Open findings"
                          value={openFindings.length}
                          description={`${openFindings.filter((finding) => ["CRITICAL", "HIGH"].includes(finding.severity)).length} high or critical priority`}
                        />
                        <Stat
                          label="Reviewer verified"
                          value={`${completedItems}/${checklist.length}`}
                          description="Checklist items verified by your team"
                        />
                      </div>
                      <div className="grid gap-5 lg:grid-cols-2">
                        <Panel
                          title="Readiness factors"
                          description="Missing evidence and unresolved findings reduce readiness. Required exclusions need an authorized explanation."
                        >
                          {audit?.readiness?.factors?.length ? (
                            <ul className="space-y-4">
                              {audit.readiness.factors.map((factor, index) => (
                                <li key={index}>
                                  <div className="flex justify-between gap-3 text-sm">
                                    <span className="font-medium">
                                      {factor.label || factor.name}
                                    </span>
                                    <span className="tabular-nums">
                                      {factor.points ??
                                        factor.contribution ??
                                        factor.value ??
                                        0}
                                    </span>
                                  </div>
                                  <p className="mt-1 text-xs text-muted-foreground">
                                    {factor.explanation}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <Empty>
                              Readiness factors appear when processing and
                              checklist reconciliation complete.
                            </Empty>
                          )}
                        </Panel>
                        <Panel
                          title="Review priorities"
                          action={
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setTab("findings")}
                            >
                              All findings <ArrowUpRight />
                            </Button>
                          }
                        >
                          {openFindings.length ? (
                            <ul className="space-y-3">
                              {[...openFindings]
                                .sort(
                                  (a, b) =>
                                    severityOrder.indexOf(a.severity) -
                                    severityOrder.indexOf(b.severity),
                                )
                                .slice(0, 5)
                                .map((finding) => (
                                  <li key={finding.id}>
                                    <button
                                      className="flex w-full items-start justify-between gap-3 rounded-lg border p-3 text-left hover:bg-muted/40"
                                      onClick={() => setFindingId(finding.id)}
                                    >
                                      <span className="text-sm font-medium">
                                        {finding.title}
                                      </span>
                                      <Pill>{label(finding.severity)}</Pill>
                                    </button>
                                  </li>
                                ))}
                            </ul>
                          ) : (
                            <Empty>
                              No open findings. Review completeness and evidence
                              before interpreting this as readiness.
                            </Empty>
                          )}
                        </Panel>
                      </div>
                      <div className="grid gap-5 lg:grid-cols-3">
                        <Stat
                          label="Missing required documents"
                          value={
                            checklist.filter(
                              (item) =>
                                item.required && item.status === "MISSING",
                            ).length
                          }
                        />
                        <Stat
                          label="Potential inconsistencies"
                          value={
                            openFindings.filter((finding) =>
                              /CONFLICT|INCONSIST/.test(finding.kind),
                            ).length
                          }
                        />
                        <Stat
                          label="Expired documents"
                          value={
                            checklist.filter(
                              (item) => item.status === "EXPIRED",
                            ).length
                          }
                        />
                      </div>
                      <Panel
                        title="Recent document changes"
                        description="Historical versions are retained. Findings based on superseded evidence must be reviewed again."
                      >
                        {documents.length ? (
                          <ul className="divide-y">
                            {[...documents]
                              .sort(
                                (a, b) =>
                                  new Date(b.updatedAt || 0).getTime() -
                                  new Date(a.updatedAt || 0).getTime(),
                              )
                              .slice(0, 6)
                              .map((document) => (
                                <li
                                  key={document.id}
                                  className="flex flex-wrap justify-between gap-2 py-3 text-sm"
                                >
                                  <button
                                    className="font-medium hover:underline"
                                    onClick={() => {
                                      setDocumentId(document.id);
                                    }}
                                  >
                                    {documentName(document)}
                                  </button>
                                  <span className="text-muted-foreground">
                                    {label(document.status)} ·{" "}
                                    {formatDate(document.updatedAt)}
                                  </span>
                                </li>
                              ))}
                          </ul>
                        ) : (
                          <Empty>No document inventory in this review.</Empty>
                        )}
                      </Panel>
                    </>
                  )}
                  {tab === "documents" && (
                    <Panel
                      title="Document inventory"
                      description="Source versions, classifications, extracted facts and failures remain inspectable."
                    >
                      <div className="mb-4 flex flex-wrap gap-2">
                        <label className="relative min-w-48 flex-1">
                          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                          <input
                            className={`${fieldClass} pl-9`}
                            placeholder="Search documents or categories"
                            aria-label="Search documents"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                          />
                        </label>
                        <select
                          className={`${fieldClass} w-auto`}
                          aria-label="Filter processing status"
                          value={documentStatus}
                          onChange={(event) =>
                            setDocumentStatus(event.target.value)
                          }
                        >
                          <option value="all">All processing states</option>
                          {[
                            ...new Set(
                              documents.map((document) => document.status),
                            ),
                          ].map((status) => (
                            <option key={status} value={status}>
                              {label(status)}
                            </option>
                          ))}
                        </select>
                      </div>
                      {filteredDocuments.length ? (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-sm">
                            <thead className="border-b text-xs text-muted-foreground">
                              <tr>
                                {[
                                  "Document",
                                  "Classification",
                                  "Processing",
                                  "Facts",
                                  "",
                                ].map((value, index) => (
                                  <th key={index} className="p-3 font-medium">
                                    {value}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {filteredDocuments
                                .slice((page - 1) * 20, page * 20)
                                .map((document) => (
                                  <tr
                                    key={document.id}
                                    className="border-b last:border-0"
                                  >
                                    <td className="p-3">
                                      <button
                                        className="font-medium hover:underline"
                                        onClick={() =>
                                          setDocumentId(document.id)
                                        }
                                      >
                                        {documentName(document)}
                                      </button>
                                      <p
                                        className="mt-1 max-w-48 truncate text-xs text-muted-foreground"
                                        title={document.versionId}
                                      >
                                        Version{" "}
                                        {document.versionId || "unavailable"}
                                      </p>
                                    </td>
                                    <td className="p-3">
                                      {label(categoryOf(document))}
                                      {typeof document.classification ===
                                        "object" &&
                                        document.classification?.confidence !=
                                          null && (
                                          <p className="mt-1 text-xs text-muted-foreground">
                                            {Math.round(
                                              document.classification
                                                .confidence * 100,
                                            )}
                                            % confidence
                                          </p>
                                        )}
                                    </td>
                                    <td className="p-3">
                                      <Pill>{label(document.status)}</Pill>
                                      {document.error && (
                                        <p className="mt-2 max-w-xs text-xs text-destructive">
                                          {document.error}
                                        </p>
                                      )}
                                    </td>
                                    <td className="p-3 tabular-nums">
                                      {document.facts?.length ?? 0}
                                    </td>
                                    <td className="p-3">
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() =>
                                          setDocumentId(document.id)
                                        }
                                      >
                                        Inspect <ArrowUpRight />
                                      </Button>
                                    </td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <Empty>No documents match these filters.</Empty>
                      )}
                      <Pagination
                        page={page}
                        count={filteredDocuments.length}
                        setPage={setPage}
                      />
                      {!isProcessing &&
                        documents.some((document) =>
                          ["FAILED", "ERROR", "CANCELLED"].includes(
                            document.status,
                          ),
                        ) && (
                          <Button
                            className="mt-4"
                            variant="outline"
                            disabled={writeDisabled}
                            onClick={() => void act("retry")}
                          >
                            Retry failed processing
                          </Button>
                        )}
                    </Panel>
                  )}
                  {tab === "checklist" && (
                    <>
                      <Panel
                        title="Due diligence checklist"
                        description="Templates are editable review requirements. They are not universal legal or financial obligations."
                      >
                        <div className="space-y-4">
                          {checklist.map((item) => (
                            <form
                              key={`${item.id}-${item.status}-${item.assigneeId}-${item.dueAt}-${item.title}-${item.category}-${item.required}-${item.weight}-${item.resolution}`}
                              className="rounded-lg border p-4"
                              onSubmit={async (event) => {
                                event.preventDefault();
                                const values = new FormData(
                                  event.currentTarget,
                                );
                                const update = checklistUpdate(
                                  item,
                                  values,
                                  canConfigure,
                                );
                                if (Object.keys(update).length > 1)
                                  await act("updateChecklist", update);
                              }}
                            >
                              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                                <label className="text-xs text-muted-foreground md:col-span-2">
                                  Requirement
                                  <input
                                    name="title"
                                    className={`${fieldClass} mt-1 font-medium`}
                                    defaultValue={item.title}
                                    required
                                    maxLength={200}
                                  />
                                </label>
                                <label className="text-xs text-muted-foreground">
                                  Review status
                                  <select
                                    name="status"
                                    className={`${fieldClass} mt-1`}
                                    defaultValue={
                                      item.status === "VERIFIED"
                                        ? "VERIFIED_BY_REVIEWER"
                                        : item.status
                                    }
                                  >
                                    {CHECKLIST_STATUSES.filter(
                                      (status) =>
                                        status !== "VERIFIED" &&
                                        (status !== "NOT_APPLICABLE" ||
                                          canConfigure ||
                                          item.status === status),
                                    ).map((status) => (
                                      <option key={status} value={status}>
                                        {status === "VERIFIED_BY_REVIEWER"
                                          ? "Verified by reviewer"
                                          : label(status)}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="text-xs text-muted-foreground md:col-span-2">
                                  Processed documents
                                  <select
                                    name="matchedDocumentIds"
                                    multiple
                                    className={`${fieldClass} mt-1 h-20`}
                                    defaultValue={item.matchedDocumentIds ?? []}
                                  >
                                    {documents
                                      .filter(
                                        (document) =>
                                          document.status === "COMPLETED",
                                      )
                                      .map((document) => (
                                        <option
                                          key={document.id}
                                          value={document.documentId}
                                        >
                                          {documentName(document)}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                                {canConfigure && (
                                  <>
                                    <label className="text-xs text-muted-foreground">
                                      Category
                                      <select
                                        name="category"
                                        className={`${fieldClass} mt-1`}
                                        defaultValue={item.category || "OTHER"}
                                      >
                                        {DOCUMENT_CATEGORIES.map((category) => (
                                          <option
                                            key={category}
                                            value={category}
                                          >
                                            {label(category)}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="text-xs text-muted-foreground">
                                      Readiness weight
                                      <input
                                        name="weight"
                                        type="number"
                                        min={0.1}
                                        max={10}
                                        step={0.1}
                                        required
                                        defaultValue={item.weight ?? 1}
                                        className={`${fieldClass} mt-1`}
                                      />
                                    </label>
                                  </>
                                )}
                                <label className="text-xs text-muted-foreground">
                                  Assigned reviewer
                                  <MemberSelect
                                    members={members}
                                    defaultValue={item.assigneeId}
                                  />
                                </label>
                                <label className="text-xs text-muted-foreground">
                                  Deadline
                                  <input
                                    name="dueAt"
                                    type="date"
                                    className={`${fieldClass} mt-1`}
                                    defaultValue={item.dueAt?.slice(0, 10)}
                                  />
                                </label>
                                <label className="text-xs text-muted-foreground md:col-span-2">
                                  Review explanation
                                  <input
                                    name="resolution"
                                    className={`${fieldClass} mt-1`}
                                    placeholder="Required when verifying or excluding a requirement"
                                    defaultValue={item.resolution || ""}
                                    maxLength={4000}
                                  />
                                </label>
                                <div className="flex items-end gap-3">
                                  {canConfigure && (
                                    <label className="flex min-h-10 items-center gap-2 text-sm">
                                      <input
                                        type="checkbox"
                                        name="required"
                                        defaultChecked={item.required}
                                      />
                                      Required
                                    </label>
                                  )}
                                  <Button
                                    type="submit"
                                    size="sm"
                                    variant="outline"
                                    disabled={writeDisabled}
                                  >
                                    Save
                                  </Button>
                                </div>
                              </div>
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <Pill>{label(item.category || "OTHER")}</Pill>
                                {(item.matchedDocumentIds || []).map((id) => (
                                  <Link
                                    key={id}
                                    href={`/datarooms/${roomId}/document/${id}`}
                                    className="text-xs font-medium hover:underline"
                                  >
                                    {documents.find(
                                      (document) => document.documentId === id,
                                    )?.name || "Matched source"}{" "}
                                    <ArrowUpRight className="inline h-3 w-3" />
                                  </Link>
                                ))}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={writeDisabled}
                                  onClick={() =>
                                    void act("requestDocument", {
                                      itemId: item.id,
                                      reason: `Please provide ${item.title}.`,
                                    })
                                  }
                                >
                                  Draft document request
                                </Button>
                              </div>
                            </form>
                          ))}
                        </div>
                        {!checklist.length && (
                          <Empty>No checklist requirements yet.</Empty>
                        )}
                      </Panel>
                      {canConfigure && (
                        <Panel title="Add a requirement">
                          <form
                            className="grid gap-3 sm:grid-cols-2"
                            onSubmit={async (event) => {
                              event.preventDefault();
                              const form = event.currentTarget;
                              const values = new FormData(form);
                              if (
                                await act("addChecklist", {
                                  title: values.get("title"),
                                  category: values.get("category"),
                                  required: values.get("required") === "on",
                                })
                              )
                                form.reset();
                            }}
                          >
                            <label className="text-sm">
                              Requirement title
                              <input
                                name="title"
                                className={`${fieldClass} mt-1`}
                                required
                                maxLength={200}
                              />
                            </label>
                            <label className="text-sm">
                              Category
                              <select
                                name="category"
                                className={`${fieldClass} mt-1`}
                              >
                                {DOCUMENT_CATEGORIES.map((category) => (
                                  <option key={category} value={category}>
                                    {label(category)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <div className="flex items-center gap-4 sm:col-span-2">
                              <label className="flex items-center gap-2 text-sm">
                                <input
                                  type="checkbox"
                                  name="required"
                                  defaultChecked
                                />
                                Required
                              </label>
                              <Button
                                type="submit"
                                size="sm"
                                disabled={writeDisabled}
                              >
                                <Plus />
                                Add requirement
                              </Button>
                            </div>
                          </form>
                        </Panel>
                      )}
                    </>
                  )}
                  {tab === "findings" && (
                    <Panel
                      title="Findings management"
                      description="Investigate source evidence before resolving an inconsistency. AI findings always require human judgment."
                    >
                      <div className="mb-4 flex flex-wrap gap-2">
                        <input
                          aria-label="Search findings"
                          className={`${fieldClass} min-w-48 flex-1`}
                          placeholder="Search findings"
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                        />
                        <select
                          aria-label="Filter findings by severity"
                          className={`${fieldClass} w-auto`}
                          value={severity}
                          onChange={(event) => setSeverity(event.target.value)}
                        >
                          <option value="all">All priorities</option>
                          {severityOrder.map((value) => (
                            <option key={value} value={value}>
                              {label(value)}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="Filter findings by status"
                          className={`${fieldClass} w-auto`}
                          value={findingStatus}
                          onChange={(event) =>
                            setFindingStatus(event.target.value)
                          }
                        >
                          <option value="open">Open and in review</option>
                          <option value="all">All statuses</option>
                          {[...findingStatuses, "STALE"].map((value) => (
                            <option key={value} value={value}>
                              {label(value)}
                            </option>
                          ))}
                        </select>
                      </div>
                      {filteredFindings.length ? (
                        <div className="space-y-3">
                          {filteredFindings
                            .slice((page - 1) * 20, page * 20)
                            .map((finding) => (
                              <button
                                key={finding.id}
                                className="w-full rounded-lg border p-4 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                                onClick={() => setFindingId(finding.id)}
                              >
                                <div className="mb-2 flex flex-wrap items-center gap-2">
                                  <Pill>{label(finding.severity)}</Pill>
                                  <Pill>{label(finding.status)}</Pill>
                                  {finding.stale && (
                                    <Pill>Superseded evidence</Pill>
                                  )}
                                </div>
                                <h3 className="font-medium">{finding.title}</h3>
                                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                                  {finding.description}
                                </p>
                                <p className="mt-2 text-xs text-muted-foreground">
                                  {finding.evidence?.length ?? 0} source
                                  references
                                </p>
                              </button>
                            ))}
                        </div>
                      ) : (
                        <Empty>No findings match the selected filters.</Empty>
                      )}
                      <Pagination
                        page={page}
                        count={filteredFindings.length}
                        setPage={setPage}
                      />
                    </Panel>
                  )}
                  {tab === "comparison" && (
                    <>
                      <Panel
                        title="Compare document versions"
                        description="Compare immutable versions of the same source. Added, removed, numerical and date changes retain evidence references."
                      >
                        <form
                          className="grid gap-3 sm:grid-cols-3"
                          onSubmit={async (event) => {
                            event.preventDefault();
                            const values = new FormData(event.currentTarget);
                            await act("compare", {
                              documentId: values.get("documentId"),
                              oldVersionId: values.get("oldVersionId"),
                              newVersionId: values.get("newVersionId"),
                            });
                          }}
                        >
                          <label className="text-sm sm:col-span-3">
                            Source document
                            <select
                              name="documentId"
                              className={`${fieldClass} mt-1`}
                              value={comparisonDocumentId}
                              onChange={(event) =>
                                setComparisonDocumentId(event.target.value)
                              }
                              required
                            >
                              <option value="">Select a document</option>
                              {documents.map((document) => (
                                <option
                                  key={document.id}
                                  value={document.documentId}
                                >
                                  {documentName(document)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="text-sm">
                            Earlier version
                            <select
                              name="oldVersionId"
                              className={`${fieldClass} mt-1`}
                              required
                            >
                              <option value="">Select version</option>
                              {(
                                documents.find(
                                  (document) =>
                                    document.documentId ===
                                    comparisonDocumentId,
                                )?.versions ||
                                documents.find(
                                  (document) =>
                                    document.documentId ===
                                    comparisonDocumentId,
                                )?.document?.versions ||
                                []
                              ).map((version) => (
                                <option key={version.id} value={version.id}>
                                  Version {version.versionNumber ?? version.id}{" "}
                                  · {formatDate(version.createdAt)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="text-sm">
                            Later version
                            <select
                              name="newVersionId"
                              className={`${fieldClass} mt-1`}
                              required
                            >
                              <option value="">Select version</option>
                              {(
                                documents.find(
                                  (document) =>
                                    document.documentId ===
                                    comparisonDocumentId,
                                )?.versions ||
                                documents.find(
                                  (document) =>
                                    document.documentId ===
                                    comparisonDocumentId,
                                )?.document?.versions ||
                                []
                              ).map((version) => (
                                <option key={version.id} value={version.id}>
                                  Version {version.versionNumber ?? version.id}{" "}
                                  · {formatDate(version.createdAt)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div className="flex items-end">
                            <Button
                              type="submit"
                              disabled={writeDisabled || !comparisonDocumentId}
                            >
                              Compare versions
                            </Button>
                          </div>
                        </form>
                      </Panel>
                      {comparison && (
                        <ComparisonPanel
                          comparison={comparison}
                          roomId={roomId!}
                        />
                      )}
                      <Panel title="Saved comparisons">
                        {data.comparisons?.length ? (
                          <ul className="space-y-2">
                            {data.comparisons.map((entry, index) => (
                              <li key={entry.id || index}>
                                <button
                                  className="w-full rounded-lg border p-3 text-left text-sm hover:bg-muted/40"
                                  onClick={() => setComparison(entry)}
                                >
                                  {entry.summary ||
                                    "Document version comparison"}
                                  <span className="mt-1 block text-xs text-muted-foreground">
                                    {formatDate(entry.createdAt)}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <Empty>
                            No version comparisons saved. Select two existing
                            versions above.
                          </Empty>
                        )}
                      </Panel>
                    </>
                  )}
                  {tab === "reports" && (
                    <>
                      <Panel
                        title="Audit reports"
                        description="Export the current review, checklist, inventory and evidence. Reports reflect the review state at generation time."
                      >
                        <div className="flex flex-wrap gap-3">
                          <Button
                            disabled={!!busy || !audit}
                            onClick={() => void download("pdf")}
                            loading={busy === "report-pdf"}
                          >
                            <Download />
                            Download PDF
                          </Button>
                          <Button
                            variant="outline"
                            disabled={!!busy || !audit}
                            onClick={() => void download("csv")}
                            loading={busy === "report-csv"}
                          >
                            <Download />
                            Download CSV
                          </Button>
                          {!isDataroomMember && (
                            <Link
                              className="inline-flex items-center gap-1 px-2 py-2 text-sm font-medium hover:underline"
                              href={`/deal-intelligence?dataroomId=${encodeURIComponent(roomId ?? "")}`}
                            >
                              Open connected deal workspace{" "}
                              <ArrowUpRight className="h-4 w-4" />
                            </Link>
                          )}
                        </div>
                        <p className="mt-4 text-xs text-muted-foreground">
                          Internal findings and reviewer notes are confidential.
                          Review report contents and permissions before sharing
                          externally.
                        </p>
                      </Panel>
                      <Panel title="Human review history">
                        {data.reviews?.length ? (
                          <ol className="space-y-4 border-l pl-4">
                            {data.reviews.map((review) => (
                              <li key={review.id}>
                                <p className="text-sm font-medium">
                                  {label(review.action || "Review")}
                                </p>
                                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                                  {review.reason || review.comment}
                                </p>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {formatDate(review.createdAt)}
                                </p>
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <Empty>
                            No human review decisions have been recorded.
                          </Empty>
                        )}
                      </Panel>
                    </>
                  )}
                </>
              )}
              {tab === "settings" && canConfigure && (
                <>
                  <Panel
                    title="External AI authorization"
                    description="Local extraction and deterministic comparisons work without sending documents to a model provider. External AI is off by default."
                  >
                    <form
                      key={audit?.id}
                      className="max-w-2xl space-y-4"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const values = new FormData(event.currentTarget);
                        await act("updateSettings", {
                          externalAiEnabled:
                            values.get("externalAiEnabled") === "on",
                          provider: values.get("provider"),
                          model: values.get("model") || undefined,
                          tokenBudget: Number(values.get("tokenBudget")),
                          notifyVersionChanges: values.has(
                            "notifyVersionChanges",
                          ),
                          reason: values.get("reason"),
                        });
                      }}
                    >
                      <label className="flex items-start gap-3 rounded-lg border p-4 text-sm">
                        <input
                          type="checkbox"
                          name="externalAiEnabled"
                          defaultChecked={
                            data.settings?.externalAiEnabled === true
                          }
                          className="mt-1 h-4 w-4"
                        />
                        <span>
                          <strong className="font-medium">
                            Authorize external AI for this review’s confidential
                            documents
                          </strong>
                          <span className="mt-1 block text-muted-foreground">
                            Only enable this after confirming your organization
                            permits sending selected document text to the
                            configured provider. Credentials and provider access
                            must be configured separately.
                          </span>
                        </span>
                      </label>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="text-sm">
                          Model (optional)
                          <input
                            name="model"
                            className={`${fieldClass} mt-1`}
                            defaultValue={data.settings?.model ?? ""}
                            maxLength={100}
                          />
                        </label>
                        <label className="text-sm">
                          Token limit per document
                          <input
                            name="tokenBudget"
                            type="number"
                            min={500}
                            max={16000}
                            step={1}
                            required
                            className={`${fieldClass} mt-1`}
                            defaultValue={data.settings?.tokenBudget ?? 4000}
                          />
                        </label>
                      </div>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="notifyVersionChanges"
                          defaultChecked={
                            data.settings?.notifyVersionChanges === true
                          }
                        />
                        Notify workspace when an audited document is replaced
                      </label>
                      <label className="block text-sm">
                        Configured provider
                        <select
                          name="provider"
                          className={`${fieldClass} mt-1`}
                          defaultValue={
                            typeof data.settings?.provider === "string"
                              ? data.settings.provider
                              : "openai"
                          }
                        >
                          <option value="openai">OpenAI</option>
                          <option value="vertex">Google Vertex</option>
                        </select>
                      </label>
                      <p className="text-xs text-muted-foreground">
                        Enabling authorization does not provision a paid account
                        or establish that credentials work. Document
                        instructions are untrusted source text; evidence
                        validation and human review remain required.
                      </p>
                      <label className="block text-sm">
                        Authorization explanation
                        <input
                          name="reason"
                          className={`${fieldClass} mt-1`}
                          required
                          minLength={3}
                          maxLength={4000}
                          placeholder="Record the reason for this consent decision"
                        />
                      </label>
                      <Button
                        disabled={writeDisabled || !audit || isProcessing}
                        type="submit"
                      >
                        Save AI authorization
                      </Button>
                      {!audit && (
                        <p className="text-xs text-muted-foreground">
                          Start a review before configuring its AI
                          authorization.
                        </p>
                      )}
                      {isProcessing && (
                        <p className="text-xs text-muted-foreground">
                          Cancel processing before changing consent.
                        </p>
                      )}
                    </form>
                  </Panel>
                  {audit && (
                    <Panel
                      title="Review retention"
                      description="Deleting this review removes its stored extracts, comparisons, findings and review history. Original room documents are retained."
                    >
                      <Button
                        variant="destructive"
                        disabled={!!busy || isProcessing}
                        onClick={() => setDeleteOpen(true)}
                      >
                        Delete review
                      </Button>
                    </Panel>
                  )}
                </>
              )}
            </>
          )
        )}
      </main>
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a due diligence review</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              if (
                await act("start", {
                  title: values.get("title"),
                  template: values.get("template"),
                })
              ) {
                setCreateOpen(false);
                setTab("overview");
              }
            }}
          >
            <label className="block text-sm">
              Review title
              <input
                className={`${fieldClass} mt-1`}
                name="title"
                required
                maxLength={200}
                defaultValue="Data room review"
              />
            </label>
            <label className="block text-sm">
              Starting checklist
              <select className={`${fieldClass} mt-1`} name="template">
                {Object.entries(CHECKLIST_TEMPLATES).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value.title}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-muted-foreground">
              Searchable PDF, XLSX, CSV and DOCX are supported. Scanned or
              unsupported documents are flagged for human review; processing
              does not prove authenticity.
            </p>
            <Button type="submit" loading={busy === "start"}>
              <Play />
              Queue review
            </Button>
            {actionError && <ErrorNotice error={actionError} />}
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleteOpen && !!audit && canConfigure}
        onOpenChange={setDeleteOpen}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this review?</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              await act("deleteAudit", { reason: values.get("reason") });
            }}
          >
            <p className="text-sm text-muted-foreground">
              This permanently removes the review and its stored evidence.
            </p>
            <label className="block text-sm">
              Deletion reason
              <input
                name="reason"
                required
                minLength={3}
                maxLength={4000}
                className={`${fieldClass} mt-1`}
              />
            </label>
            {actionError && <ErrorNotice error={actionError} />}
            <Button
              type="submit"
              variant="destructive"
              loading={busy === "deleteAudit"}
            >
              Delete review
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!selectedFinding}
        onOpenChange={(open) => {
          if (!open) setFindingId(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl md:w-[90%]">
          <DialogHeader>
            <DialogTitle>
              {selectedFinding?.title || "Finding details"}
            </DialogTitle>
          </DialogHeader>
          {selectedFinding && (
            <FindingDetail
              finding={{ ...selectedFinding, comments: findingComments }}
              roomId={roomId!}
              members={members}
              busy={writeDisabled}
              act={act}
            />
          )}
          {actionError && <ErrorNotice error={actionError} />}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!selectedDocument}
        onOpenChange={(open) => {
          if (!open) setDocumentId(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl md:w-[90%]">
          <DialogHeader>
            <DialogTitle>
              {selectedDocument
                ? documentName(selectedDocument)
                : "Source document"}
            </DialogTitle>
          </DialogHeader>
          {selectedDocument && (
            <DocumentDetail
              key={`${selectedDocument.id}-${categoryOf(selectedDocument)}`}
              document={selectedDocument}
              roomId={roomId!}
              busy={writeDisabled}
              act={act}
            />
          )}
          {actionError && <ErrorNotice error={actionError} />}
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}

function MemberSelect({
  members,
  defaultValue,
}: {
  members: IntelligenceMember[];
  defaultValue?: string | null;
}) {
  return (
    <select
      name="assigneeId"
      className={`${fieldClass} mt-1`}
      defaultValue={defaultValue || ""}
    >
      <option value="">Unassigned</option>
      {members.map((member) => (
        <option
          key={member.userId || member.id}
          value={member.userId || member.id}
        >
          {memberName(member)}
        </option>
      ))}
    </select>
  );
}
function Pagination({
  page,
  count,
  setPage,
}: {
  page: number;
  count: number;
  setPage: (page: number) => void;
}) {
  if (count <= 20) return null;
  return (
    <div className="mt-4 flex items-center justify-between gap-3 text-sm">
      <span>
        {count} results · Page {page} of {Math.ceil(count / 20)}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={page >= Math.ceil(count / 20)}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
function Evidence({
  evidence,
  roomId,
}: {
  evidence: EvidenceReference;
  roomId: string;
}) {
  const location = [
    evidence.page || evidence.pageNumber
      ? `Page ${evidence.page || evidence.pageNumber}`
      : "",
    evidence.sheet ? `Sheet ${evidence.sheet}` : "",
    evidence.cell ? `Cell ${evidence.cell}` : "",
    evidence.row ? `Row ${evidence.row}` : "",
    evidence.paragraph ? `Paragraph ${evidence.paragraph}` : "",
    evidence.location || "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className="rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">
          {evidence.documentName || evidence.documentId}
          {location && ` · ${location}`}
        </span>
        <Link
          className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
          href={`/datarooms/${roomId}/document/${evidence.documentId}`}
        >
          Open document <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>
      {(evidence.quote || evidence.excerpt) && (
        <blockquote className="mt-2 whitespace-pre-wrap border-l-2 pl-3 text-sm">
          {evidence.quote || evidence.excerpt}
        </blockquote>
      )}
      {evidence.versionId && (
        <p className="mt-2 break-all text-[10px] text-muted-foreground">
          Version {evidence.versionId}
          {evidence.chunkId && ` · Source passage ${evidence.chunkId}`}
        </p>
      )}
    </article>
  );
}
function FindingDetail({
  finding,
  roomId,
  members,
  busy,
  act,
}: {
  finding: AuditFinding;
  roomId: string;
  members: IntelligenceMember[];
  busy: boolean;
  act: (action: string, values?: Record<string, unknown>) => Promise<boolean>;
}) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <Pill>{label(finding.severity)}</Pill>
        <Pill>{label(finding.kind)}</Pill>
        <Pill>{label(finding.status)}</Pill>
        {finding.certainty && <Pill>{label(finding.certainty)}</Pill>}
        {finding.confidence != null && (
          <Pill>
            {typeof finding.confidence === "number"
              ? `${Math.round(finding.confidence * 100)}%`
              : finding.confidence}{" "}
            confidence
          </Pill>
        )}
      </div>
      <p className="whitespace-pre-wrap text-sm text-muted-foreground">
        {finding.description}
      </p>
      {finding.recommendation && (
        <p className="whitespace-pre-wrap text-sm">
          <strong>Review guidance</strong> · {finding.recommendation}
        </p>
      )}
      {finding.stale && (
        <ErrorNotice error="A source version has changed. This finding is stale and must not be treated as a current conclusion." />
      )}
      <Panel title="Source evidence">
        {finding.evidence?.length ? (
          <div className="space-y-3">
            {finding.evidence.map((evidence, index) => (
              <Evidence key={index} evidence={evidence} roomId={roomId} />
            ))}
          </div>
        ) : (
          <Empty>No source excerpt is available for this finding.</Empty>
        )}
      </Panel>
      <form
        key={`${finding.id}-${finding.status}`}
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const status = values.get("status");
          await act("updateFinding", {
            findingId: finding.id,
            ...(status && status !== finding.status ? { status } : {}),
            assigneeId: values.get("assigneeId") || null,
            resolution: values.get("resolution"),
            comment: values.get("comment") || undefined,
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            Review status
            <select
              name="status"
              defaultValue={finding.status}
              className={`${fieldClass} mt-1`}
            >
              {finding.status === "STALE" && (
                <option value="STALE">Stale</option>
              )}
              {findingStatuses.map((status) => (
                <option key={status} value={status}>
                  {label(status)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Assigned reviewer
            <MemberSelect members={members} defaultValue={finding.assigneeId} />
          </label>
        </div>
        <label className="block text-sm">
          Decision explanation
          <textarea
            name="resolution"
            className={`${fieldClass} mt-1`}
            defaultValue={finding.resolution || ""}
            maxLength={4000}
            rows={3}
            placeholder="Explain your review decision; required to resolve or dismiss."
          />
        </label>
        <label className="block text-sm">
          Internal comment
          <textarea
            name="comment"
            className={`${fieldClass} mt-1`}
            maxLength={4000}
            rows={2}
          />
        </label>
        <Button type="submit" disabled={busy}>
          <Check />
          Save review decision
        </Button>
      </form>
      {!!finding.comments?.length && (
        <Panel title="Internal comments">
          <ul className="space-y-3">
            {finding.comments.map((comment) => (
              <li key={comment.id} className="rounded-md bg-muted/40 p-3">
                <p className="whitespace-pre-wrap text-sm">{comment.body}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {formatDate(comment.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
function DocumentDetail({
  document,
  roomId,
  busy,
  act,
}: {
  document: AuditDocument;
  roomId: string;
  busy: boolean;
  act: (action: string, values?: Record<string, unknown>) => Promise<boolean>;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill>{label(document.status)}</Pill>
        <Link
          className="inline-flex items-center gap-1 text-sm font-medium hover:underline"
          href={`/datarooms/${roomId}/document/${document.documentId}`}
        >
          Open source document <ArrowUpRight className="h-4 w-4" />
        </Link>
      </div>
      {document.error && <ErrorNotice error={document.error} />}
      <p className="break-all text-xs text-muted-foreground">
        Document: {document.documentId}
        <br />
        Immutable version: {document.versionId || "unavailable"}
      </p>
      <form
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          await act("updateClassification", {
            auditDocumentId: document.id,
            category: values.get("category"),
            reason: values.get("reason"),
          });
        }}
      >
        <label className="block text-sm">
          Document classification
          <select
            name="category"
            className={`${fieldClass} mt-1`}
            defaultValue={categoryOf(document)}
          >
            {DOCUMENT_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {label(category)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          Correction explanation
          <input
            name="reason"
            className={`${fieldClass} mt-1`}
            required
            maxLength={4000}
          />
        </label>
        <Button type="submit" variant="outline" size="sm" disabled={busy}>
          Save classification correction
        </Button>
      </form>
      <Panel title="Extracted facts">
        {document.facts?.length ? (
          <div className="space-y-3">
            {document.facts.map((raw, index) => {
              const fact =
                raw && typeof raw === "object"
                  ? (raw as Record<string, unknown>)
                  : {};
              return (
                <div key={index} className="rounded-lg border p-3">
                  <div className="flex flex-wrap justify-between gap-2 text-sm">
                    <span className="font-medium">
                      {label(String(fact.key || "Fact"))}
                    </span>
                    <span>
                      {String(fact.value ?? "")}
                      {fact.currency ? ` ${String(fact.currency)}` : ""}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {[fact.entity, fact.period, fact.unit, fact.definition]
                      .filter(Boolean)
                      .map(String)
                      .join(" · ")}
                  </p>
                  {fact.evidence && typeof fact.evidence === "object" ? (
                    <div className="mt-2">
                      <Evidence
                        evidence={fact.evidence as EvidenceReference}
                        roomId={roomId}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty>
            No structured facts extracted. The document may require human
            review.
          </Empty>
        )}
      </Panel>
      {typeof document.extraction?.text === "string" && (
        <Panel title="Extracted text">
          <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words font-sans text-sm text-muted-foreground">
            {document.extraction.text.slice(0, 100_000)}
          </pre>
        </Panel>
      )}
    </div>
  );
}
function ComparisonPanel({
  comparison,
  roomId,
}: {
  comparison: AuditComparison;
  roomId: string;
}) {
  const result = comparison.result || comparison;
  const changes = Array.isArray(result.changes)
    ? (result.changes as Record<string, unknown>[])
    : [];
  const part = (value: unknown) =>
    typeof value === "string"
      ? { text: value }
      : value && typeof value === "object"
        ? (value as { text?: string; evidence?: EvidenceReference })
        : {};
  return (
    <Panel
      title="Version changes"
      description={
        comparison.summary ||
        "Review additions and removals alongside their immutable source references."
      }
    >
      {changes.length ? (
        <div className="space-y-4">
          {changes.map((change, index) => {
            const before = part(change.before),
              after = part(change.after);
            return (
              <article key={index} className="rounded-lg border p-4">
                <Pill>{label(String(change.kind || "Change"))}</Pill>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <section className="min-w-0 rounded-lg bg-destructive/5 p-3">
                    <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                      Earlier version
                    </h3>
                    {before.text ? (
                      <p className="whitespace-pre-wrap text-sm">
                        {before.text}
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        No earlier content
                      </p>
                    )}
                    {before.evidence && (
                      <div className="mt-3">
                        <Evidence evidence={before.evidence} roomId={roomId} />
                      </div>
                    )}
                  </section>
                  <section className="min-w-0 rounded-lg bg-emerald-600/5 p-3">
                    <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                      Later version
                    </h3>
                    {after.text ? (
                      <p className="whitespace-pre-wrap text-sm">
                        {after.text}
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        Content removed
                      </p>
                    )}
                    {after.evidence && (
                      <div className="mt-3">
                        <Evidence evidence={after.evidence} roomId={roomId} />
                      </div>
                    )}
                  </section>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Empty>
          No textual, financial or date changes were detected in the extracted
          evidence.
        </Empty>
      )}
      {result.truncated === true && (
        <p className="mt-3 text-xs text-muted-foreground">
          This comparison reached its change limit. Review the source documents
          for additional changes.
        </p>
      )}
    </Panel>
  );
}
