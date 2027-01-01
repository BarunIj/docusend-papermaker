"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Rule = {
  flagKey: string;
  group: string;
  offset: number;
  rolloutPct: number;
  version: number;
  enabled: boolean;
  treatment: boolean;
};
export default function Panel({ teamId }: { teamId: string; userId: string }) {
  const { data, busy, send, status } = useTool<{ rules: Rule[] }>(
    teamId,
    "feature-flags",
  );
  const [edit, select] = useState<Rule>();
  return (
    <>
      {status}
      {data && (
        <div className={group}>
          <form
            className={card}
            key={edit?.flagKey ?? "new"}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              send(
                {
                  flagKey: f.get("key"),
                  group: f.get("group"),
                  offset: Number(f.get("offset")),
                  rolloutPct: Number(f.get("size")),
                  expectedVersion: edit?.version ?? 0,
                  enabled: true,
                },
                edit ? "PATCH" : "POST",
              );
              select(undefined);
            }}
          >
            <h2 className="text-lg font-semibold">
              {edit ? "Revise rollout" : "New rollout"}
            </h2>
            <label>
              Flag key
              <input
                className={field}
                name="key"
                required
                readOnly={!!edit}
                pattern="[a-z][a-z0-9_\-]*"
                maxLength={64}
                defaultValue={edit?.flagKey}
              />
            </label>
            <label>
              Exclusive group
              <input
                className={field}
                name="group"
                required
                defaultValue={edit?.group ?? "viewer"}
              />
            </label>
            <label>
              Start at bucket
              <input
                className={field}
                name="offset"
                type="number"
                required
                min={0}
                max={99}
                defaultValue={edit?.offset ?? 0}
              />
            </label>
            <label>
              Audience (%)
              <input
                className={field}
                name="size"
                type="number"
                required
                min={0}
                max={100}
                defaultValue={edit?.rolloutPct ?? 10}
              />
            </label>
            <p>
              People keep their bucket within each group. Active ranges cannot
              overlap.
            </p>
            <button className={action} disabled={busy}>
              {edit ? "Save revision" : "Enable flag"}
            </button>
            {edit && (
              <button type="button" onClick={() => select(undefined)}>
                Cancel
              </button>
            )}
          </form>
          <div className="space-y-4">
            {!data.rules.length && <p>No rollouts yet.</p>}
            {data.rules.map((r) => (
              <article className={card} key={r.flagKey}>
                <h2 className="font-semibold">{r.flagKey}</h2>
                <p>
                  {r.enabled ? "Active" : "Paused"} · {r.rolloutPct}% ·{" "}
                  {r.group} · v{r.version}
                </p>
                <p>Your group is {r.treatment ? "treatment" : "control"}.</p>
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => select(r)}
                >
                  Edit {r.flagKey}
                </button>
                {r.enabled && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      send(
                        {
                          flagKey: r.flagKey,
                          group: r.group,
                          offset: r.offset,
                          rolloutPct: r.rolloutPct,
                          expectedVersion: r.version,
                          enabled: false,
                        },
                        "DELETE",
                      )
                    }
                  >
                    Pause {r.flagKey}
                  </button>
                )}
              </article>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
