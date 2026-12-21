"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, Search } from "lucide-react";
import { money } from "@/lib/data";
import { fullName, type OrderStatus } from "./data";
import { Empty, OrderPill, PageHeader, Pill } from "./ui";

type Found = { id: string; first: string; last: string; email: string; phone: string };
type Row = {
  order: string;
  member: string | null;
  placed_at: number | null;
  status: OrderStatus;
  driver: string | null;
  address_line: string;
  total: number;
  report: {
    number: string;
    outcome: "delivered" | "returned";
    filed_at: number;
    agent: string | null;
    retail_value: number;
    charged: number;
    checks_passed: number;
    checks_total: number;
    intact: boolean;
  } | null;
};
type Result = { query: string; members: Found[]; trips: Row[] };

const when = (sec: number | null) =>
  sec ? new Date(sec * 1000).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" }) : "—";

/** Trip reports by member: search a username (or email, phone or name), list every delivery with its report. */
export function TripReports() {
  const params = useSearchParams();
  const router = useRouter();
  const q = (params.get("username") ?? "").trim();
  const [draft, setDraft] = useState(q);
  const [res, setRes] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setDraft(q), [q]);

  useEffect(() => {
    if (!q) {
      setRes(null);
      setError("");
      return;
    }
    let stop = false;
    setBusy(true);
    setError("");
    fetch(`/api/admin/trips?username=${encodeURIComponent(q)}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (stop) return;
        if (!r.ok) throw new Error(d.message || "Couldn't search trip reports.");
        setRes(d as Result);
      })
      .catch((e) => !stop && (setRes(null), setError(e.message || "Couldn't search trip reports.")))
      .finally(() => !stop && setBusy(false));
    return () => {
      stop = true;
    };
  }, [q]);

  const names = new Map((res?.members ?? []).map((m) => [m.id, m]));

  return (
    <>
      <PageHeader title="Trip reports" sub="Look up a member's delivery trip reports by username, email, phone or name." />

      <form
        role="search"
        className="mb-10 flex max-w-[560px] gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const v = draft.trim();
          router.replace(v ? `/admin/trips?username=${encodeURIComponent(v)}` : "/admin/trips", { scroll: false });
        }}
      >
        <label htmlFor="trip-q" className="sr-only">Username</label>
        <input
          id="trip-q"
          className="field flex-1"
          placeholder="Username, e.g. savir"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-sm shrink-0" disabled={busy}>
          <Search size={14} aria-hidden />
          <span className="ml-2">{busy ? "Searching…" : "Search"}</span>
        </button>
      </form>

      {error && <p className="mb-6 text-[14px] text-[var(--color-clay)]" role="alert">{error}</p>}

      {!q && <Empty>Enter a member&rsquo;s username to see their trip reports.</Empty>}

      {q && res && res.members.length === 0 && <Empty>No member matches &ldquo;{res.query}&rdquo;.</Empty>}

      {q && res && res.members.length > 0 && (
        <>
          <p className="mb-4 text-[14px] text-[var(--color-muted)]">
            {res.members.map((m, i) => (
              <span key={m.id}>
                {i > 0 && ", "}
                <Link className="text-[var(--color-ink)] hover:underline" href={`/admin/clients?c=${m.id}`}>
                  {fullName(m)}
                </Link>{" "}
                <span className="tnum">@{m.id}</span>
              </span>
            ))}
            {" · "}
            {res.trips.length} {res.trips.length === 1 ? "delivery" : "deliveries"}
          </p>

          {res.trips.length === 0 ? (
            <Empty>No deliveries for this member yet.</Empty>
          ) : (
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[760px] text-[14px]">
                <thead className="border-y border-[var(--color-hairline-strong)] text-left">
                  <tr className="label-caps text-[10.5px] text-[var(--color-muted)]">
                    <th className="py-2.5 pr-4 font-medium">Report</th>
                    <th className="py-2.5 pr-4 font-medium">Order</th>
                    {res.members.length > 1 && <th className="py-2.5 pr-4 font-medium">Member</th>}
                    <th className="py-2.5 pr-4 font-medium">Placed</th>
                    <th className="py-2.5 pr-4 font-medium">Driver</th>
                    <th className="py-2.5 pr-4 font-medium">Outcome</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Checks</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Charged</th>
                    <th className="py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {res.trips.map((t) => {
                    const r = t.report;
                    const m = t.member ? names.get(t.member) : undefined;
                    return (
                      <tr key={t.order} className="border-b border-[var(--color-hairline)] align-top">
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">
                          {r ? r.number : <span className="text-[var(--color-muted)]">{t.status === "canceled" ? "No trip" : t.status === "delivered" ? "Not on file" : "Not filed yet"}</span>}
                          {r && <div className="text-[12px] text-[var(--color-muted)]">Filed {when(r.filed_at)}</div>}
                        </td>
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">{t.order}</td>
                        {res.members.length > 1 && <td className="py-3.5 pr-4">{m ? fullName(m) : "—"}</td>}
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">{when(t.placed_at)}</td>
                        <td className="py-3.5 pr-4">{r?.agent || t.driver || "—"}</td>
                        <td className="py-3.5 pr-4">
                          {r ? (
                            <div className="flex flex-wrap gap-1.5">
                              <Pill tone={r.outcome === "delivered" ? "good" : "bad"}>{r.outcome === "delivered" ? "Delivered" : "Returned"}</Pill>
                              {!r.intact && <Pill tone="bad">Record altered</Pill>}
                            </div>
                          ) : (
                            <OrderPill s={t.status} />
                          )}
                        </td>
                        <td className="tnum py-3.5 pr-4 text-right whitespace-nowrap">
                          {r ? (
                            <span className={r.checks_passed < r.checks_total ? "text-[var(--color-clay)]" : ""}>
                              {r.checks_passed}/{r.checks_total}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="tnum py-3.5 pr-4 text-right">{money(r ? r.charged : t.total)}</td>
                        <td className="py-3.5 text-right">
                          <Link
                            href={`/orders/${encodeURIComponent(t.order)}/trip`}
                            target="_blank"
                            className="inline-flex items-center gap-1 text-[13px] whitespace-nowrap hover:underline"
                          >
                            Open report <ArrowUpRight size={13} aria-hidden />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
