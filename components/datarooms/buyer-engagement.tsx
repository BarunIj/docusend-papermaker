import Link from "next/link";

import { useState } from "react";

import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import useSWR from "swr";

import type { BuyerEngagementSnapshot } from "@/lib/buyer-engagement/room";
import {
  BUYER_WINDOW_DAYS,
  type BuyerDropOff,
  MIN_DROP_OFF_COHORT,
} from "@/lib/buyer-engagement/scoring";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 25;

async function fetchEngagement(url: string): Promise<BuyerEngagementSnapshot> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok)
    throw new Error("The buyer engagement report could not be loaded.");
  return response.json();
}

function readingTime(seconds: number) {
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function DropOffCard({
  roomId,
  anomaly,
}: {
  roomId: string;
  anomaly: BuyerDropOff;
}) {
  return (
    <li className="space-y-3 rounded-lg border px-4 py-3.5">
      <div>
        <Link
          href={`/datarooms/${roomId}/document/${anomaly.roomDocumentId}`}
          className="break-words text-sm font-medium underline underline-offset-2"
        >
          {anomaly.documentName}
        </Link>
        <p className="text-xs text-muted-foreground">
          Version {anomaly.versionNumber}
          {anomaly.commonExitPage &&
            ` · Most common exit page ${anomaly.commonExitPage}`}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="flex justify-between gap-2 text-xs">
            <span>Prior {BUYER_WINDOW_DAYS} days</span>
            <span className="tabular-nums">
              {anomaly.priorEarlyExitPercent}%
            </span>
          </p>
          <progress
            className="h-2 w-full accent-muted-foreground"
            aria-label="Prior early exit rate"
            max={100}
            value={anomaly.priorEarlyExitPercent}
          />
          <p className="text-xs text-muted-foreground">
            {anomaly.priorBuyers} buyers
          </p>
        </div>
        <div>
          <p className="flex justify-between gap-2 text-xs">
            <span>Last {BUYER_WINDOW_DAYS} days</span>
            <span className="tabular-nums">{anomaly.earlyExitPercent}%</span>
          </p>
          <progress
            className="h-2 w-full accent-amber-600"
            aria-label="Current early exit rate"
            max={100}
            value={anomaly.earlyExitPercent}
          />
          <p className="text-xs text-muted-foreground">
            {anomaly.buyers} buyers
          </p>
        </div>
      </div>
    </li>
  );
}

export function BuyerEngagementPanel({ endpoint }: { endpoint: string }) {
  const { data, error, isLoading, isValidating, mutate } = useSWR<
    BuyerEngagementSnapshot,
    Error
  >(endpoint, fetchEngagement, {
    shouldRetryOnError: false,
    revalidateOnFocus: false,
  });
  const [visible, setVisible] = useState(PAGE_SIZE);
  const snapshot = data?.status === "ready" ? data : null;
  const report = snapshot?.report;

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Buyer engagement
          </h1>
          {data && (
            <p className="text-sm text-muted-foreground">
              {data.room.name} · Last {BUYER_WINDOW_DAYS} days
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            <RefreshCwIcon className="mr-2 h-4 w-4" aria-hidden /> Refresh
          </Button>
          {snapshot?.canExport && report && report.buyers.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline">
                  <DownloadIcon className="mr-2 h-4 w-4" aria-hidden /> Export
                  for CRM
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Approve buyer data export?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    Download buyer emails, intent scores and activity for{" "}
                    {snapshot.room.name} as a CSV. Confirm that you have
                    permission to use these details in your CRM. Import the file
                    into Twenty manually.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction asChild>
                    <a href={`${endpoint}?format=csv`} download>
                      Approve and download
                    </a>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>
      {isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading buyer engagement…
        </p>
      )}
      {(error || data?.status === "unavailable") && (
        <p role="alert" className="text-sm text-destructive">
          Buyer engagement analytics are temporarily unavailable.
        </p>
      )}
      {data?.status === "unconfigured" && (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Configure Tinybird for this deployment to collect and display verified
          reading activity.
        </p>
      )}
      {report && report.buyers.length === 0 && (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Reading activity appears here as email-verified buyers view PDFs in
          this room.
        </p>
      )}
      {report?.limited && (
        <p role="status" className="text-sm text-muted-foreground">
          This report uses a sample of recent visits. Drop-off comparisons
          require a complete sample.
        </p>
      )}

      {snapshot && report && report.buyers.length > 0 && (
        <>
          <section aria-labelledby="buyer-scores" className="space-y-3">
            <div>
              <h2 id="buyer-scores" className="font-semibold">
                Buyer intent scores
              </h2>
              <p className="text-sm text-muted-foreground">
                Scores combine active reading, page coverage, documents viewed,
                and repeat room visits.{" "}
                {report.localDensityModel &&
                  "The local R38 model calibrated reading times by word count."}
              </p>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[38rem] text-left text-sm">
                <caption className="sr-only">
                  Email-verified buyers in this data room
                </caption>
                <thead className="border-b bg-muted/60">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Buyer
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Score
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Visits
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Documents
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Active reading
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {report.buyers.slice(0, visible).map((buyer) => (
                    <tr key={buyer.email}>
                      <td className="break-all px-3 py-2.5 font-medium">
                        {buyer.email}
                      </td>
                      <td className="min-w-[6rem] px-3 py-2.5">
                        <span className="font-medium tabular-nums">
                          {buyer.score}/100
                        </span>
                        <progress
                          value={buyer.score}
                          max={100}
                          aria-label={`Intent score for ${buyer.email}`}
                          className="block h-1.5 w-16 accent-primary"
                        />
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">
                        {buyer.visits}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">
                        {buyer.documents}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                        {readingTime(buyer.activeSeconds)}
                        <span className="block text-xs text-muted-foreground">
                          {buyer.densityPages}/{buyer.pages} pages with text
                          density
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {report.buyers.length > visible && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setVisible((count) => count + PAGE_SIZE)}
              >
                Show more buyers
              </Button>
            )}
          </section>
          <section aria-labelledby="buyer-drop-offs" className="space-y-3">
            <div>
              <h2 id="buyer-drop-offs" className="font-semibold">
                Early drop-off increases
              </h2>
              <p className="text-sm text-muted-foreground">
                The comparison uses completed visits to the same PDF version and
                at least {MIN_DROP_OFF_COHORT} distinct buyers in each period.
              </p>
            </div>
            {report.dropOffs.length ? (
              <ul className="grid gap-3 lg:grid-cols-2">
                {report.dropOffs.map((anomaly) => (
                  <DropOffCard
                    key={`${anomaly.roomDocumentId}:${anomaly.versionNumber}`}
                    roomId={snapshot.room.id}
                    anomaly={anomaly}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {report.limited
                  ? "Drop-off comparisons are withheld for this sample."
                  : report.comparedDocuments
                    ? "No material increase in early exits was detected."
                    : "More completed visits are needed to compare early exits."}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
