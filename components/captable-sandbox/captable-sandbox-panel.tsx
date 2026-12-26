"use client";
import { useState } from "react";

import type { CapTableScenarioOutput } from "@/lib/captable-sandbox/types";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Values = {
  dataroomId: string;
  name: string;
  asOf: string;
  shares: number;
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct: number;
  grossMarginPct: number;
  baseArrUsd: number;
};
type Model = {
  id: string;
  version: number;
  values: Values;
  pricePerShareUsd: string;
  output: CapTableScenarioOutput;
};
type Data = { rooms: { id: string; name: string }[]; models: Model[] };
const fields = [
  ["shares", "Fully diluted shares", 1, 1000000000000, 1000000],
  [
    "preMoneyValuationUsd",
    "Pre-money value (USD)",
    500000,
    5000000000,
    10000000,
  ],
  ["newInvestmentUsd", "Investment (USD)", 50000, 1000000000, 2500000],
  ["baseArrUsd", "Annual recurring revenue (USD)", 0.01, 1000000000, 1000000],
  ["optionPoolPct", "Pre-money pool (%)", 0, 35, 10],
  ["revenueGrowthPct", "Annual growth (%)", -50, 300, 50],
  ["grossMarginPct", "Gross margin (%)", 0, 100, 80],
] as const;
const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });
export default function Panel({ teamId }: { teamId: string; userId: string }) {
  const { data, busy, send, status, path } = useTool<Data>(
    teamId,
    "captable-sandbox",
  );
  const [edit, setEdit] = useState<Model>();
  const [error, setError] = useState("");
  async function download(row: Model) {
    setError("");
    try {
      const res = await fetch(
        path +
          "&export=totals&id=" +
          encodeURIComponent(row.id) +
          "&version=" +
          row.version,
        { cache: "no-store" },
      );
      if (!res.ok) throw Error("Unavailable");
      const result = await res.json();
      const url = URL.createObjectURL(
        new Blob([result.csv], { type: "text/csv;charset=utf-8" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "ownership-totals-v" + row.version + ".csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Export unavailable. Refresh and check your access.");
    }
  }
  return (
    <>
      {status}
      {error && <p role="alert">{error}</p>}
      {data && (
        <div className="grid min-w-0 gap-5">
          <p>
            Only you can open your scenarios. The option pool is included in the
            pre-money share count. Growth compounds annually for three years
            with a fixed gross margin.
          </p>
          {data.rooms.length ? (
            <form
              key={edit?.id ?? "new"}
              className={card}
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                const values = {
                  name: form.get("name"),
                  dataroomId: edit?.values.dataroomId ?? form.get("dataroomId"),
                  asOf: form.get("asOf"),
                  ...Object.fromEntries(
                    fields.map(([key]) => [key, Number(form.get(key))]),
                  ),
                };
                if (edit) {
                  send({ id: edit.id, version: edit.version, values }, "PATCH");
                  setEdit(undefined);
                } else send(values);
              }}
            >
              <h2 className="font-semibold">
                {edit ? "Edit scenario" : "New scenario"}
              </h2>
              <div className={group}>
                <label>
                  Room
                  <select
                    required
                    className={field}
                    name="dataroomId"
                    disabled={!!edit}
                    defaultValue={edit?.values.dataroomId}
                  >
                    {data.rooms.map((r) => (
                      <option value={r.id} key={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Scenario name
                  <input
                    name="name"
                    className={field}
                    required
                    maxLength={72}
                    defaultValue={edit?.values.name}
                  />
                </label>
                <label>
                  As of
                  <input
                    className={field}
                    required
                    type="date"
                    name="asOf"
                    defaultValue={
                      edit?.values.asOf ?? new Date().toISOString().slice(0, 10)
                    }
                  />
                </label>
                {fields.map(([key, label, min, max, initial]) => (
                  <div key={key}>
                    <label>
                      {label}
                      <input
                        className={field}
                        required
                        id={"scenario-" + key}
                        type="number"
                        name={key}
                        min={min}
                        max={max}
                        step={key === "shares" ? 1 : 0.01}
                        defaultValue={edit?.values[key] ?? initial}
                        onChange={(e) => {
                          const slider = e.currentTarget
                            .closest("div")
                            ?.querySelector(
                              "input[type=range]",
                            ) as HTMLInputElement | null;
                          if (slider) slider.value = e.target.value;
                        }}
                      />
                    </label>
                    {key.endsWith("Pct") && (
                      <input
                        aria-label={label + " slider"}
                        type="range"
                        min={min}
                        max={max}
                        step="0.01"
                        className="mt-2 w-full"
                        defaultValue={edit?.values[key] ?? initial}
                        onChange={(e) => {
                          const n =
                            e.currentTarget.form?.elements.namedItem(key);
                          if (n instanceof HTMLInputElement)
                            n.value = e.target.value;
                        }}
                      />
                    )}
                  </div>
                ))}
              </div>
              <button className={action} disabled={busy}>
                {edit ? "Save revision" : "Save scenario"}
              </button>
              {edit && (
                <button type="button" onClick={() => setEdit(undefined)}>
                  Cancel edit
                </button>
              )}
            </form>
          ) : (
            <p>Create or unfreeze a data room to start.</p>
          )}
          {!data.models.length && <p>No saved scenarios yet.</p>}
          {data.models.map((row) => (
            <article key={row.id} className={card}>
              <h2 className="text-lg font-semibold">
                {row.values.name} · v{row.version}
              </h2>
              <p>
                {row.values.asOf} · Share price USD {row.pricePerShareUsd}
              </p>
              <p>Post-money value {money(row.output.postMoneyValuationUsd)}</p>
              <div className={group}>
                <p>Investor {row.output.investorOwnershipPct.toFixed(2)}%</p>
                <p>Pool {row.output.optionPoolDilutionPct.toFixed(2)}%</p>
                <p>
                  Existing holders{" "}
                  {row.output.existingHoldersOwnershipPct.toFixed(2)}%
                </p>
              </div>
              {row.output.projections.map((y) => (
                <p key={y.year}>
                  Year {y.year} · ARR {money(y.arrUsd)} · Gross profit{" "}
                  {money(y.grossProfitUsd)}
                </p>
              ))}
              <div className="flex flex-wrap gap-3">
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => setEdit(row)}
                >
                  Edit inputs
                </button>
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => void download(row)}
                >
                  Export totals
                </button>
                <button
                  className="underline"
                  disabled={busy || !!edit}
                  onClick={() =>
                    send({ id: row.id, version: row.version }, "DELETE")
                  }
                >
                  Archive
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
