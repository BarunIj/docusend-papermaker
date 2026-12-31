"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Preview = {
  width: number;
  height: number;
  image: string;
  lines: { box: number[]; text: string; kind: string }[];
};
type Page = {
  number: number;
  status: string;
  bounds: number[] | null;
  changedPixels: number;
  left: Preview | null;
  right: Preview | null;
};
type Data = {
  documents: { name: string; id: string; numbers: number[] }[];
  reports: {
    name: string;
    fromVersion: number;
    toVersion: number;
    id: string;
    version: number;
    stale: boolean;
    status: string;
    summary: null | {
      added: number;
      removed: number;
      moved: number;
      changes: {
        label: string;
        from: string;
        to: string;
        fromPage: number;
        toPage: number;
      }[];
    };
    pages: Page[];
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, status, busy, send } = useTool<Data>(
    teamId,
    "version-diff-overlay",
  );
  const [doc, setDoc] = useState(""),
    [from, setFrom] = useState(0),
    [to, setTo] = useState(0);
  const file = data?.documents.find((d) => d.id === doc) ?? data?.documents[0];
  const target = to || file?.numbers[0] || 0,
    base = from || file?.numbers[1] || 0;
  return (
    <section>
      {status}
      {data &&
        (file ? (
          <div className={card}>
            <label>
              Document
              <select
                value={file.id}
                className={field}
                onChange={(e) => {
                  setDoc(e.target.value);
                  setFrom(0);
                  setTo(0);
                }}
              >
                {data.documents.map((d) => (
                  <option value={d.id} key={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <div className={group}>
              {["Earlier", "Later"].map((l, i) => (
                <label key={l}>
                  {l}
                  <select
                    className={field}
                    value={i ? target : base}
                    onChange={(e) =>
                      (i ? setTo : setFrom)(Number(e.target.value))
                    }
                  >
                    {file.numbers.map((n) => (
                      <option key={n} value={n}>
                        v{n}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <button
              disabled={busy || base >= target}
              className={action}
              onClick={() =>
                send({
                  attachmentId: file.id,
                  fromVersion: base,
                  toVersion: target,
                })
              }
            >
              Compare revisions
            </button>
          </div>
        ) : (
          <p>No PDFs with two revisions.</p>
        ))}
      {data?.reports.map((r) => (
        <article key={r.id} className={card}>
          <h2>
            {r.name} · v{r.fromVersion} to v{r.toVersion} · {r.status}
          </h2>
          {r.summary && (
            <section aria-label="Text changes" className="break-words">
              <h3>Text changes</h3>
              <p>
                {r.summary.added} added · {r.summary.removed} removed ·{" "}
                {r.summary.moved} moved
              </p>
              {r.summary.changes.map((item) => (
                <p key={item.label}>
                  <strong>{item.label}</strong> {item.from} (p. {item.fromPage})
                  → {item.to} (p. {item.toPage})
                </p>
              ))}
            </section>
          )}
          {r.stale ? (
            <p>Source changed. Compare again.</p>
          ) : (
            r.pages.map((p) => (
              <div key={p.number}>
                <h3>
                  Page {p.number} · {p.status}
                </h3>
                <p>{p.changedPixels} changed pixels at preview resolution</p>
                <div className={group}>
                  {[p.left, p.right].map((v, i) =>
                    v ? (
                      <div key={i}>
                        <svg
                          viewBox={"0 0 " + v.width + " " + v.height}
                          className="w-full border"
                          role="img"
                          aria-label={
                            (i ? "After" : "Before") + " page " + p.number
                          }
                        >
                          <image
                            href={v.image}
                            width={v.width}
                            height={v.height}
                          />
                          {p.bounds && (
                            <rect
                              x={p.bounds[0]}
                              y={p.bounds[1]}
                              width={p.bounds[2]}
                              height={p.bounds[3]}
                              stroke="#b45309"
                              fill="none"
                              strokeDasharray="4 2"
                            />
                          )}
                          {v.lines.map(({ box, kind, text }, j) => (
                            <rect
                              key={j}
                              x={box[0]}
                              y={box[1]}
                              width={box[2]}
                              height={box[3]}
                              fillOpacity={0.27}
                              fill={
                                kind === "Moved"
                                  ? "#2563eb"
                                  : i
                                    ? "#047857"
                                    : "#dc2626"
                              }
                            >
                              <title>
                                {kind} · {text}
                              </title>
                            </rect>
                          ))}
                        </svg>
                        {v.lines.map((l, j) => (
                          <p className="break-words text-sm" key={j}>
                            {l.kind} · {l.text}
                          </p>
                        ))}
                      </div>
                    ) : (
                      <p key={i}>Page absent</p>
                    ),
                  )}
                </div>
              </div>
            ))
          )}
          {!r.stale && r.status === "READY" && (
            <button
              className={action}
              disabled={busy}
              onClick={() => send({ id: r.id, version: r.version }, "PATCH")}
            >
              Mark reviewed
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => send({ id: r.id, version: r.version }, "DELETE")}
          >
            Archive
          </button>
        </article>
      ))}
    </section>
  );
}
