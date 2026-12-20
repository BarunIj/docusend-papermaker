import Link from "next/link";

import { useRef, useState } from "react";

import { useTeam } from "@/context/team-context";
import { ArrowRight, Check, Copy, FileUp, Loader2 } from "lucide-react";
import { useDropzone } from "react-dropzone";
import { mutate } from "swr";

import { createDocument } from "@/lib/documents/create-document";
import { putFile } from "@/lib/files/put-file";
import { siteUrl } from "@/lib/site-url";
import { usePlan } from "@/lib/swr/use-billing";
import useLimits from "@/lib/swr/use-limits";
import { getFileSizeLimits } from "@/lib/utils/get-file-size-limits";

import { Button } from "@/components/ui/button";

export default function Intro() {
  const { currentTeamId, isLoading } = useTeam();
  if (!currentTeamId)
    return isLoading ? (
      <p role="status">Preparing your workspace…</p>
    ) : (
      <Link href="/documents" className="underline">
        Open your workspace
      </Link>
    );
  return <FirstLink key={currentTeamId} teamId={currentTeamId} />;
}

function FirstLink({ teamId }: { teamId: string }) {
  const {
    limits,
    canAddDocuments,
    canAddLinks,
    isPaused,
    loading,
    error: limitsError,
  } = useLimits();
  const { isFree, isTrial, loading: planLoading, error: planError } = usePlan();
  const { document: maxMb, maxPages } = getFileSizeLimits({
    limits,
    isFree,
    isTrial,
  });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    name: string;
    url: string;
    id: string;
  }>();
  const [copied, setCopied] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const atLimit = !canAddDocuments || !canAddLinks;
  const disabled =
    loading ||
    planLoading ||
    isPaused ||
    atLimit ||
    !!status ||
    !!limitsError ||
    !!planError;

  async function share(file: File) {
    if (disabled || busy.current) return;
    busy.current = true;
    setStatus("Checking PDF…");
    setError("");
    try {
      if (
        !file.size ||
        !/\.pdf$/i.test(file.name) ||
        file.type !== "application/pdf" ||
        !(await file.slice(0, 1024).text()).includes("%PDF-")
      )
        throw new Error("Select a valid PDF file.");
      const { PDF } = await import("@libpdf/core");
      const pdf = await PDF.load(
        new Uint8Array(await file.arrayBuffer()),
      ).catch(() => null);
      if (!pdf || pdf.isEncrypted || !pdf.getPageCount())
        throw new Error("Choose a readable, unlocked PDF.");
      if (pdf.getPageCount() > maxPages)
        throw new Error(
          "Your plan allows up to " + maxPages + " pages per PDF.",
        );
      setStatus("Uploading PDF…");
      const upload = await putFile({
        file,
        teamId,
        pdfPageCount: pdf.getPageCount(),
      });
      if (!upload.type || !upload.data)
        throw new Error("Upload failed. Please try again.");
      setStatus("Creating your link…");
      const response = await createDocument({
        teamId,
        createLink: true,
        numPages: pdf.getPageCount(),
        documentData: {
          name: file.name,
          key: upload.data,
          storageType: upload.type,
          contentType: "application/pdf",
          supportedFileType: "pdf",
          fileSize: file.size,
        },
      });
      const document = await response.json();
      if (!document.id || !document.links?.[0]?.id)
        throw new Error("Check your documents for the new link.");
      setResult({
        name: file.name,
        id: document.id,
        url: siteUrl + "/view/" + document.links[0].id,
      });
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not share this PDF. Please try again.",
      );
    } finally {
      setStatus("");
      busy.current = false;
      void mutate("/api/teams/" + teamId + "/limits");
    }
  }

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    disabled,
    multiple: false,
    accept: { "application/pdf": [".pdf"] },
    maxSize: maxMb * 1024 * 1024,
    onDropAccepted: (files) => void share(files[0]),
    onDropRejected: () =>
      setError(
        "Choose one PDF" +
          (Number.isFinite(maxMb) ? " up to " + maxMb + " MB" : "") +
          ".",
      ),
  });

  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      setError("");
    } catch {
      input.current?.select();
      setError(
        "Your link is selected. Copy it using your device’s copy command.",
      );
    }
  }

  return (
    <section className="w-full max-w-xl px-5">
      <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
        DocuSend PaperMaker
      </p>
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
        {result ? "Your trackable link is ready" : "Share your first PDF"}
      </h1>
      {result ? (
        <>
          <p className="mt-3 break-words text-muted-foreground">
            {result.name}
          </p>
          <div className="mt-6 flex gap-2">
            <input
              ref={input}
              aria-label="Trackable link"
              className="min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
              readOnly
              value={result.url}
              onFocus={(event) => event.target.select()}
            />
            <Button onClick={copy}>
              {copied ? <Check /> : <Copy />}
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            Viewers enter their email to open the link. See visits and manage
            access from your document.
          </p>
          <Button className="mt-6" variant="outline" asChild>
            <Link href={"/documents/" + result.id}>
              View analytics <ArrowRight />
            </Link>
          </Button>
        </>
      ) : (
        <>
          <p className="mt-3 text-muted-foreground">
            Choose a PDF to upload it and create a link. See who opens it and
            which pages they read.
          </p>
          <div className="my-6">
            {isPaused || atLimit ? (
              <div className="space-y-3 rounded-lg border p-5">
                <p>
                  {isPaused
                    ? "Your workspace is paused."
                    : "You’ve reached your " +
                      (!canAddDocuments ? "document" : "link") +
                      " limit."}
                </p>
                <Button asChild>
                  <Link
                    href={
                      isPaused
                        ? "/settings/billing"
                        : "/settings/billing/upgrade"
                    }
                  >
                    {isPaused ? "Manage billing" : "Compare plans"}
                  </Link>
                </Button>
              </div>
            ) : limitsError || planError ? (
              <p role="alert">
                We couldn’t load your plan. Refresh the page to try again.
              </p>
            ) : (
              <div
                {...getRootProps({
                  role: "button",
                  "aria-label": "Choose a PDF",
                  className:
                    "flex min-h-52 flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center focus-visible:ring-2 " +
                    (disabled
                      ? "cursor-wait"
                      : isDragActive
                        ? "bg-muted"
                        : "cursor-pointer hover:border-foreground/40 hover:bg-muted/50"),
                })}
              >
                <input {...getInputProps()} />
                {disabled ? (
                  <Loader2 className="mb-3 size-8 animate-spin" />
                ) : (
                  <FileUp className="mb-3 size-8" />
                )}
                <strong role="status">
                  {status ||
                    (disabled
                      ? "Loading workspace…"
                      : isDragActive
                        ? "Drop your PDF here"
                        : "Drop a PDF or click to choose")}
                </strong>
                <p className="mt-2 text-sm text-muted-foreground">
                  {[
                    Number.isFinite(maxMb) ? maxMb + " MB" : null,
                    Number.isFinite(maxPages) ? maxPages + " pages" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            )}
          </div>
          {!status && (
            <Link
              href="/welcome?type=next"
              className="font-medium underline underline-offset-4"
            >
              Other formats and data rooms
            </Link>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {!status && (
        <Link
          href="/documents"
          className="mt-6 block text-sm text-muted-foreground hover:underline"
        >
          {result ? "All documents" : "Skip to dashboard"}
        </Link>
      )}
    </section>
  );
}
