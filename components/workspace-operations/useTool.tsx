"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const field =
  "block mt-1 w-full min-w-0 rounded-md border border-slate-300 bg-white p-2 text-base";
export const action =
  "rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
export const card =
  "grid min-w-0 gap-4 rounded-xl border border-slate-200 bg-white p-5";
export const group = "grid min-w-0 gap-4 sm:grid-cols-2";

type Command = { key: string; body: string; method: string };
export function useTool<T>(teamId: string, slug: string, readQuery = "") {
  const path =
    "/api/v2/docusend_papermaker/" +
    slug +
    "?teamId=" +
    encodeURIComponent(teamId);
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const pending = useRef<Command>();
  const active = useRef<AbortController>();

  const request = useCallback(
    async (command?: Command) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      setBusy(true);
      setError("");
      setNotice("");
      try {
        const run = async (op?: Command) => {
          const res = await fetch(op ? path : path + readQuery, {
            signal: controller.signal,
            cache: "no-store",
            ...(op
              ? {
                  method: op.method,
                  body: op.body,
                  headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": op.key,
                  },
                }
              : {}),
          });
          const result = await res.json();
          if (!res.ok) {
            if (res.status < 500 && res.status !== 429)
              pending.current = undefined;
            throw new Error(
              res.status === 409
                ? "This record changed. Refresh before editing again."
                : res.status === 401 || res.status === 403
                  ? "Access denied. Check your workspace membership."
                  : res.status === 429
                    ? "Request limit reached. Try again in one minute."
                    : String(result?.error?.code ?? "Request failed").replace(
                        /_/g,
                        " ",
                      ),
            );
          }
          return result;
        };
        if (command) {
          const ack = await run(command);
          if (active.current !== controller) return;
          pending.current = undefined;
          setNotice(
            (ack.replayed ? "Already saved" : "Saved") +
              " · Revision " +
              ack.revision,
          );
        }
        const next = await run();
        if (active.current === controller) setData(next);
      } catch (e) {
        if (active.current !== controller) return;
        setData(undefined);
        setError(
          e instanceof Error && e.name === "Error"
            ? e.message
            : "Connection interrupted. Check your connection and retry.",
        );
      } finally {
        clearTimeout(timeout);
        if (active.current === controller) {
          active.current = undefined;
          setBusy(false);
        }
      }
    },
    [path, readQuery],
  );
  useEffect(() => {
    setData(undefined);
    pending.current = undefined;
    void request();
    return () => {
      active.current?.abort();
      active.current = undefined;
    };
  }, [request]);
  const send = (values: object, method = "POST") => {
    if (pending.current || busy) return;
    const command = {
      key: crypto.randomUUID(),
      method,
      body: JSON.stringify(values),
    };
    pending.current = command;
    void request(command);
  };
  const status = (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
      <p role="status" aria-live="polite">
        {busy ? "Loading…" : notice}
      </p>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      <button
        type="button"
        className="underline"
        disabled={busy}
        onClick={() => void request(pending.current)}
      >
        {error ? "Retry" : "Refresh"}
      </button>
    </div>
  );
  // Background invalidations must never abort a write or replay an uncertain one.
  const refresh = useCallback(() => {
    if (!pending.current && !active.current) void request();
  }, [request]);
  return { data, busy, send, status, path, refresh };
}
