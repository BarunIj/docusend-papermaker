"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Item = { id: string; name: string; dataroomId: string };
type Data = {
  folders: Item[];
  groups: Item[];
  requests: {
    id: string;
    status: string;
    version: number;
    owner: string;
    approvers: string[];
    details: {
      group: string;
      folder: string;
      documents: string[];
      expires: string;
      digest: string;
    };
  }[];
};
export default function Panel({
  teamId,
  userId,
}: {
  teamId: string;
  userId: string;
}) {
  const { data, busy, send, status } = useTool<Data>(
    teamId,
    "dual-custody-release",
  );
  const [folderId, setFolder] = useState("");
  const [groupId, setGroup] = useState("");
  const room = data?.folders.find((x) => x.id === folderId)?.dataroomId;
  const groups = data?.groups.filter((x) => x.dataroomId === room) ?? [];
  return (
    <div className="grid min-w-0 gap-4">
      {status}
      {data && (
        <>
          <section className={card}>
            <h2 className="font-semibold">Request view access</h2>
            <p>
              Choose a top-level folder with up to 50 files and no subfolders.
              Two other managers or administrators must approve within 24 hours.
              Downloads stay off.
            </p>
            <div className={group}>
              <div>
                <label htmlFor="release-folder">Folder</label>
                <select
                  id="release-folder"
                  className={field}
                  value={folderId}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    setGroup("");
                  }}
                >
                  <option value="">Select folder</option>
                  {data.folders.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · {x.dataroomId.slice(-6)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="release-viewers">Viewer group</label>
                <select
                  id="release-viewers"
                  className={field}
                  disabled={!room}
                  value={groupId}
                  onChange={(e) => setGroup(e.target.value)}
                >
                  <option value="">Select group</option>
                  {groups.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button
              className={action}
              disabled={busy || !groups.some((x) => x.id === groupId)}
              onClick={() => send({ folderId, groupId })}
            >
              Request approval
            </button>
          </section>
          {!data.requests.length && <p>No requests yet.</p>}
          {data.requests.map((r) => (
            <article key={r.id} className={card}>
              <h2 className="font-semibold">
                {r.details.folder} → {r.details.group}
              </h2>
              <p>
                {r.status === "REJECTED"
                  ? "Rejected"
                  : r.status === "RELEASED"
                    ? "Released for viewing"
                    : r.status === "WITHDRAWN"
                      ? "Access withdrawn"
                      : r.status === "EXPIRED"
                        ? "Review expired"
                        : r.approvers.length + " of 2 approvals"}
              </p>
              <ul className="list-disc pl-5">
                {r.details.documents.map((name, i) => (
                  <li key={i}>{name}</li>
                ))}
              </ul>
              <p className="text-xs text-slate-600">
                Review by {new Date(r.details.expires).toUTCString()} · Snapshot{" "}
                {r.details.digest.slice(0, 12)}
              </p>
              {r.status === "PENDING" &&
                r.owner !== userId &&
                !r.approvers.includes(userId) && (
                  <div className={group}>
                    {["APPROVE", "REJECT"].map((decision) => (
                      <button
                        key={decision}
                        className={action}
                        disabled={busy}
                        onClick={() =>
                          send(
                            { id: r.id, version: r.version, decision },
                            "PATCH",
                          )
                        }
                      >
                        {decision === "APPROVE" ? "Approve" : "Reject"}
                      </button>
                    ))}
                  </div>
                )}
            </article>
          ))}
        </>
      )}
    </div>
  );
}
