"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type File = {
  groupId: string;
  name: string;
  attachmentId: string;
  revision: number;
};
type Data = {
  files: File[];
  notifications: { id: string; version: number }[];
  threads: {
    id: string;
    version: number;
    pageNumber: number;
    name: string;
    groupId: string;
    stale: boolean;
    question: string;
    anchor: { quote: string; box: number[]; revision: number } | null;
    replies: { message: string; revision: number }[];
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { status, data, busy, send } = useTool<Data>(
    teamId,
    "page-anchored-qa",
  );
  const [choice, setChoice] = useState(""),
    [search, setSearch] = useState("");
  const key = (f: File) => f.groupId + "/" + f.attachmentId;
  const file = data?.files.find((f) => key(f) === choice) ?? data?.files[0];
  return (
    <section>
      {status}
      {data &&
        (!file ? (
          <p>No authorized bidder PDFs.</p>
        ) : (
          <>
            <label>
              Group and file
              <select
                className={field}
                value={key(file)}
                onChange={(e) => {
                  setChoice(e.target.value);
                  setSearch("");
                }}
              >
                {data.files.map((f) => (
                  <option key={key(f)} value={key(f)}>
                    {f.name} · v{f.revision}
                  </option>
                ))}
              </select>
            </label>
            <form
              key={key(file)}
              className={card}
              onSubmit={(e) => {
                e.preventDefault();
                const values = new FormData(e.currentTarget);
                send({
                  groupId: file.groupId,
                  attachmentId: file.attachmentId,
                  page: Number(values.get("page")),
                  quote: values.get("quote"),
                  question: values.get("question"),
                });
              }}
            >
              <label>
                Page
                <input
                  className={field}
                  type="number"
                  min="1"
                  max="32"
                  defaultValue="1"
                  name="page"
                  required
                />
              </label>
              <label>
                Exact quote
                <input
                  className={field}
                  name="quote"
                  maxLength={300}
                  required
                />
              </label>
              <label>
                Question
                <textarea
                  className={field}
                  minLength={2}
                  name="question"
                  required
                />
              </label>
              <button className={action} disabled={busy}>
                Ask question
              </button>
            </form>
            <label>
              Search questions and replies
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={field}
              />
            </label>
            {data.threads
              .filter(
                (t) =>
                  t.groupId === file.groupId &&
                  (!search ||
                    [t.question, ...t.replies.map((r) => r.message)].some((s) =>
                      s?.toLowerCase().includes(search.toLowerCase()),
                    )),
              )
              .map((t) => {
                const ref = {
                  id: t.id,
                  version: t.version,
                  groupId: t.groupId,
                };
                return (
                  <article className={card} key={t.id + "-" + t.version}>
                    <h2>
                      {t.name} · Page {t.pageNumber}
                    </h2>
                    {t.stale ? (
                      <p>Outdated anchor. Ask again on the current revision.</p>
                    ) : (
                      <>
                        <blockquote>
                          “{t.anchor?.quote}” · v{t.anchor?.revision} ·{" "}
                          {t.anchor?.box.join(", ")}
                        </blockquote>
                        <p>{t.question}</p>
                        {data.notifications.some((n) => n.id === t.id) && (
                          <p role="status">
                            Reply activity · Revision {t.version}
                          </p>
                        )}
                        {t.replies.map((r) => (
                          <p key={r.revision}>{r.message}</p>
                        ))}
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            send(
                              {
                                ...ref,
                                message: new FormData(e.currentTarget).get(
                                  "message",
                                ),
                              },
                              "PATCH",
                            );
                          }}
                        >
                          <label>
                            Reply
                            <textarea
                              required
                              minLength={2}
                              className={field}
                              name="message"
                            />
                          </label>
                          <button disabled={busy} className={action}>
                            Send reply
                          </button>
                        </form>
                      </>
                    )}
                    <button disabled={busy} onClick={() => send(ref, "DELETE")}>
                      Close thread
                    </button>
                  </article>
                );
              })}
          </>
        ))}
    </section>
  );
}
