"use client";

import { useEffect, useState } from "react";

import type { VdrRoomStatus, VdrTierLevel } from "@/lib/multi-tier-vdr/types";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

const names = {
  TIER_1: "Tier 1 · Members",
  TIER_2: "Tier 2 · Managers",
  TIER_3: "Tier 3 · Administrators",
};
type Item = { id: string; name: string };
type Room = Item & {
  dataroomId: string;
  tierLevel: VdrTierLevel;
  status: VdrRoomStatus;
  version: number;
  lamportClock: number;
  payloadJson: { note?: unknown };
};
type Index = {
  rooms: Room[];
  available: Item[];
  tiers: VdrTierLevel[];
  streamTicket?: string;
};
type Tool = ReturnType<typeof useTool<Index>>;

function useSignals(ticket: string | undefined, refresh: () => void) {
  const [live, setLive] = useState(false);
  useEffect(() => {
    const timer = setInterval(refresh, ticket ? 45000 : 20000);
    let socket: WebSocket | undefined;
    if (ticket) {
      const url = new URL("/_vdr/stream", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => socket?.send(new TextEncoder().encode(ticket));
      socket.onmessage = (message) => {
        const signal = JSON.parse(new TextDecoder().decode(message.data));
        if (signal.event === "ready") setLive(true);
        if (signal.event === "refresh") refresh();
      };
      socket.onclose = () => setLive(false);
    }
    return () => {
      clearInterval(timer);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
      setLive(false);
    };
  }, [ticket, refresh]);
  return live;
}

function RoomCard({
  room,
  tiers,
  tool,
  role,
}: {
  room: Room;
  tiers: VdrTierLevel[];
  tool: Tool;
  role: string;
}) {
  const { name, tierLevel, status, version, id, payloadJson } = room;
  const [view, setView] = useState(false);
  const [folders, setFolders] = useState<Item[]>();
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { path, send, busy } = tool;
  const ref = { schemaVersion: 1, roomId: id, expectedVersion: version };
  useEffect(() => {
    if (!view) return;
    const controller = new AbortController();
    setFolders(undefined);
    setFailed(false);
    fetch(path + "&roomId=" + encodeURIComponent(id), {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw Error("unavailable");
        const data = await res.json();
        if (data.room.version !== version) throw Error("stale");
        if (!controller.signal.aborted) setFolders(data.folders);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [id, path, version, view, room]);
  return (
    <article className={card}>
      <header>
        <h2 className="text-lg font-semibold">{name}</h2>
        <p className="text-sm text-slate-600">
          {names[tierLevel]} · {status} · Revision {version}
        </p>
      </header>
      {typeof payloadJson.note === "string" && <p>{payloadJson.note}</p>}
      <button
        type="button"
        className="w-fit underline"
        aria-expanded={view}
        onClick={() => setView(!view)}
      >
        {view ? "Hide folders" : "View folders"}
      </button>
      {view &&
        (failed ? (
          <p role="alert">
            Room unavailable or changed. Refresh to check access.
          </p>
        ) : !folders ? (
          <p role="status">Loading folders…</p>
        ) : folders.length ? (
          <ul>
            {folders.map((f) => (
              <li key={f.id}>{f.name}</li>
            ))}
          </ul>
        ) : (
          <p>No top-level folders yet.</p>
        ))}
      {role !== "MEMBER" && (
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          <legend className="sr-only">Manage {name}</legend>
          {status === "ACTIVE" ? (
            <>
              <form
                className={group}
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  send(
                    {
                      ...ref,
                      tierLevel: fd.get("tierLevel"),
                      name: fd.get("name"),
                    },
                    "PATCH",
                  );
                }}
              >
                <label>
                  Room label
                  <input
                    required
                    maxLength={100}
                    className={field}
                    name="name"
                    defaultValue={name}
                  />
                </label>
                <label>
                  Access tier
                  <select
                    name="tierLevel"
                    className={field}
                    defaultValue={tierLevel}
                  >
                    {tiers
                      .filter((v) => role === "ADMIN" || v >= tierLevel)
                      .map((v) => (
                        <option key={v} value={v}>
                          {names[v]}
                        </option>
                      ))}
                  </select>
                </label>
                <button className={action}>Save tier</button>
              </form>
              <form
                className={group}
                onSubmit={(e) => {
                  e.preventDefault();
                  send({
                    ...ref,
                    action: "delta",
                    delta: { note: new FormData(e.currentTarget).get("note") },
                  });
                }}
              >
                <label>
                  Room note
                  <input
                    className={field}
                    name="note"
                    maxLength={500}
                    required
                    defaultValue={
                      typeof payloadJson.note === "string"
                        ? payloadJson.note
                        : ""
                    }
                  />
                </label>
                <button className={action}>Save note</button>
              </form>
            </>
          ) : null}
          <div className="flex flex-wrap gap-4">
            <button
              className="underline"
              onClick={() =>
                send(
                  { ...ref, status: status === "ACTIVE" ? "FROZEN" : "ACTIVE" },
                  "PATCH",
                )
              }
            >
              {status === "ACTIVE" ? "Freeze edits" : "Reopen"}
            </button>
            <button
              className="underline"
              onClick={() => send({ ...ref, action: "compact" })}
            >
              Compact history
            </button>
            {role === "ADMIN" && status === "ACTIVE" && (
              <button
                className="underline"
                onClick={() => send({ ...ref, status: "ARCHIVED" }, "PATCH")}
              >
                Archive tier
              </button>
            )}
            {role === "ADMIN" && (
              <button
                className="text-red-700 underline"
                onClick={() => setConfirm(!confirm)}
              >
                {confirm ? "Cancel" : "Remove tier"}
              </button>
            )}
          </div>
          {confirm && (
            <div className="space-y-3">
              <p>
                Removing the tier deletes its history and restores normal
                workspace access. The original room and files stay in place.
              </p>
              <button className={action} onClick={() => send(ref, "DELETE")}>
                Confirm removal
              </button>
            </div>
          )}
        </fieldset>
      )}
    </article>
  );
}

export function MultiTierVdrPanel({
  teamId,
  role,
}: {
  teamId: string;
  role: string;
}) {
  const tool = useTool<Index>(teamId, "multi-tier-virtual-data-rooms-vdr");
  const { data, busy, send, status, refresh } = tool;
  const live = useSignals(data?.streamTicket, refresh);
  return (
    <div className="space-y-5">
      <p>
        Higher tiers include fewer workspace roles. Administrators can manage
        every tier. Existing visitor link permissions stay separate.
      </p>
      {status}
      {data && (
        <>
          <p className="text-sm text-slate-600">
            {live ? "Live updates connected" : "Periodic refresh"}
          </p>
          {role !== "MEMBER" &&
            (data.available.length ? (
              <form
                className={card}
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  send({
                    schemaVersion: 1,
                    dataroomId: fd.get("dataroomId"),
                    tierLevel: fd.get("tierLevel"),
                  });
                }}
              >
                <h2 className="text-lg font-semibold">Assign a tier</h2>
                <div className={group}>
                  <label>
                    Existing data room
                    <select
                      required
                      name="dataroomId"
                      className={field}
                      aria-label="Existing data room"
                    >
                      {data.available.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    New tier
                    <select
                      className={field}
                      name="tierLevel"
                      aria-label="New tier"
                    >
                      {data.tiers.map((v) => (
                        <option value={v} key={v}>
                          {names[v]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button disabled={busy} className={action}>
                  Assign tier
                </button>
              </form>
            ) : (
              <p>
                No unassigned rooms. Create a data room first or select another
                workspace.
              </p>
            ))}
          {!data.rooms.length && <p>No tiered rooms available.</p>}
          {data.rooms.map((r) => (
            <RoomCard
              key={r.id + "-" + r.version}
              room={r}
              tiers={data.tiers}
              tool={tool}
              role={role}
            />
          ))}
        </>
      )}
    </div>
  );
}
