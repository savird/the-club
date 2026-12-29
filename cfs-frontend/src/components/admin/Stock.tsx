"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ago, useAdmin } from "./data";
import { Empty, PageHeader, Pill } from "./ui";

type Status = "in_stock" | "out_of_stock" | "unknown";
type Item = { key: string; brand: string; name: string; size: string; category: string; qty: number | null };
type Row = {
  id: string;
  brand: string;
  name: string;
  format: string;
  category: string;
  stock: { status: Status; checkedAt: string | null; why: string; left: number | null };
  manual: { status: Status; by: string; at: number } | null;
  match: { key: string | null; by: string; item: Omit<Item, "key"> | null } | null;
  candidates: Item[];
};
type Table = {
  source: { name: string; label: string | null };
  state: { ok?: boolean; error?: string; blocked?: boolean };
  checkedAt: string | null;
  rows: Row[];
};

const LABEL: Record<Status, string> = { in_stock: "In stock", out_of_stock: "Out of stock", unknown: "Unknown" };
const WHY: Record<string, string> = {
  manual: "Set by hand",
  off: "No live check, and not set by hand",
  blocked: "Checks are stopped",
  never_checked: "Not checked yet",
  failed: "The last check failed",
  stale: "The last check is too old",
  no_match: "Not matched to a menu item",
  no_count: "The menu shows no count",
  catalog: "From the test catalog",
};
const VIEWS = [
  ["match", "Needs a match"],
  ["unknown", "Unknown"],
  ["out_of_stock", "Out of stock"],
  ["all", "All"],
] as const;
const SHOWN = 60;

/** What's in stock, where that came from, and the two things the team can change: the match, and the switch. */
export function Stock() {
  const { data, now } = useAdmin();
  const may = (a: string) => !!data?.me.actions.includes(a);
  const [table, setTable] = useState<Table | null>(null);
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("all");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/stock", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setTable(await r.json());
    else setNote("Couldn’t load the stock table. Try again.");
  }, []);
  useEffect(() => void load(), [load]);

  const post = async (path: string, body?: unknown) => {
    setBusy(path);
    setNote("");
    const r = await fetch(`/api/admin/stock/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { message?: string; note?: string; error?: string } | null;
    setNote(r?.ok ? (d?.note ?? d?.error ?? "") : (d?.message ?? "That didn’t save. Try again."));
    await load();
    setBusy("");
  };

  const live = !!table?.source.label;
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (table?.rows ?? []).filter(
      (r) =>
        (view === "all" || (view === "match" ? live && !r.match : r.stock.status === view)) &&
        words.every((w) => `${r.name} ${r.brand} ${r.format} ${r.category}`.toLowerCase().includes(w)),
    );
  }, [table, view, q, live]);
  if (!table) return note ? <Empty>{note}</Empty> : null;
  const count = (k: string) => table.rows.filter((r) => (k === "all" ? true : k === "match" ? live && !r.match : r.stock.status === k)).length;

  return (
    <>
      <PageHeader
        title="Stock"
        sub={
          live
            ? `${table.source.label}. ${table.checkedAt ? `Last complete check ${ago(Date.parse(table.checkedAt) / 1000, now)}.` : "Not checked yet."}`
            : "No live stock check is on. A product is unknown, and can’t be ordered, until you set it here."
        }
      >
        {live && may("carts.change") && (
          <button className="btn btn-outline px-5" disabled={!!busy} onClick={() => post("refresh")}>{busy === "refresh" ? "Checking…" : "Check now"}</button>
        )}
      </PageHeader>

      {table.state.error && live && (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] text-[var(--color-clay)]">
          <p>
            {table.state.blocked ? "Checks have stopped. " : ""}
            {table.state.error}
            {table.state.blocked && " Don’t try to get around it: ask Copperstate Farms, and set stock by hand meanwhile."}
          </p>
          {table.state.blocked && may("admins.manage") && (
            <button className="btn btn-sm btn-outline px-3" disabled={!!busy} onClick={() => post("resume")}>It’s sorted out: allow checks</button>
          )}
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex max-w-full overflow-x-auto border border-[var(--color-hairline-strong)] text-[13px]" role="group" aria-label="Show">
          {VIEWS.map(([k, label]) => (
            <button key={k} aria-pressed={view === k} onClick={() => setView(k)} className={`shrink-0 px-4 py-2 transition-colors ${view === k ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "hover:bg-[var(--color-ink)]/[0.05]"}`}>
              {label} · {count(k)}
            </button>
          ))}
        </div>
        <input className="field min-w-0 flex-1 basis-[220px]" aria-label="Find a product" placeholder="Find a product" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p role="status" className="min-h-5 text-[13px] text-[var(--color-clay)]">{note}</p>

      {shown.length === 0 ? (
        <Empty>Nothing here.</Empty>
      ) : (
        <ul className="border-t border-[var(--color-hairline-strong)]">
          {shown.slice(0, SHOWN).map((r) => (
            <li key={r.id} data-stock-row={r.id} data-status={r.stock.status} className="grid gap-x-6 gap-y-3 border-b border-[var(--color-hairline)] py-4 lg:grid-cols-[1fr_auto_minmax(0,320px)_180px] lg:items-center">
              <div className="min-w-0">
                <p className="text-[15px] leading-snug font-medium">{r.name}</p>
                <p className="text-[13px] text-[var(--color-muted)]">{r.brand} · {r.format}</p>
              </div>
              <div className="lg:w-[190px]">
                <Pill tone={r.stock.status === "in_stock" ? "good" : r.stock.status === "out_of_stock" ? "bad" : "warn"}>{LABEL[r.stock.status]}</Pill>
                <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                  {r.stock.why === "live" ? `${r.stock.left} left` : r.stock.why === "manual" && r.manual ? `Set by ${r.manual.by}, ${ago(r.manual.at, now)}` : (WHY[r.stock.why] ?? "")}
                </p>
              </div>
              {live ? (
                <label className="block min-w-0 text-[12px] text-[var(--color-muted)]">
                  Menu item{r.match && r.match.by !== "auto" ? `, picked by ${r.match.by}` : ""}
                  <select
                    className="field mt-1 w-full text-[13px]"
                    disabled={!!busy || !may("carts.change")}
                    value={r.match ? (r.match.key ?? "none") : ""}
                    onChange={(e) => post(`${r.id}/match`, { key: e.target.value === "none" ? null : e.target.value })}
                  >
                    {!r.match && <option value="" disabled>Not sure. Pick one</option>}
                    {r.match?.key && <option value={r.match.key}>{r.match.item ? `${r.match.item.name} (${r.match.item.size})` : "Matched, not on the menu now"}</option>}
                    {r.candidates.map((c) => (
                      <option key={c.key} value={c.key}>{c.brand}: {c.name} ({c.size}, {c.category})</option>
                    ))}
                    <option value="none">Not on their menu</option>
                  </select>
                </label>
              ) : <span className="hidden lg:block" />}
              <label className="block text-[12px] text-[var(--color-muted)]">
                Switch
                <select
                  className="field mt-1 w-full text-[13px]"
                  aria-label={`Stock switch for ${r.name}`}
                  disabled={!!busy || !may("carts.change")}
                  value={r.stock.why === "manual" ? r.stock.status : ""}
                  onChange={(e) => post(`${r.id}/manual`, { status: e.target.value || null })}
                >
                  <option value="">{live ? "Follow the menu" : "Not set"}</option>
                  <option value="in_stock">In stock, for a day</option>
                  <option value="out_of_stock">Out of stock</option>
                </select>
              </label>
            </li>
          ))}
        </ul>
      )}
      {shown.length > SHOWN && <p className="py-5 text-[13px] text-[var(--color-muted)]">Showing {SHOWN} of {shown.length}. Search to find the rest.</p>}
    </>
  );
}
