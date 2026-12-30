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
  id: string;
  version: number;
  resourceId: string;
  relation: string;
};
const dispatchLabels = {
  queued: "Permission notification queued",
  sending: "Sending permission notification",
  retry: "Permission notification will be retried",
  dead: "Permission notification failed. Contact a workspace administrator.",
  delivered: "Permission notification delivered",
};
type Data = {
  deliveryStatus?: keyof typeof dispatchLabels;
  groups: { id: string; name: string }[];
  groupId: string;
  token: string;
  stale: boolean;
  external: boolean;
  items: {
    id: string;
    name: string;
    kind: string;
    effective: string;
    policy: Rule | null;
  }[];
  rules: Rule[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const [choice, setChoice] = useState("");
  const [resource, setResource] = useState("");
  const [relation, setRelation] = useState("VIEW");
  const { data, status, busy, send } = useTool<Data>(
    teamId,
    "granular-rebac",
    choice ? "&groupId=" + encodeURIComponent(choice) : "",
  );
  const item = data?.items.find((i) => i.id === resource) ?? data?.items[0];
  const base = { groupId: data?.groupId, token: data?.token };
  return (
    <section>
      {status}
      {data &&
        (!data.groups.length ? (
          <p>No restricted viewer groups.</p>
        ) : (
          <div className={card}>
            <label>
              Viewer group
              <select
                className={field}
                value={data.groupId}
                onChange={(e) => {
                  setChoice(e.target.value);
                  setResource("");
                }}
              >
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            {data.deliveryStatus && (
              <p aria-live="polite">{dispatchLabels[data.deliveryStatus]}</p>
            )}
            {data.external ? (
              <p>
                This group uses manual controls. Manage it in the existing group
                editor.
              </p>
            ) : (
              <>
                {data.stale ? (
                  <p>
                    Room changed. Remove stale rules before granting access.
                  </p>
                ) : item ? (
                  <>
                    <div className={group}>
                      <label>
                        Folder or file
                        <select
                          className={field}
                          value={item.id}
                          onChange={(e) => setResource(e.target.value)}
                        >
                          {data.items.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.kind} · {i.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Permission
                        <select
                          className={field}
                          value={relation}
                          onChange={(e) => setRelation(e.target.value)}
                        >
                          <option value="VIEW">View</option>
                          <option value="DOWNLOAD">View and download</option>
                          <option value="DENY">Deny</option>
                        </select>
                      </label>
                    </div>
                    <p>
                      Applies to this item and its current descendants. An
                      ancestor denial always wins.
                    </p>
                    <button
                      className={action}
                      disabled={busy}
                      onClick={() =>
                        send(
                          {
                            ...base,
                            id: item.policy?.id,
                            version: item.policy?.version,
                            resourceId: item.id,
                            relation,
                          },
                          item.policy ? "PATCH" : "POST",
                        )
                      }
                    >
                      {item.policy ? "Update rule" : "Apply rule"}
                    </button>
                    {data.items.map((i) => (
                      <p key={i.id}>
                        {i.name} · {i.effective}
                      </p>
                    ))}
                  </>
                ) : (
                  <p>No files or folders.</p>
                )}
                {data.rules.map((r) => (
                  <button
                    disabled={busy}
                    key={r.id}
                    className="underline"
                    onClick={() =>
                      send({ ...base, id: r.id, version: r.version }, "DELETE")
                    }
                  >
                    Remove {r.relation} rule for{" "}
                    {data.items.find((i) => i.id === r.resourceId)?.name ??
                      "deleted item"}
                  </button>
                ))}
              </>
            )}
          </div>
        ))}
    </section>
  );
}
