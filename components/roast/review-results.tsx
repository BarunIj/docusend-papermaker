import { useState } from "react";

import { ArrowLeft } from "lucide-react";

import type { Review } from "@/lib/roast/review";

import { ShareLink } from "./share-link";

export function ReviewResults({
  file,
  review,
  previews,
  reset,
}: {
  file: File;
  review: Review;
  previews: string[];
  reset: () => void;
}) {
  const [sharing, setSharing] = useState(false);

  return (
    <div className="py-10 sm:py-14">
      <button
        type="button"
        onClick={reset}
        disabled={sharing}
        className="mb-6 flex items-center gap-2 text-sm font-medium text-zinc-600 hover:underline disabled:opacity-50"
      >
        <ArrowLeft size={16} /> Review another PDF
      </button>
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_330px]">
        <div className="min-w-0 space-y-4">
          <h1 className="break-words text-3xl font-semibold tracking-tight sm:text-4xl">
            {file.name}
          </h1>
          <p className="break-words text-lg leading-relaxed text-zinc-700">
            {review.summary}
          </p>
        </div>
        <aside className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2">
          <h2 className="text-xl font-semibold tracking-tight">
            See who reads your PDF
          </h2>
          <ShareLink
            file={file}
            pageCount={previews.length}
            busy={sharing}
            setBusy={setSharing}
          />
        </aside>
        <ol className="min-w-0 space-y-5">
          {review.pages.map(
            ({ page, title, clarity, metrics, callToAction }) => (
              <li
                key={page}
                className="grid items-start gap-5 rounded-2xl border border-zinc-200 bg-white p-5 sm:grid-cols-[30%_1fr] sm:p-6"
              >
                <div>
                  <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-orange-800">
                    Page {page} of {previews.length}
                  </p>
                  <img
                    className="max-h-64 w-full rounded-md border border-zinc-200 object-contain"
                    loading="lazy"
                    alt={`Preview of page ${page}`}
                    src={previews[page - 1]}
                  />
                </div>
                <div className="min-w-0 break-words">
                  <h2 className="mb-3 text-xl font-semibold tracking-tight">
                    {title}
                  </h2>
                  <dl className="space-y-3 text-sm leading-relaxed text-zinc-700">
                    {[
                      ["Clarity", clarity],
                      ["Metrics & evidence", metrics],
                      ["Call to action", callToAction],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="font-semibold text-zinc-950">{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </li>
            ),
          )}
        </ol>
      </div>
    </div>
  );
}
