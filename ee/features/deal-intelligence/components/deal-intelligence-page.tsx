import Link from "next/link";
import { useRouter } from "next/router";

import { type FormEvent, useEffect, useMemo, useState } from "react";

import { useTeam } from "@/context/team-context";
import {
  ArrowUpRight,
  BarChart3,
  Check,
  Columns3,
  List,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  X,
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

import type {
  DealIntelligenceResponse,
  DealSummary,
  IntelligenceMember,
  IntelligenceReport,
  Investor,
} from "./contracts";
import {
  Empty,
  ErrorNotice,
  LoadingState,
  Panel,
  Pill,
  Score,
  SectionTabs,
  Stat,
  fieldClass,
  formatDate,
  intelligenceRequest,
} from "./intelligence-ui";

const defaultStages = [
  "New",
  "Contacted",
  "Engaged",
  "Follow-up Required",
  "Meeting Scheduled",
  "Due Diligence",
  "Decision Pending",
  "Closed",
];
const tabs = [
  { value: "overview", label: "Overview" },
  { value: "pipeline", label: "Investor pipeline" },
  { value: "deals", label: "Deal workspace" },
  { value: "insights", label: "Intelligence reports" },
  { value: "settings", label: "Configuration" },
];
const emptyInvestors: Investor[] = [];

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
function investorName(investor: Investor) {
  return (
    investor.displayName ||
    investor.name ||
    investor.email ||
    "Identified viewer"
  );
}
function duration(seconds?: number | null) {
  if (seconds === undefined || seconds === null) return "Unavailable";
  return seconds >= 60
    ? `${Math.round(seconds / 60)} min`
    : `${Math.round(seconds)} sec`;
}

export default function DealIntelligencePage() {
  const { currentTeam } = useTeam();
  return <DealWorkspace key={currentTeam?.id} teamId={currentTeam?.id} />;
}

function DealWorkspace({ teamId }: { teamId?: string }) {
  const router = useRouter();
  const linkedRoomId =
    typeof router.query.dataroomId === "string"
      ? router.query.dataroomId
      : undefined;
  const { role } = useSelfMembership();
  const canConfigure = role === "ADMIN" || role === "MANAGER";
  const endpoint = teamId ? `/api/teams/${teamId}/deal-intelligence` : null;
  const {
    data: response,
    error,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<DealIntelligenceResponse>(endpoint, intelligenceRequest, {
    refreshInterval: 60_000,
    keepPreviousData: false,
  });
  const data = error ? undefined : response;
  const [tab, setTab] = useState("overview");
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("all");
  const [assignment, setAssignment] = useState("all");
  const [sort, setSort] = useState("score");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<"table" | "kanban">("table");
  const [selected, setSelected] = useState<string | null>(null);
  const [newDeal, setNewDeal] = useState(false);
  const [editingDealId, setEditingDealId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [report, setReport] = useState<IntelligenceReport | null>(null);
  const [investorReport, setInvestorReport] = useState<{
    id: string;
    report: IntelligenceReport;
  } | null>(null);
  const investors = data?.investors ?? emptyInvestors;
  const stages = data?.stages?.length ? data.stages : defaultStages;
  const members = data?.members ?? [];
  const activeInvestor = investors.find((investor) => investor.id === selected);
  const activeDeals =
    data?.deals?.filter(
      (deal) => !linkedRoomId || deal.dataroomId === linkedRoomId,
    ) ?? [];

  useEffect(() => setPage(1), [search, stage, assignment, sort]);
  useEffect(() => {
    if (linkedRoomId) setTab("deals");
  }, [linkedRoomId]);

  const filtered = useMemo(
    () =>
      investors
        .filter((investor) => {
          const query = search.toLowerCase();
          return (
            (stage === "all" || investor.stage === stage) &&
            (assignment === "all" ||
              investor.assigneeId === assignment ||
              (assignment === "unassigned" && !investor.assigneeId)) &&
            `${investorName(investor)} ${investor.email ?? ""} ${(investor.tags ?? []).join(" ")}`
              .toLowerCase()
              .includes(query)
          );
        })
        .sort((a, b) =>
          sort === "name"
            ? investorName(a).localeCompare(investorName(b))
            : sort === "recent"
              ? new Date(b.lastViewedAt || 0).getTime() -
                new Date(a.lastViewedAt || 0).getTime()
              : (b.score ?? -1) - (a.score ?? -1),
        ),
    [investors, search, stage, assignment, sort],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / 20));
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);
  const visibleInvestors = filtered.slice(
    (Math.min(page, pageCount) - 1) * 20,
    Math.min(page, pageCount) * 20,
  );

  async function act(action: string, values: Record<string, unknown> = {}) {
    if (!endpoint || busy) return false;
    const actionEndpoint = endpoint;
    setBusy(action);
    setActionError(null);
    setNotice(null);
    try {
      const result = await intelligenceRequest<{
        report?: IntelligenceReport;
        csv?: string;
      }>(actionEndpoint, { action, ...values });
      if (action === "generateReport" && result.report) {
        if (result.csv)
          downloadText(result.csv, "engagement-report.csv", "text/csv");
        if (typeof values.investorId === "string") {
          setInvestorReport({ id: values.investorId, report: result.report });
        } else {
          setReport(result.report);
        }
      } else {
        await mutate();
      }
      setNotice(
        action === "generateReport"
          ? "Report generated from recorded activity. Review before sharing."
          : "Changes saved.",
      );
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not save changes.",
      );
      return false;
    } finally {
      setBusy(null);
    }
  }

  function investorCard(investor: Investor) {
    return (
      <button
        key={investor.id}
        onClick={() => setSelected(investor.id)}
        className="w-full rounded-lg border bg-background p-3 text-left transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="truncate font-medium">{investorName(investor)}</span>
          <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {investor.email}
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Score value={investor.score} />
          <span className="text-xs text-muted-foreground">
            {investor.views ?? 0} visits
          </span>
        </div>
        {investor.followUpAt && (
          <p className="mt-2 text-xs text-muted-foreground">
            Follow up {formatDate(investor.followUpAt)}
          </p>
        )}
        {!!investor.tags?.length && (
          <div className="mt-2 flex flex-wrap gap-1">
            {investor.tags.map((tag) => (
              <Pill key={tag}>{tag}</Pill>
            ))}
          </div>
        )}
      </button>
    );
  }

  const metrics = data?.metrics ?? {};
  return (
    <AppLayout>
      <main className="mx-auto w-full max-w-screen-2xl space-y-6 p-4 pb-24 text-foreground sm:p-8 sm:pb-12">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
              <BarChart3 className="h-4 w-4" /> Deal workspace
            </div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              Deal Intelligence
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Understand recorded engagement, manage follow-ups, and connect
              investor activity with data room review.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void act("refresh")}
              disabled={!endpoint || isValidating || !!busy}
              aria-label="Refresh intelligence"
            >
              <RefreshCw className={isValidating ? "animate-spin" : ""} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setNewDeal(true)} disabled={!data}>
              <Plus />
              New deal
            </Button>
          </div>
        </header>
        <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
          Engagement reflects observed activity. It does not establish
          investment intent. Only verified viewer identities are profiled;
          anonymous and unverified visits remain separate.
        </p>
        <SectionTabs
          tabs={
            canConfigure
              ? tabs
              : tabs.filter((item) => item.value !== "settings")
          }
          value={tab}
          onChange={setTab}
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
        ) : !teamId || isLoading ? (
          <LoadingState />
        ) : (
          data && (
            <>
              {tab === "overview" && (
                <>
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    <Stat
                      label="Identified investors"
                      value={metrics.totalInvestors ?? investors.length}
                      description={`${metrics.anonymousViews ?? 0} anonymous visits remain unattributed`}
                    />
                    <Stat
                      label="Active investors"
                      value={metrics.activeInvestors ?? 0}
                      description="Based on recent recorded activity"
                    />
                    <Stat
                      label="High engagement"
                      value={metrics.highEngagement ?? 0}
                      description="Explainable score, not investment intent"
                    />
                    <Stat
                      label="Follow-up candidates"
                      value={metrics.followUpCandidates ?? 0}
                      description="Review suggestions before contacting"
                    />
                  </div>
                  {data.analytics?.limitation && (
                    <p
                      role="status"
                      className="rounded-lg border p-3 text-sm text-muted-foreground"
                    >
                      {data.analytics.limitation}
                    </p>
                  )}
                  <div className="grid gap-5 lg:grid-cols-2">
                    <Panel
                      title="Engagement distribution"
                      description="Each person appears once, using their latest calculated score."
                    >
                      <div className="space-y-4">
                        {[
                          { label: "High · 70–100", min: 70, max: 100 },
                          { label: "Developing · 40–69", min: 40, max: 69.999 },
                          { label: "Early · 0–39", min: 0, max: 39.999 },
                        ].map((bucket) => {
                          const count = investors.filter(
                            (investor) =>
                              investor.score !== null &&
                              investor.score >= bucket.min &&
                              investor.score <= bucket.max,
                          ).length;
                          return (
                            <div key={bucket.label}>
                              <div className="mb-1 flex justify-between text-sm">
                                <span>{bucket.label}</span>
                                <span className="tabular-nums">{count}</span>
                              </div>
                              <div className="h-2 rounded-full bg-muted">
                                <div
                                  className="h-2 rounded-full bg-emerald-600 dark:bg-emerald-400"
                                  style={{
                                    width: `${investors.length ? (count / investors.length) * 100 : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                        <p className="text-xs text-muted-foreground">
                          {
                            investors.filter(
                              (investor) => investor.score === null,
                            ).length
                          }{" "}
                          profiles have insufficient evidence to score.
                        </p>
                      </div>
                    </Panel>
                    <Panel
                      title="Most viewed documents"
                      description="Completion and reading time appear only when analytics are available."
                    >
                      {data.documents?.some(
                        (document) => (document.views ?? 0) > 0,
                      ) ? (
                        <div className="space-y-3">
                          {data.documents
                            .filter((document) => (document.views ?? 0) > 0)
                            .slice(0, 6)
                            .map((document, index) => (
                              <div
                                key={document.id || index}
                                className="flex items-center justify-between gap-3 border-b pb-3 last:border-0 last:pb-0"
                              >
                                <Link
                                  href={`/documents/${document.id}`}
                                  className="min-w-0 truncate text-sm font-medium hover:underline"
                                >
                                  {document.name ||
                                    document.title ||
                                    "Document"}
                                </Link>
                                <div className="shrink-0 text-right">
                                  <p className="text-sm tabular-nums">
                                    {document.views ?? 0} views
                                  </p>
                                  <p className="text-xs text-muted-foreground">
                                    {document.completion == null
                                      ? "Completion unavailable"
                                      : `${Math.round(document.completion)}% completion`}
                                  </p>
                                </div>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <Empty>No document activity recorded yet.</Empty>
                      )}
                    </Panel>
                  </div>
                  <ActivityOverview data={data} />
                  <Panel
                    title="Recent engagement"
                    description="Select an investor to review the supporting history."
                    action={
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setTab("pipeline")}
                      >
                        View pipeline <ArrowUpRight />
                      </Button>
                    }
                  >
                    {investors.length ? (
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        {[...investors]
                          .sort(
                            (a, b) =>
                              new Date(b.lastViewedAt || 0).getTime() -
                              new Date(a.lastViewedAt || 0).getTime(),
                          )
                          .slice(0, 8)
                          .map(investorCard)}
                      </div>
                    ) : (
                      <Empty>
                        Profiles will appear after verified viewers visit your
                        documents. No identities are inferred from anonymous
                        visits.
                      </Empty>
                    )}
                  </Panel>
                  <EngagementHistory trends={data.trends ?? []} />
                </>
              )}
              {tab === "pipeline" && (
                <Panel
                  title="Investor pipeline"
                  description="Stages and assignments are internal. Move investors after reviewing the underlying evidence."
                >
                  <div className="mb-5 flex flex-wrap items-center gap-2">
                    <label className="relative min-w-48 flex-1">
                      <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <input
                        aria-label="Search investors, email, or tags"
                        className={`${fieldClass} pl-9`}
                        placeholder="Search name, email or tags"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </label>
                    <select
                      aria-label="Filter by stage"
                      className={`${fieldClass} w-auto`}
                      value={stage}
                      onChange={(event) => setStage(event.target.value)}
                    >
                      <option value="all">All stages</option>
                      {stages.map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter by assignment"
                      className={`${fieldClass} w-auto`}
                      value={assignment}
                      onChange={(event) => setAssignment(event.target.value)}
                    >
                      <option value="all">All assignees</option>
                      <option value="unassigned">Unassigned</option>
                      {members.map((member) => (
                        <option
                          key={member.userId || member.id}
                          value={member.userId || member.id}
                        >
                          {memberName(member)}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Sort investors"
                      className={`${fieldClass} w-auto`}
                      value={sort}
                      onChange={(event) => setSort(event.target.value)}
                    >
                      <option value="score">Highest score</option>
                      <option value="recent">Recently engaged</option>
                      <option value="name">Name</option>
                    </select>
                    <Button
                      variant={view === "table" ? "secondary" : "outline"}
                      size="icon"
                      aria-label="Table view"
                      onClick={() => setView("table")}
                    >
                      <List />
                    </Button>
                    <Button
                      variant={view === "kanban" ? "secondary" : "outline"}
                      size="icon"
                      aria-label="Kanban view"
                      onClick={() => setView("kanban")}
                    >
                      <Columns3 />
                    </Button>
                  </div>
                  {!filtered.length ? (
                    <Empty>
                      {investors.length
                        ? "No investors match these filters."
                        : "No verified investor activity yet. Share a document link to begin collecting engagement."}
                    </Empty>
                  ) : view === "kanban" ? (
                    <div className="flex gap-4 overflow-x-auto pb-4">
                      {stages.map((value) => (
                        <section
                          key={value}
                          className="w-72 shrink-0 rounded-xl bg-muted/40 p-3"
                        >
                          <h3 className="mb-3 flex justify-between text-sm font-medium">
                            {value}
                            <span className="text-muted-foreground">
                              {
                                filtered.filter(
                                  (investor) => investor.stage === value,
                                ).length
                              }
                            </span>
                          </h3>
                          <div className="space-y-3">
                            {filtered
                              .filter((investor) => investor.stage === value)
                              .map(investorCard)}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b text-xs text-muted-foreground">
                          <tr>
                            {[
                              "Investor",
                              "Engagement",
                              "Stage",
                              "Last visit",
                              "Follow-up",
                              "",
                            ].map((label, index) => (
                              <th
                                key={index}
                                className="whitespace-nowrap p-3 font-medium"
                              >
                                {label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {visibleInvestors.map((investor) => (
                            <tr
                              key={investor.id}
                              className="border-b last:border-0"
                            >
                              <td className="p-3">
                                <button
                                  onClick={() => setSelected(investor.id)}
                                  className="font-medium hover:underline"
                                >
                                  {investorName(investor)}
                                </button>
                                <p className="text-xs text-muted-foreground">
                                  {investor.email}
                                </p>
                              </td>
                              <td className="p-3">
                                <Score value={investor.score} />
                              </td>
                              <td className="p-3">
                                <select
                                  aria-label={`Stage for ${investorName(investor)}`}
                                  className={`${fieldClass} min-w-40`}
                                  value={investor.stage}
                                  disabled={!!busy}
                                  onChange={(event) =>
                                    void act("updateInvestor", {
                                      investorId: investor.id,
                                      stage: event.target.value,
                                    })
                                  }
                                >
                                  {stages.map((value) => (
                                    <option key={value}>{value}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="whitespace-nowrap p-3 text-muted-foreground">
                                {formatDate(investor.lastViewedAt)}
                              </td>
                              <td className="whitespace-nowrap p-3 text-muted-foreground">
                                {formatDate(investor.followUpAt)}
                              </td>
                              <td className="p-3">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setSelected(investor.id)}
                                >
                                  Profile <ArrowUpRight />
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {view === "table" && filtered.length > 20 && (
                    <div className="mt-4 flex items-center justify-between text-sm">
                      <span>
                        {filtered.length} investors · Page{" "}
                        {Math.min(page, pageCount)} of {pageCount}
                      </span>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={page <= 1}
                          onClick={() => setPage((current) => current - 1)}
                        >
                          Previous
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={page >= pageCount}
                          onClick={() => setPage((current) => current + 1)}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </Panel>
              )}
              {tab === "deals" && (
                <Panel
                  title="Unified deal workspace"
                  description="Connect internal investor activity with the relevant data room and its due diligence review."
                  action={
                    <Button size="sm" onClick={() => setNewDeal(true)}>
                      <Plus />
                      New deal
                    </Button>
                  }
                >
                  {linkedRoomId && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        Deals linked to{" "}
                        {data.datarooms?.find(
                          (room) => room.id === linkedRoomId,
                        )?.name || "the selected room"}
                      </span>
                      <Link
                        href="/deal-intelligence"
                        shallow
                        className="font-medium underline"
                      >
                        Show all deals
                      </Link>
                    </div>
                  )}
                  {activeDeals.length ? (
                    <div className="grid gap-4 md:grid-cols-2">
                      {activeDeals.map((deal) => (
                        <article
                          key={deal.id}
                          className="rounded-lg border p-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <h3 className="font-semibold">{deal.title}</h3>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setEditingDealId(deal.id)}
                            >
                              Edit deal
                            </Button>
                          </div>
                          <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                            {deal.description}
                          </p>
                          <div className="mt-4 flex flex-wrap items-center gap-3">
                            <Pill>{deal.stage}</Pill>
                            <span className="text-sm text-muted-foreground">
                              {deal.investorIds?.length ?? 0} investors
                            </span>
                            {deal.audit?.status && (
                              <Pill>
                                Review{" "}
                                {deal.audit.status
                                  .toLowerCase()
                                  .replace(/_/g, " ")}
                                {deal.audit.progress != null &&
                                ["PROCESSING", "QUEUED", "RETRY"].includes(
                                  deal.audit.status,
                                )
                                  ? ` · ${deal.audit.progress}%`
                                  : ""}
                              </Pill>
                            )}
                            {deal.audit?.readinessScore != null && (
                              <span className="text-sm">
                                Readiness {deal.audit.readinessScore}/100
                              </span>
                            )}
                            {deal.dataroomId && (
                              <Link
                                className="inline-flex items-center gap-1 text-sm font-medium hover:underline"
                                href={`/datarooms/${deal.dataroomId}/due-diligence`}
                              >
                                Review due diligence{" "}
                                <ArrowUpRight className="h-4 w-4" />
                              </Link>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <Empty>
                      Create a deal to connect an investor group with a data
                      room. Existing documents and analytics remain in their
                      current locations.
                    </Empty>
                  )}
                </Panel>
              )}
              {tab === "insights" && (
                <>
                  <Panel
                    title="Evidence-based intelligence"
                    description="Summaries use recorded analytics and do not infer an investor’s intentions."
                    action={
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!!busy}
                          onClick={() =>
                            void act("generateReport", { period: "daily" })
                          }
                        >
                          Daily summary
                        </Button>
                        <Button
                          size="sm"
                          disabled={!!busy}
                          onClick={() =>
                            void act("generateReport", { period: "weekly" })
                          }
                        >
                          Weekly summary
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!!busy}
                          onClick={() =>
                            void act("generateReport", {
                              period: "weekly",
                              format: "csv",
                            })
                          }
                        >
                          Export weekly CSV
                        </Button>
                      </div>
                    }
                  >
                    {data.insights?.length ? (
                      <div className="grid gap-4 md:grid-cols-2">
                        {data.insights.map((insight, index) => (
                          <article
                            key={insight.id || index}
                            className="rounded-lg border p-4"
                          >
                            <h3 className="font-medium">
                              {insight.title || "Engagement insight"}
                            </h3>
                            <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">
                              {insight.body ||
                                insight.summary ||
                                insight.description}
                            </p>
                            {!!insight.evidence?.length && (
                              <ul className="mt-3 list-inside list-disc space-y-1 text-xs text-muted-foreground">
                                {insight.evidence.map(
                                  (evidence, evidenceIndex) => (
                                    <li key={evidenceIndex}>{evidence}</li>
                                  ),
                                )}
                              </ul>
                            )}
                            {insight.suggestedAction && (
                              <p className="mt-3 text-sm">
                                Suggested action: {insight.suggestedAction}
                              </p>
                            )}
                          </article>
                        ))}
                      </div>
                    ) : (
                      <Empty>
                        No supported insights are available yet. Insights appear
                        as verified engagement accumulates.
                      </Empty>
                    )}
                  </Panel>
                  {report !== null && (
                    <ReportPanel
                      report={report}
                      close={() => setReport(null)}
                    />
                  )}
                  <Panel
                    title="Internal notifications"
                    description="Notifications and follow-up tasks stay within your team."
                  >
                    {data.notifications?.length ? (
                      <div className="space-y-3">
                        {data.notifications.map((notification) => (
                          <article
                            key={notification.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                          >
                            <div>
                              <p className="text-sm font-medium">
                                {notification.title || "Engagement update"}
                              </p>
                              <p className="text-sm text-muted-foreground">
                                {notification.body}
                              </p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {formatDate(notification.createdAt)}
                              </p>
                            </div>
                            {!notification.readAt && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={!!busy}
                                onClick={() =>
                                  void act("markNotificationRead", {
                                    notificationId: notification.id,
                                  })
                                }
                              >
                                <Check />
                                Mark read
                              </Button>
                            )}
                            {notification.payload?.report && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  setReport(notification.payload!.report!)
                                }
                              >
                                View report
                              </Button>
                            )}
                            {notification.payload?.emailDraft && (
                              <details className="w-full rounded-md bg-muted/40 p-3 text-sm">
                                <summary className="cursor-pointer font-medium">
                                  Review follow-up draft
                                </summary>
                                <EmailDraft
                                  draft={notification.payload.emailDraft}
                                />
                              </details>
                            )}
                          </article>
                        ))}
                      </div>
                    ) : (
                      <Empty>No notifications yet.</Empty>
                    )}
                  </Panel>
                </>
              )}
              {tab === "settings" && canConfigure && (
                <SettingsPanel
                  data={data}
                  busy={!!busy}
                  save={(values) => act("updateSettings", values)}
                />
              )}
            </>
          )
        )}
      </main>
      <Dialog
        open={!!activeInvestor}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl md:w-[90%]">
          <DialogHeader>
            <DialogTitle>
              {activeInvestor
                ? investorName(activeInvestor)
                : "Investor profile"}
            </DialogTitle>
          </DialogHeader>
          {activeInvestor && (
            <InvestorProfile
              key={`${teamId}-${activeInvestor.id}`}
              investor={activeInvestor}
              stages={stages}
              members={members}
              busy={!!busy}
              act={act}
            />
          )}
          {actionError && <ErrorNotice error={actionError} />}
          {investorReport && investorReport.id === activeInvestor?.id && (
            <ReportPanel
              report={investorReport.report}
              close={() => setInvestorReport(null)}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={newDeal} onOpenChange={setNewDeal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create a deal</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              if (
                await act("createDeal", {
                  title: values.get("title"),
                  description: values.get("description"),
                  dataroomId: values.get("dataroomId") || undefined,
                  investorIds: values.getAll("investorIds"),
                })
              ) {
                setNewDeal(false);
                setTab("deals");
              }
            }}
          >
            <label className="block text-sm">
              Deal name
              <input
                name="title"
                className={`${fieldClass} mt-1`}
                required
                maxLength={150}
                autoFocus
              />
            </label>
            <label className="block text-sm">
              Description
              <textarea
                name="description"
                className={`${fieldClass} mt-1`}
                maxLength={4000}
                rows={3}
              />
            </label>
            <label className="block text-sm">
              Data room
              <select
                name="dataroomId"
                defaultValue={linkedRoomId}
                className={`${fieldClass} mt-1`}
              >
                <option value="">No room linked</option>
                {data?.datarooms?.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </select>
            </label>
            {!!investors.length && (
              <label className="block text-sm">
                Investors
                <select
                  name="investorIds"
                  multiple
                  className={`${fieldClass} mt-1 h-28`}
                >
                  {investors.map((investor) => (
                    <option key={investor.id} value={investor.id}>
                      {investorName(investor)}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Select one or more investors. You can create a deal without
                  investors.
                </span>
              </label>
            )}
            <Button type="submit" loading={busy === "createDeal"}>
              Create deal
            </Button>
            {actionError && <ErrorNotice error={actionError} />}
          </form>
        </DialogContent>
      </Dialog>
      <EditDealDialog
        key={editingDealId}
        deal={data?.deals?.find((deal) => deal.id === editingDealId)}
        investors={investors}
        stages={stages}
        busy={!!busy}
        error={actionError}
        onClose={() => setEditingDealId(null)}
        onSave={(values) => act("updateDeal", values)}
      />
    </AppLayout>
  );
}

function InvestorProfile({
  investor,
  stages,
  members,
  busy,
  act,
}: {
  investor: Investor;
  stages: string[];
  members: IntelligenceMember[];
  busy: boolean;
  act: (action: string, values?: Record<string, unknown>) => Promise<boolean>;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>{investor.email}</span>
        {investor.verified && <Pill>Verified identity</Pill>}
        <Pill>{investor.confidence || "Insufficient evidence"} confidence</Pill>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="Engagement"
          value={
            investor.score == null ? "—" : `${Math.round(investor.score)}/100`
          }
        />
        <Stat label="Recorded visits" value={investor.views ?? 0} />
        <Stat label="Active reading" value={duration(investor.totalDuration)} />
        <Stat
          label="Completion"
          value={
            investor.completion == null
              ? "—"
              : `${Math.round(investor.completion)}%`
          }
        />
      </div>
      {!!investor.factors?.length && (
        <Panel title="Score explanation">
          <ul className="space-y-3">
            {investor.factors.map((factor, index) => (
              <li key={factor.key || factor.name || index} className="text-sm">
                <div className="flex justify-between gap-3">
                  <span className="font-medium">
                    {factor.label || factor.name || factor.key}
                  </span>
                  <span className="tabular-nums">
                    {factor.value == null
                      ? "Unavailable"
                      : `${Math.round((factor.contribution ?? factor.points ?? 0) * 10) / 10} pts`}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {factor.explanation || factor.description}
                </p>
              </li>
            ))}
          </ul>
          {!!investor.explanations?.length && (
            <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
              {investor.explanations.map((explanation) => (
                <li key={explanation}>{explanation}</li>
              ))}
            </ul>
          )}
        </Panel>
      )}
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          await act("updateInvestor", {
            investorId: investor.id,
            stage: values.get("stage"),
            assigneeId: values.get("assigneeId") || null,
            followUpAt: values.get("followUpAt")
              ? new Date(String(values.get("followUpAt"))).toISOString()
              : null,
            tags: String(values.get("tags") || "")
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean),
          });
        }}
      >
        <label className="text-sm">
          Stage
          <select
            name="stage"
            className={`${fieldClass} mt-1`}
            defaultValue={investor.stage}
          >
            {stages.map((stage) => (
              <option key={stage}>{stage}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Assigned team member
          <select
            name="assigneeId"
            className={`${fieldClass} mt-1`}
            defaultValue={investor.assigneeId || ""}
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
        </label>
        <label className="text-sm">
          Follow-up reminder
          <input
            name="followUpAt"
            type="datetime-local"
            className={`${fieldClass} mt-1`}
            defaultValue={
              investor.followUpAt
                ? new Date(
                    new Date(investor.followUpAt).getTime() -
                      new Date(investor.followUpAt).getTimezoneOffset() *
                        60_000,
                  )
                    .toISOString()
                    .slice(0, 16)
                : ""
            }
          />
        </label>
        <label className="text-sm">
          Tags, separated by commas
          <input
            name="tags"
            className={`${fieldClass} mt-1`}
            defaultValue={investor.tags?.join(", ")}
            maxLength={500}
          />
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" size="sm" disabled={busy}>
            Save profile
          </Button>
        </div>
      </form>
      <Panel title="Documents viewed">
        {investor.documents?.length ? (
          <ul className="space-y-3">
            {investor.documents.map((document, index) => (
              <li
                key={document.id || document.documentId || index}
                className="flex flex-wrap justify-between gap-2 text-sm"
              >
                <Link
                  href={`/documents/${document.id || document.documentId}`}
                  className="font-medium hover:underline"
                >
                  {document.name || document.title || "Document"}
                </Link>
                <span className="text-muted-foreground">
                  {document.views ?? 0} visits ·{" "}
                  {document.completion == null
                    ? "Completion unavailable"
                    : `${Math.round(document.completion)}% complete`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No document visits available.</Empty>
        )}
      </Panel>
      <Panel title="Activity timeline">
        {investor.timeline?.length ? (
          <ol className="space-y-4 border-l pl-4">
            {investor.timeline.slice(0, 50).map((event, index) => (
              <li key={event.id || index}>
                <p className="text-sm">
                  {event.title || event.documentName || event.type}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {formatDate(event.at || event.createdAt || event.viewedAt)}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>No activity recorded.</Empty>
        )}
      </Panel>
      {!!investor.scoreHistory?.length && (
        <Panel title="Score history">
          <div className="flex flex-wrap gap-4">
            {investor.scoreHistory.slice(-14).map((point, index) => (
              <div key={index} className="rounded-lg border p-3">
                <p className="font-medium tabular-nums">
                  {point.score == null
                    ? "Insufficient data"
                    : `${point.score}/100`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(point.createdAt || point.calculatedAt)}
                </p>
              </div>
            ))}
          </div>
        </Panel>
      )}
      <Panel
        title="Internal notes"
        description="Notes are visible only to authorized team members."
      >
        <ul className="mb-4 space-y-3">
          {investor.notes?.map((entry) => (
            <li key={entry.id} className="rounded-md bg-muted/40 p-3">
              <p className="whitespace-pre-wrap text-sm">{entry.body}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDate(entry.createdAt)}
              </p>
            </li>
          ))}
        </ul>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act("addNote", { investorId: investor.id, body: note }))
              setNote("");
          }}
        >
          <label className="sr-only" htmlFor="investor-note">
            Add an internal note
          </label>
          <textarea
            id="investor-note"
            className={fieldClass}
            rows={3}
            value={note}
            maxLength={8000}
            required
            onChange={(event) => setNote(event.target.value)}
            placeholder="Add an internal note…"
          />
          <Button
            className="mt-2"
            type="submit"
            size="sm"
            disabled={busy || !note.trim()}
          >
            Add note
          </Button>
        </form>
      </Panel>
      <Panel title="Follow-up tasks">
        <div className="mb-3 space-y-2">
          {investor.followUps?.map((task) => (
            <label
              key={task.id}
              className="flex items-start gap-3 rounded-md border p-3 text-sm"
            >
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={!!task.completed || !!task.completedAt}
                disabled={busy}
                onChange={(event) =>
                  void act("updateFollowUp", {
                    taskId: task.id,
                    completed: event.target.checked,
                  })
                }
              />
              <span>
                <span
                  className={
                    task.completed || task.completedAt ? "line-through" : ""
                  }
                >
                  {task.title}
                </span>
                <span className="block text-xs text-muted-foreground">
                  Due {formatDate(task.dueAt)}
                </span>
              </span>
            </label>
          ))}
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            if (
              await act("createFollowUp", {
                investorId: investor.id,
                title: values.get("title"),
                dueAt: values.get("dueAt")
                  ? new Date(String(values.get("dueAt"))).toISOString()
                  : undefined,
              })
            )
              form.reset();
          }}
        >
          <input
            name="title"
            className={`${fieldClass} min-w-40 flex-1`}
            required
            maxLength={250}
            placeholder="Follow-up task"
            aria-label="Follow-up task title"
          />
          <input
            name="dueAt"
            type="datetime-local"
            className={`${fieldClass} w-auto`}
            aria-label="Task deadline"
          />
          <Button type="submit" size="sm" disabled={busy}>
            Create task
          </Button>
        </form>
      </Panel>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          void act("generateReport", {
            investorId: investor.id,
            period: "weekly",
          })
        }
      >
        Generate engagement summary and email draft
      </Button>
      <p className="text-xs text-muted-foreground">
        Drafts require your review. This action does not send an email.
      </p>
    </div>
  );
}

function ActivityOverview({ data }: { data: DealIntelligenceResponse }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel title="Most viewed pages">
        {data.mostViewedPages?.length ? (
          <ul className="space-y-3">
            {data.mostViewedPages.slice(0, 6).map((page) => (
              <li
                key={`${page.documentId}:${page.pageNumber}`}
                className="flex justify-between gap-3 border-b pb-2 last:border-0"
              >
                <Link
                  href={`/documents/${page.documentId}`}
                  className="min-w-0 truncate text-sm font-medium hover:underline"
                >
                  {page.documentName} · Page {page.pageNumber}
                </Link>
                <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                  {page.sessions} sessions
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            {data.analytics?.available === false
              ? "Page analytics unavailable."
              : "No page activity in the current period."}
          </Empty>
        )}
      </Panel>
      <Panel title="Data room activity">
        {data.dataroomActivity?.length ? (
          <ul className="space-y-3">
            {data.dataroomActivity.slice(0, 6).map((room) => (
              <li
                key={room.dataroomId}
                className="flex justify-between gap-3 border-b pb-2 last:border-0"
              >
                <Link
                  href={`/datarooms/${room.dataroomId}`}
                  className="min-w-0 truncate text-sm font-medium hover:underline"
                >
                  {room.name}
                </Link>
                <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                  {room.sessions} sessions · {room.documents} documents
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No data room activity in the current period.</Empty>
        )}
      </Panel>
    </div>
  );
}

function EngagementHistory({
  trends,
}: {
  trends: NonNullable<DealIntelligenceResponse["trends"]>;
}) {
  const [series, setSeries] = useState<"score" | "views">("views");
  const points = trends.slice(-30);
  const max =
    series === "score"
      ? 100
      : Math.max(1, ...points.map((point) => point.views ?? 0));
  return (
    <Panel
      title="Historical engagement"
      action={
        <select
          aria-label="Historical engagement measure"
          className={`${fieldClass} w-auto`}
          value={series}
          onChange={(event) =>
            setSeries(event.target.value === "score" ? "score" : "views")
          }
        >
          <option value="views">Views</option>
          <option value="score">Average score</option>
        </select>
      }
    >
      {points.some(
        (point) =>
          point[series] != null &&
          (series === "score" || (point.views ?? 0) > 0),
      ) ? (
        <ul
          className="flex items-end gap-2 overflow-x-auto"
          aria-label={
            series === "score" ? "Daily average score" : "Daily views"
          }
        >
          {points.map((point, index) => {
            const value = point[series];
            const day = point.date ?? point.period ?? "";
            return (
              <li
                key={`${day}-${index}`}
                className="flex min-w-10 flex-1 flex-col items-center gap-2"
              >
                <span className="text-xs tabular-nums">
                  {value == null ? "—" : Math.round(value)}
                </span>
                <div className="flex h-24 w-full items-end justify-center">
                  <div
                    className="w-full max-w-8 rounded-t bg-emerald-600/75 dark:bg-emerald-400/75"
                    style={{
                      height: `${value == null ? 0 : Math.min(100, (value / max) * 100)}%`,
                    }}
                    title={`${day}: ${value == null ? "Unavailable" : Math.round(value)}`}
                  />
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {day.slice(5, 10)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty>
          {series === "score"
            ? "Refresh engagement to save the first score snapshot."
            : "No recorded views in this period."}
        </Empty>
      )}
    </Panel>
  );
}

function EditDealDialog({
  deal,
  investors,
  stages,
  busy,
  error,
  onClose,
  onSave,
}: {
  deal?: DealSummary;
  investors: Investor[];
  stages: string[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (values: Record<string, unknown>) => Promise<boolean>;
}) {
  return (
    <Dialog
      open={!!deal}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit deal</DialogTitle>
        </DialogHeader>
        {deal && (
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              if (
                await onSave({
                  dealId: deal.id,
                  title: values.get("title"),
                  stage: values.get("stage"),
                  description: values.get("description") || null,
                  ...(investors.length
                    ? {
                        investorIds: [
                          ...new Set([
                            ...values.getAll("investorIds").map(String),
                            ...(deal.investorIds ?? []).filter(
                              (id) =>
                                !investors.some(
                                  (investor) => investor.id === id,
                                ),
                            ),
                          ]),
                        ],
                      }
                    : {}),
                })
              )
                onClose();
            }}
          >
            <label className="block text-sm">
              Deal name
              <input
                name="title"
                required
                maxLength={150}
                defaultValue={deal.title}
                className={`${fieldClass} mt-1`}
              />
            </label>
            <label className="block text-sm">
              Stage
              <select
                name="stage"
                defaultValue={deal.stage}
                className={`${fieldClass} mt-1`}
              >
                {stages.map((stage) => (
                  <option key={stage}>{stage}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              Description
              <textarea
                name="description"
                maxLength={5000}
                defaultValue={deal.description ?? ""}
                className={`${fieldClass} mt-1`}
              />
            </label>
            {!!investors.length && (
              <label className="block text-sm">
                Investors
                <select
                  name="investorIds"
                  multiple
                  defaultValue={deal.investorIds ?? []}
                  className={`${fieldClass} mt-1 h-28`}
                >
                  {investors.map((investor) => (
                    <option key={investor.id} value={investor.id}>
                      {investorName(investor)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {error && <ErrorNotice error={error} />}
            <Button type="submit" loading={busy}>
              Save deal
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const automationTriggers = [
  ["first_visit", "First visit"],
  ["repeat_visit", "Return visit"],
  ["score_threshold", "Engagement threshold crossed"],
  ["extended_reading", "Extended reading"],
  ["completed_review", "Document review completed"],
  ["renewed_activity", "Activity resumed after inactivity"],
  ["follow_up_due", "Follow-up due"],
] as const;

const automationActions = [
  ["notification", "Create in-app notification"],
  ["follow_up", "Create follow-up task"],
  ["email_draft", "Prepare email draft for review"],
  ["email_notification", "Email the assigned workspace member"],
  ["authorized_webhook", "Call a configured workspace webhook"],
] as const;

function SettingsPanel({
  data,
  busy,
  save,
}: {
  data: DealIntelligenceResponse;
  busy: boolean;
  save: (values: Record<string, unknown>) => Promise<boolean>;
}) {
  const weights = data.settings?.weights ?? {};
  const automation = data.settings?.automation;
  return (
    <Panel
      title="Workspace preferences"
      description="Administrators and managers can configure scoring and pipeline stages. Changes never move investors automatically."
    >
      <form
        className="max-w-2xl space-y-5"
        onSubmit={async (event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const nextWeights = Object.fromEntries(
            Object.keys(weights).map((key) => [
              key,
              Number(form.get(`weight-${key}`)),
            ]),
          );
          await save({
            weights: nextWeights,
            stages: String(form.get("stages") || "")
              .split("\n")
              .map((stage) => stage.trim())
              .filter(Boolean),
            settings: {
              reportFrequency: form.get("reportFrequency"),
              followUpThreshold: Number(form.get("followUpThreshold")),
              halfLifeDays: Number(form.get("halfLifeDays")),
              externalAIEnabled: form.has("externalAIEnabled"),
              automation: {
                enabled: form.has("automationEnabled"),
                triggers: form.getAll("automationTrigger"),
                actions: form.getAll("automationAction"),
                scoreThreshold: Number(form.get("scoreThreshold")),
                readingSeconds: Number(form.get("readingSeconds")),
                inactivityDays: Number(form.get("inactivityDays")),
                maxNotificationsPerDay: Number(
                  form.get("maxNotificationsPerDay"),
                ),
                externalActionsApproved: form.has("externalActionsApproved"),
                webhookId: form.get("webhookId") || undefined,
              },
            },
          });
        }}
      >
        <label className="block text-sm">
          Pipeline stages, one per line
          <textarea
            key={data.stages.join("|")}
            name="stages"
            rows={8}
            defaultValue={data.stages.join("\n")}
            className={`${fieldClass} mt-1`}
            required
            maxLength={2000}
          />
        </label>
        {Object.keys(weights).length > 0 && (
          <fieldset>
            <legend className="mb-3 text-sm font-medium">
              Scoring weights
            </legend>
            <div className="grid grid-cols-2 gap-3">
              {Object.entries(weights).map(([key, value]) => (
                <label key={key} className="text-sm">
                  {key.replace(/([A-Z])/g, " $1")}
                  <input
                    name={`weight-${key}`}
                    type="number"
                    min={0}
                    max={100}
                    step={0.1}
                    className={`${fieldClass} mt-1`}
                    defaultValue={value}
                    required
                  />
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <label className="block text-sm">
          Summary frequency
          <select
            name="reportFrequency"
            className={`${fieldClass} mt-1`}
            defaultValue={
              typeof data.settings?.reportFrequency === "string"
                ? data.settings.reportFrequency
                : "manual"
            }
          >
            <option value="manual">Manual</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </select>
        </label>
        <label className="block text-sm">
          Follow-up suggestion threshold
          <input
            name="followUpThreshold"
            type="number"
            min={0}
            max={100}
            step={1}
            className={`${fieldClass} mt-1`}
            defaultValue={
              typeof data.settings?.followUpThreshold === "number"
                ? data.settings.followUpThreshold
                : 70
            }
          />
        </label>
        <label className="block text-sm">
          Score decay half-life in days
          <input
            name="halfLifeDays"
            type="number"
            min={1}
            max={365}
            required
            defaultValue={data.settings?.halfLifeDays ?? 14}
            className={`${fieldClass} mt-1`}
          />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            name="externalAIEnabled"
            type="checkbox"
            className="mt-1"
            defaultChecked={data.settings?.externalAIEnabled === true}
          />
          <span>
            Allow the configured AI provider to rank insights in manually
            generated reports. The provider receives anonymous aggregate
            signals.
          </span>
        </label>
        <fieldset className="space-y-4 rounded-lg border p-4">
          <legend className="px-1 text-sm font-medium">
            Engagement automation
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              name="automationEnabled"
              type="checkbox"
              defaultChecked={automation?.enabled}
            />{" "}
            Enable engagement automation
          </label>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">Triggers</legend>
            {automationTriggers.map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="automationTrigger"
                  value={value}
                  defaultChecked={automation?.triggers.includes(value)}
                />{" "}
                {label}
              </label>
            ))}
          </fieldset>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">Actions</legend>
            {automationActions.map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="automationAction"
                  value={value}
                  defaultChecked={
                    automation?.actions.includes(value) ??
                    value === "notification"
                  }
                />{" "}
                {label}
              </label>
            ))}
          </fieldset>
          <label className="block text-sm">
            Workspace webhook
            <select
              name="webhookId"
              className={`${fieldClass} mt-1`}
              defaultValue={automation?.webhookId ?? ""}
            >
              <option value="">Select an existing endpoint</option>
              {data.webhooks?.map((webhook) => (
                <option key={webhook.id} value={webhook.id}>
                  {webhook.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="externalActionsApproved"
              className="mt-1"
              defaultChecked={automation?.externalActionsApproved}
            />
            <span>
              Authorize selected email notifications and webhook events. Email
              goes to the assigned workspace member. Webhook events contain an
              event identifier, trigger and time.
            </span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["scoreThreshold", "Engagement score threshold", 1, 100, 70],
                [
                  "readingSeconds",
                  "Extended reading (seconds)",
                  30,
                  86400,
                  300,
                ],
                ["inactivityDays", "Inactivity (days)", 1, 365, 14],
                [
                  "maxNotificationsPerDay",
                  "Daily notification limit",
                  1,
                  100,
                  20,
                ],
              ] as const
            ).map(([name, label, min, max, fallback]) => (
              <label key={name} className="text-sm">
                {label}
                <input
                  name={name}
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  required
                  defaultValue={automation?.[name] ?? fallback}
                  className={`${fieldClass} mt-1`}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <Button type="submit" disabled={busy}>
          <Settings2 />
          Save preferences
        </Button>
      </form>
    </Panel>
  );
}

function downloadText(text: string, filename: string, type = "text/plain") {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function EmailDraft({ draft }: { draft: { subject: string; body: string } }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="font-medium">{draft.subject}</p>
      <p className="whitespace-pre-wrap text-sm">{draft.body}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          downloadText(
            `${draft.subject}\n\n${draft.body}`,
            "follow-up-draft.txt",
          )
        }
      >
        Download draft
      </Button>
    </div>
  );
}

function ReportPanel({
  report,
  close,
}: {
  report: IntelligenceReport;
  close: () => void;
}) {
  return (
    <Panel
      title={report.title}
      description={report.summary}
      action={
        <Button
          variant="ghost"
          size="icon"
          aria-label="Close report"
          onClick={close}
        >
          <X />
        </Button>
      }
    >
      <p className="mb-3 text-xs text-muted-foreground">
        Generated {formatDate(report.generatedAt)}
        {report.insightRanking === "ai-ranked"
          ? " · Insights ranked by AI"
          : ""}
      </p>
      {!!report.investors?.length && (
        <ul className="mb-4 divide-y rounded-md border">
          {report.investors.map((investor) => (
            <li
              key={investor.id}
              className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
            >
              <span>{investor.name || "Verified viewer"}</span>
              <span className="text-muted-foreground">
                {investor.sessions} visits · {investor.repeatVisits} returns
              </span>
              <Score value={investor.score} />
            </li>
          ))}
        </ul>
      )}
      {!!report.insights?.length && (
        <ul className="max-h-80 space-y-3 overflow-y-auto">
          {report.insights.map((insight, index) => (
            <li
              key={`${insight.id}-${index}`}
              className="rounded-md border p-3 text-sm"
            >
              <p className="font-medium">{insight.title}</p>
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
                {insight.text || insight.body || insight.summary}
              </p>
              {insight.suggestedAction && (
                <p className="mt-2">{insight.suggestedAction}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {report.emailDraft && (
        <section className="mt-4 rounded-md border p-3">
          <h3 className="text-sm font-medium">Follow-up draft for review</h3>
          <EmailDraft draft={report.emailDraft} />
        </section>
      )}
      {!!report.limitations?.length && (
        <ul className="mt-4 list-inside list-disc space-y-1 text-xs text-muted-foreground">
          {report.limitations.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )}
      <Button
        className="mt-3"
        variant="outline"
        size="sm"
        onClick={() =>
          downloadText(
            JSON.stringify(report, null, 2),
            "engagement-report.json",
            "application/json",
          )
        }
      >
        Download report JSON
      </Button>
    </Panel>
  );
}
