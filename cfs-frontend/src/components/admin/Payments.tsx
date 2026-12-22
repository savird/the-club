"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Download, PhoneCall, RotateCcw, ShieldCheck, ShieldAlert } from "lucide-react";
import { money } from "@/lib/data";
import { Empty, PageHeader, Panel, Pill } from "./ui";

type Channel = "web" | "text" | "phone" | "team" | "autopay";
type Status = "pending" | "settled" | "returned";
type Payment = {
  id: string;
  order: string;
  member: string | null;
  member_name: string;
  channel: Channel;
  method: string;
  account: string;
  amount: number;
  status: Status;
  return_code?: string;
  created_at: number;
  settled_at?: number;
  trace: string;
};
type Awaiting = { order: string; member: string | null; member_name: string; total: number; placed_at: number; enrolled?: boolean };
type Postback = { at: number; event: string; payment: string; order: string; signature_ok: boolean };
type Data = {
  payments: Payment[];
  totals: { collected_today: number; pending: number; settled: number; returned: number; count: number };
  awaiting: Awaiting[];
  postbacks: Postback[];
};

const CHANNEL: Record<Channel, string> = { web: "Web", text: "Text", phone: "Phone", team: "Team", autopay: "Auto-pay" };
const STATUS_TONE: Record<Status, "warn" | "good" | "bad"> = { pending: "warn", settled: "good", returned: "bad" };
const STATUS_LABEL: Record<Status, string> = { pending: "Pending", settled: "Settled", returned: "Returned" };
const EVENT: Record<string, string> = {
  "payment.authorized": "Authorized",
  "payment.settled": "Settled",
  "payment.returned": "Returned",
};

const time = (sec?: number | null) =>
  sec
    ? new Date(sec * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" })
    : "—";
/** Today in Arizona as YYYY-MM-DD (en-CA formats dates that way). */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Phoenix" });

/** eZePay (pay-by-bank / ACH) in test mode: what's been collected, what's waiting, and the postbacks behind it. */
export function Payments() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/payments", { cache: "no-store" }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok) return setError(d?.message || "Couldn't load payments.");
    setError("");
    setData(d as Data);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function act(key: string, url: string, body: object) {
    setBusy(key);
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    if (!r?.ok) return setError(d?.message || "That didn't go through. Try again.");
    await load();
  }

  const t = data?.totals;
  const kpis = [
    { label: "Collected today", value: t ? money(t.collected_today) : "—" },
    { label: "Pending ACH", value: t ? money(t.pending) : "—" },
    { label: "Settled", value: t ? money(t.settled) : "—" },
    { label: "Returns", value: t ? money(t.returned) : "—", bad: !!t?.returned },
  ];

  return (
    <>
      <PageHeader
        title="Payments"
        sub={
          <>
            Pay-by-bank through eZePay. <span className="label-caps ml-1 rounded-full bg-[var(--color-copper)]/10 px-2 py-[2px] text-[10.5px] text-[var(--color-copper)]">eZePay · test mode</span>
          </>
        }
      >
        <a className="btn btn-sm" href={`/api/admin/payments/reconciliation?date=${today()}`} download>
          <Download size={14} aria-hidden />
          <span className="ml-2">Download reconciliation file</span>
        </a>
      </PageHeader>

      {error && <p className="mb-6 text-[14px] text-[var(--color-clay)]" role="alert">{error}</p>}

      <dl className="mb-12 grid grid-cols-2 border-y border-[var(--color-hairline-strong)] lg:grid-cols-4">
        {kpis.map((k, i) => (
          <div key={k.label} className={`px-4 py-5 ${i % 2 ? "border-l" : ""} ${i >= 2 ? "border-t lg:border-t-0" : ""} ${i === 2 ? "lg:border-l" : ""} border-[var(--color-hairline)]`}>
            <dt className="label-caps text-[10.5px] text-[var(--color-muted)]">{k.label}</dt>
            <dd className={`num mt-2 text-[32px] leading-none ${k.bad ? "text-[var(--color-clay)]" : ""}`}>{k.value}</dd>
          </div>
        ))}
      </dl>

      {!data ? (
        <p className="text-[var(--color-muted)]">{error ? "" : "Loading…"}</p>
      ) : (
        <div className="space-y-14">
          <Panel title="Awaiting payment" action={<span className="tnum text-[13px] text-[var(--color-muted)]">{data.awaiting.length}</span>}>
            {data.awaiting.length === 0 ? (
              <Empty>Every order is paid.</Empty>
            ) : (
              <ul>
                {data.awaiting.map((a) => (
                  <li key={a.order} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-hairline)] py-3.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-medium">
                        {a.member ? <Link className="hover:underline" href={`/admin/clients?c=${a.member}`}>{a.member_name}</Link> : a.member_name}
                        <Link className="tnum ml-2 text-[13px] font-normal text-[var(--color-muted)] hover:underline" href={`/orders/${encodeURIComponent(a.order)}`}>
                          {a.order}
                        </Link>
                      </p>
                      <p className="text-[13px] text-[var(--color-muted)]">Placed {time(a.placed_at)}</p>
                    </div>
                    <span className="tnum text-[15px]">{money(a.total)}</span>
                    {a.enrolled === false ? (
                      <span className="text-[13px] text-[var(--color-muted)]">No bank on file · pay link only</span>
                    ) : (
                    <button
                      className="btn btn-sm btn-primary h-8 px-3"
                      disabled={busy === `phone:${a.order}`}
                      onClick={() => act(`phone:${a.order}`, "/api/admin/payments/phone", { order_id: a.order })}
                    >
                      <PhoneCall size={14} aria-hidden />
                      <span className="ml-2">{busy === `phone:${a.order}` ? "Taking payment…" : "Take phone payment"}</span>
                    </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Payments" action={<span className="tnum text-[13px] text-[var(--color-muted)]">{data.totals.count}</span>}>
            {data.payments.length === 0 ? (
              <Empty>No payments yet.</Empty>
            ) : (
              <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[980px] text-[14px]">
                  <thead className="border-b border-[var(--color-hairline-strong)] text-left">
                    <tr className="label-caps text-[10.5px] text-[var(--color-muted)]">
                      <th className="py-2.5 pr-4 font-medium">Payment</th>
                      <th className="py-2.5 pr-4 font-medium">Order</th>
                      <th className="py-2.5 pr-4 font-medium">Member</th>
                      <th className="py-2.5 pr-4 font-medium">Channel</th>
                      <th className="py-2.5 pr-4 font-medium">ACH</th>
                      <th className="py-2.5 pr-4 text-right font-medium">Amount</th>
                      <th className="py-2.5 pr-4 font-medium">Status</th>
                      <th className="py-2.5 pr-4 font-medium">Time (AZ)</th>
                      <th className="py-2.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {data.payments.map((p) => (
                      <tr key={p.id} className="border-b border-[var(--color-hairline)] align-top">
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">
                          {p.id}
                          <div className="text-[12px] text-[var(--color-muted)]">Trace {p.trace}</div>
                        </td>
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">
                          <Link className="hover:underline" href={`/orders/${encodeURIComponent(p.order)}`}>{p.order}</Link>
                        </td>
                        <td className="py-3.5 pr-4">
                          {p.member ? <Link className="hover:underline" href={`/admin/clients?c=${p.member}`}>{p.member_name}</Link> : p.member_name}
                        </td>
                        <td className="py-3.5 pr-4"><Pill tone="info">{CHANNEL[p.channel] ?? p.channel}</Pill></td>
                        <td className="py-3.5 pr-4 whitespace-nowrap">
                          {p.method}
                          <div className="text-[12px] text-[var(--color-muted)]">{p.account}</div>
                        </td>
                        <td className="tnum py-3.5 pr-4 text-right">{money(p.amount)}</td>
                        <td className="py-3.5 pr-4">
                          <Pill tone={STATUS_TONE[p.status]}>
                            {STATUS_LABEL[p.status]}
                            {p.status === "returned" && p.return_code && ` · ${p.return_code}`}
                          </Pill>
                        </td>
                        <td className="tnum py-3.5 pr-4 whitespace-nowrap">
                          {time(p.created_at)}
                          {p.settled_at && <div className="text-[12px] text-[var(--color-muted)]">Settled {time(p.settled_at)}</div>}
                        </td>
                        <td className="py-3.5 text-right whitespace-nowrap">
                          {p.status === "pending" && (
                            <span className="inline-flex gap-3">
                              <button className="btn-text inline-flex items-center gap-1 text-[13px]" disabled={!!busy} onClick={() => act(`s:${p.id}`, `/api/admin/payments/${encodeURIComponent(p.id)}`, { action: "settle" })}>
                                <Check size={13} aria-hidden /> Mark settled
                              </button>
                              <button className="btn-text inline-flex items-center gap-1 text-[13px] text-[var(--color-clay)]" disabled={!!busy} onClick={() => act(`r:${p.id}`, `/api/admin/payments/${encodeURIComponent(p.id)}`, { action: "return", code: "R01" })}>
                                <RotateCcw size={13} aria-hidden /> Simulate return (R01)
                              </button>
                            </span>
                          )}
                          {p.status === "settled" && (
                            <button className="btn-text inline-flex items-center gap-1 text-[13px] text-[var(--color-clay)]" disabled={!!busy} onClick={() => act(`r:${p.id}`, `/api/admin/payments/${encodeURIComponent(p.id)}`, { action: "return", code: "R01" })}>
                              <RotateCcw size={13} aria-hidden /> Simulate return (R01)
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Real-time postbacks" action={<span className="text-[13px] text-[var(--color-muted)]">Signed webhooks from eZePay</span>}>
            {data.postbacks.length === 0 ? (
              <Empty>No postbacks yet.</Empty>
            ) : (
              <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[640px] text-[14px]">
                  <thead className="border-b border-[var(--color-hairline-strong)] text-left">
                    <tr className="label-caps text-[10.5px] text-[var(--color-muted)]">
                      <th className="py-2.5 pr-4 font-medium">Time (AZ)</th>
                      <th className="py-2.5 pr-4 font-medium">Event</th>
                      <th className="py-2.5 pr-4 font-medium">Payment</th>
                      <th className="py-2.5 pr-4 font-medium">Order</th>
                      <th className="py-2.5 font-medium">Signature</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.postbacks.map((b, i) => (
                      <tr key={`${b.payment}-${b.event}-${b.at}-${i}`} className="border-b border-[var(--color-hairline)]">
                        <td className="tnum py-3 pr-4 whitespace-nowrap">{time(b.at)}</td>
                        <td className="py-3 pr-4">
                          <code className="text-[12.5px]">{b.event}</code>
                          <span className="ml-2 text-[12px] text-[var(--color-muted)]">{EVENT[b.event] ?? ""}</span>
                        </td>
                        <td className="tnum py-3 pr-4 whitespace-nowrap">{b.payment}</td>
                        <td className="tnum py-3 pr-4 whitespace-nowrap">{b.order}</td>
                        <td className="py-3">
                          {b.signature_ok ? (
                            <span className="inline-flex items-center gap-1 text-[13px] text-[var(--color-sage)]"><ShieldCheck size={14} aria-hidden /> Verified</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[13px] text-[var(--color-clay)]"><ShieldAlert size={14} aria-hidden /> Failed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}
    </>
  );
}
