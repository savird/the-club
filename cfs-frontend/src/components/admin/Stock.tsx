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
  manual: { status: Status; by: string; at: number; until: number | null } | null;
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
  ["ending", "Set by hand, ending"],
  ["all", "All"],
] as const;
const SOON = 6 * 60 * 60;
const SHOWN = 60;

/** What's in stock, where that came from, and the two things the team can change: the match, and the switch. */
export function Stock() {
  const { data, now } = useAdmin();
  const nowS = now / 1000; // the backend's times are in seconds
  const may = (a: string) => !!data?.me.actions.includes(a);
  const [table, setTable] = useState<Table | null>(null);
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("all");
  const [q, setQ] = useState("");
  const [brand, setBrand] = useState("");
  const [category, setCategory] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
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
    return !!r?.ok;
  };
  const setMany = async (status: Status | null) => {
    if (await post("manual", { ids: [...picked], status })) setPicked(new Set());
  };
  /** A change to what's listed starts the selection over, so nothing out of sight is ever changed. */
  const list = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPicked(new Set());
  };

  const live = !!table?.source.label;
  const is = useCallback(
    (r: Row, k: string) =>
      k === "all" ||
      (k === "match" ? live && !r.match
        : k === "ending" ? !!r.manual?.until && r.manual.until - nowS < SOON && r.stock.status !== "out_of_stock" && r.stock.why !== "live"
        : r.stock.status === k),
    [live, nowS],
  );
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (table?.rows ?? []).filter(
      (r) =>
        is(r, view) &&
        (!brand || r.brand === brand) &&
        (!category || r.category === category) &&
        words.every((w) => `${r.name} ${r.brand} ${r.format} ${r.category}`.toLowerCase().includes(w)),
    );
  }, [table, view, q, brand, category, is]);
  if (!table) return note ? <Empty>{note}</Empty> : null;
  const count = (k: string) => table.rows.filter((r) => is(r, k)).length;
  const values = (k: "brand" | "category") => [...new Set(table.rows.map((r) => r[k]))].sort((a, b) => a.localeCompare(b));
  const ending = table.rows.filter((r) => is(r, "ending"));
  const ended = ending.filter((r) => r.manual!.until! <= nowS).length;
  const change = may("carts.change");
  const allPicked = shown.length > 0 && shown.every((r) => picked.has(r.id));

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

      {ending.length > 0 && (
        <div role="alert" data-ending className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-[var(--color-clay)]/35 bg-[var(--color-clay)]/[0.06] px-4 py-3 text-[14px] text-[var(--color-clay)]">
          <p>
            &ldquo;In stock&rdquo; set by hand lasts 24 hours. {ended > 0 && `It has ended for ${ended}. `}
            {ending.length > ended && `It ends within 6 hours for ${ending.length - ended}. `}
            Shoppers see &ldquo;Out of stock&rdquo; once it ends.
          </p>
          <button className="btn btn-sm btn-outline px-3" onClick={() => { list(setView)("ending"); setQ(""); setBrand(""); setCategory(""); }}>Show them</button>
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex max-w-full overflow-x-auto border border-[var(--color-hairline-strong)] text-[13px]" role="group" aria-label="Show">
          {VIEWS.map(([k, label]) => (
            <button key={k} aria-pressed={view === k} onClick={() => list(setView)(k)} className={`shrink-0 px-4 py-2 transition-colors ${view === k ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "hover:bg-[var(--color-ink)]/[0.05]"}`}>
              {label} · {count(k)}
            </button>
          ))}
        </div>
        <input className="field min-w-0 flex-1 basis-[220px]" aria-label="Find a product" placeholder="Find a product" value={q} onChange={(e) => list(setQ)(e.target.value)} />
        <select className="field w-auto min-w-0 flex-1 basis-[150px] text-[14px] sm:flex-none" aria-label="Brand" value={brand} onChange={(e) => list(setBrand)(e.target.value)}>
          <option value="">Every brand</option>
          {values("brand").map((v) => <option key={v}>{v}</option>)}
        </select>
        <select className="field w-auto min-w-0 flex-1 basis-[150px] text-[14px] sm:flex-none" aria-label="Category" value={category} onChange={(e) => list(setCategory)(e.target.value)}>
          <option value="">Every category</option>
          {values("category").map((v) => <option key={v}>{v}</option>)}
        </select>
      </div>
      {change && shown.length > 0 && (
        <div data-bulk className="sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--color-hairline)] bg-[var(--color-canvas)] py-2 text-[14px]">
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="size-5 accent-[var(--color-ink)]" checked={allPicked} disabled={!!busy} onChange={() => setPicked(new Set(allPicked ? [] : shown.map((r) => r.id)))} />
            {picked.size ? `${picked.size} selected` : `Select all ${shown.length}`}
          </label>
          {picked.size > 0 && (
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-sm btn-primary px-3" disabled={!!busy} onClick={() => setMany("in_stock")}>In stock for a day</button>
              <button className="btn btn-sm btn-outline px-3" disabled={!!busy} onClick={() => setMany("out_of_stock")}>Out of stock</button>
              <button className="btn btn-sm btn-outline px-3" disabled={!!busy} onClick={() => setMany(null)}>{live ? "Follow the menu" : "Clear"}</button>
            </div>
          )}
        </div>
      )}
      <p role="status" className="min-h-5 text-[13px] text-[var(--color-clay)]">{note}</p>

      {shown.length === 0 ? (
        <Empty>Nothing here.</Empty>
      ) : (
        <ul className="border-t border-[var(--color-hairline-strong)]">
          {shown.slice(0, SHOWN).map((r) => (
            <li key={r.id} data-stock-row={r.id} data-status={r.stock.status} className="grid gap-x-6 gap-y-3 border-b border-[var(--color-hairline)] py-4 lg:grid-cols-[1fr_auto_minmax(0,320px)_180px] lg:items-center">
              <label className="flex min-w-0 items-center gap-3">
                {change && (
                  <input type="checkbox" className="size-5 shrink-0 accent-[var(--color-ink)]" aria-label={`Select ${r.name}`} checked={picked.has(r.id)} disabled={!!busy}
                    onChange={() => setPicked((old) => { const s = new Set(old); if (!s.delete(r.id)) s.add(r.id); return s; })} />
                )}
                <span className="min-w-0">
                  <span className="block text-[15px] leading-snug font-medium">{r.name}</span>
                  <span className="block text-[13px] text-[var(--color-muted)]">{r.brand} · {r.format}</span>
                </span>
              </label>
              <div className="lg:w-[190px]">
                <Pill tone={r.stock.status === "in_stock" ? "good" : r.stock.status === "out_of_stock" ? "bad" : "warn"}>{LABEL[r.stock.status]}</Pill>
                <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                  {r.stock.why === "live" ? `${r.stock.left} left` : r.stock.why === "manual" && r.manual ? `Set by ${r.manual.by}, ${ago(r.manual.at, now)}` : r.manual?.until && r.manual.until <= nowS ? "Set by hand, but that has ended" : (WHY[r.stock.why] ?? "")}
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
      {shown.length > SHOWN && <p className="py-5 text-[13px] text-[var(--color-muted)]">Showing {SHOWN} of {shown.length}. Search to find the rest. &ldquo;Select all&rdquo; takes all {shown.length}.</p>}
    </>
  );
}
