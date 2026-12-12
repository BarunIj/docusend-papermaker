import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";

import { useState } from "react";

import {
  FileText,
  Files,
  Flame,
  LockKeyhole,
  Presentation,
  UploadCloud,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useDropzone } from "react-dropzone";

import { renderPages, validateFile } from "@/lib/roast/render";
import {
  DocumentKind,
  MAX_PAGES,
  MAX_PDF_MB,
  Review,
  reviewFor,
} from "@/lib/roast/review";
import { siteUrl } from "@/lib/site-url";
import { cn } from "@/lib/utils";

import { ReviewResults } from "@/components/roast/review-results";
import { Button } from "@/components/ui/button";

const title = "Roast my pitch deck or proposal | DocuSend PaperMaker";
const description =
  "Get a free, page-by-page AI review of your pitch deck or proposal. Find unclear claims, missing metrics and weak calls to action.";

function RoastForm() {
  const [kind, setKind] = useState<DocumentKind>("pitch deck");
  const [file, setFile] = useState<File>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    review: Review;
    previews: string[];
  }>();
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: { "application/pdf": [".pdf"] },
    multiple: false,
    disabled: !!progress,
    onDrop: ([pdf]) => {
      setError("");
      setFile(undefined);
      try {
        if (!pdf) throw new Error("Choose one PDF file.");
        validateFile(pdf);
        setFile(
          pdf.type
            ? pdf
            : new File([pdf], pdf.name, { type: "application/pdf" }),
        );
      } catch (err) {
        setError((err as Error).message);
      }
    },
  });

  async function reviewFile() {
    if (!file || progress) return;
    setError("");
    setProgress("Opening PDF…");
    try {
      const previews = await renderPages(file, setProgress);
      setProgress("Reviewing your " + kind + "…");
      const response = await fetch("/api/roast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, pages: previews }),
        signal: AbortSignal.timeout(120_000),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          body?.error ||
            "Couldn’t review the PDF. Try again with a smaller file.",
        );
        return;
      }
      const parsed = reviewFor(previews.length).safeParse(body);
      if (!parsed.success) {
        setError("The review was incomplete. Please try again.");
        return;
      }
      setResult({ review: parsed.data, previews });
      window.scrollTo(0, 0);
    } catch (err) {
      setError(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Couldn’t complete your review. Check your connection and try again.",
      );
    } finally {
      setProgress("");
    }
  }

  if (file && result) {
    return (
      <ReviewResults
        file={file}
        {...result}
        reset={() => {
          setResult(undefined);
          setFile(undefined);
        }}
      />
    );
  }

  return (
    <div className="grid items-center gap-7 py-8 sm:gap-10 sm:py-20 lg:min-h-[75vh] lg:grid-cols-[1.1fr_1fr] lg:gap-20">
      <div>
        <p className="mb-5 flex items-center gap-2 text-sm font-medium text-orange-800">
          <Flame className="size-5 fill-orange-200" /> Free AI review · No
          sign-in needed
        </p>
        <h1 className="text-balance text-5xl font-semibold leading-[1.04] tracking-[-0.055em] sm:text-7xl">
          Roast my <br className="hidden lg:block" />
          <span className="text-orange-700">{kind}.</span>
        </h1>
        <p className="mt-6 max-w-md text-lg leading-relaxed text-zinc-600">
          Get a second opinion before you hit send. See where each page loses
          clarity, needs evidence or leaves the next step unclear.
        </p>
        <div className="mt-9 hidden max-w-sm border-l-2 border-orange-300 pl-5 text-sm leading-relaxed lg:block">
          <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-zinc-500">
            Example feedback
          </p>
          {kind === "pitch deck" ? (
            <p>
              “Revenue doubled” needs a starting point. Show monthly revenue at
              the start and end of the quarter so investors can judge the scale.
            </p>
          ) : (
            <p>
              “Let’s get started” leaves the buyer guessing. Name the person who
              needs to approve the scope and give them a deadline.
            </p>
          )}
        </div>
      </div>
      <section
        aria-label="Upload PDF"
        className="min-w-0 space-y-5 rounded-3xl border border-zinc-200 bg-white p-5 shadow-[0_12px_44px_rgba(45,32,16,0.06)] sm:p-8"
      >
        <fieldset
          disabled={!!progress}
          className="grid min-w-0 grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1"
        >
          <legend className="sr-only">Document type</legend>
          {(["pitch deck", "proposal"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === kind}
              onClick={() => setKind(value)}
              className={cn(
                "flex items-center justify-center gap-2 rounded-lg py-3 text-sm font-medium text-zinc-600 hover:text-zinc-950",
                kind === value && "bg-white text-zinc-950 shadow-sm",
              )}
            >
              {value === "pitch deck" ? (
                <>
                  <Presentation size={17} /> Pitch deck
                </>
              ) : (
                <>
                  <FileText size={17} /> Proposal
                </>
              )}
            </button>
          ))}
        </fieldset>
        <div
          {...getRootProps({ role: "button", "aria-label": "Choose a PDF" })}
          className={cn(
            "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-zinc-200 px-4 py-4 text-center transition-colors hover:border-orange-400 focus-visible:outline-orange-600 sm:min-h-52 sm:py-8",
            isDragActive && "border-orange-500 bg-orange-50",
          )}
        >
          <input {...getInputProps()} />
          <div className="mb-2 rounded-2xl bg-orange-50 p-3 text-orange-700">
            {file ? <FileText /> : <UploadCloud />}
          </div>
          <p className="w-full break-words font-medium">
            {file?.name || "Drop your PDF here"}
          </p>
          <p className="text-sm text-zinc-600">
            <span className="underline underline-offset-2">
              {file ? "Choose another file" : "Browse files"}
            </span>{" "}
            · Up to {MAX_PDF_MB} MB, {MAX_PAGES} pages
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <Button
          type="button"
          disabled={!file}
          loading={!!progress}
          onClick={reviewFile}
          className="h-12 w-full rounded-xl bg-zinc-950 text-base text-white hover:bg-zinc-800"
        >
          {!progress && <Flame />}{" "}
          <span aria-live="polite">{progress || "Roast my " + kind}</span>
        </Button>
        <p className="flex gap-2 text-xs leading-5 text-zinc-600">
          <LockKeyhole className="mt-0.5 size-4 shrink-0" />
          Reviewing sends page images to OpenAI. The PDF stays in this tab
          unless you create a trackable link.
        </p>
      </section>
    </div>
  );
}

export default function Roast() {
  const { query } = useRouter();
  const { status } = useSession();
  return (
    <div className="min-h-screen bg-[#faf9f6] text-zinc-950">
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} key="description" />
        <meta property="og:title" content={title} key="og-title" />
        <meta
          property="og:description"
          content={description}
          key="og-description"
        />
        <meta property="og:url" content={siteUrl + "/roast"} key="og-url" />
        <link rel="canonical" href={siteUrl + "/roast"} />
      </Head>
      <div className="mx-auto max-w-6xl px-5 sm:px-10">
        <header className="flex items-center justify-between border-b border-zinc-200 py-6">
          <span className="flex items-center gap-2 font-semibold tracking-tight sm:text-lg">
            <Files size={22} /> DocuSend PaperMaker
          </span>
          {status === "authenticated" && (
            <Link
              className="text-sm font-medium hover:underline"
              href="/documents"
            >
              Documents
            </Link>
          )}
        </header>
        {query.signedIn === "1" && status === "authenticated" ? (
          <div className="py-24 text-center">
            <h1 className="text-3xl font-semibold tracking-tight">
              You’re signed in
            </h1>
            <p className="mt-3">
              Return to your review tab to create a trackable link.
            </p>
            <Link className="mt-6 inline-block underline" href="/roast">
              Review another PDF
            </Link>
          </div>
        ) : (
          <RoastForm />
        )}
      </div>
    </div>
  );
}
