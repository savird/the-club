"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Headset, MapPin, MessageCircle, MessageSquareOff, Monitor, Package, Truck, X } from "lucide-react";
import { byId, money } from "@/lib/data";
import { ago, fullName, isToday, itemCount, useAdmin, type Order, type OrderStatus } from "./data";
import { Avatar, Empty, ORDER_LABEL, PageHeader } from "./ui";

const COLUMNS: { s: OrderStatus; hint: string }[] = [
  { s: "confirmed", hint: "Placed, waiting to be packed" },
  { s: "packed", hint: "Packed, needs a driver" },
  { s: "out", hint: "On the road" },
  { s: "delivered", hint: "Handed over, ID checked" },
];
const NEXT: Partial<Record<OrderStatus, { to: OrderStatus; label: string; Icon: typeof Check }>> = {
  confirmed: { to: "packed", label: "Mark packed", Icon: Package },
  packed: { to: "out", label: "Start delivery", Icon: Truck },
  out: { to: "delivered", label: "Mark delivered", Icon: Check },
};

const STEP_TEXT: Partial<Record<OrderStatus | "route", string>> = {
  route: "their delivery time",
  packed: "packed",
  out: "out for delivery",
  delivered: "delivered",
  canceled: "canceled",
};

export function Deliveries() {
  const { data } = useAdmin();
  const [showOld, setShowOld] = useState(false);
  const [notify, setNotify] = useState(true); // Val texts the member at each step
  if (!data) return null;
  // the board: everything still moving, plus today's deliveries; older ones on request
  const board = data.orders.filter((o) => o.status !== "canceled" && (o.status !== "delivered" || showOld || isToday(o.updated)));
  const canceled = data.orders.filter((o) => o.status === "canceled" && isToday(o.updated));

  return (
    <>
      <PageHeader
        title="Deliveries"
        sub="Orders from the website and by text. Move them along and the member’s tracking page follows within seconds. Val texts the member when it’s out for delivery, delivered or canceled."
      >
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--color-muted)]">
          <input type="checkbox" className="accent-[var(--color-ink)]" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Text members updates
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--color-muted)]">
          <input type="checkbox" className="accent-[var(--color-ink)]" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} />
          Show earlier deliveries
        </label>
      </PageHeader>

      {data.orders.length === 0 ? (
        <Empty>
          No orders yet. When a member checks out on the website, or asks Val by text to place an order, it lands here as
          Confirmed.
        </Empty>
      ) : (
        <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0">
          <div className="grid min-w-[980px] grid-cols-4 gap-4">
            {COLUMNS.map(({ s, hint }) => {
              const col = board.filter((o) => o.status === s).sort((a, b) => a.placed_at - b.placed_at);
              return (
                <section key={s} aria-label={ORDER_LABEL[s]} className="flex min-h-[320px] flex-col bg-[var(--color-plate)]/45 p-3">
                  <header className="flex items-baseline justify-between px-1 pt-1 pb-3">
                    <div>
                      <h2 className="text-[14px] font-medium">{ORDER_LABEL[s]}</h2>
                      <p className="text-[12px] text-[var(--color-muted)]">{hint}</p>
                    </div>
                    <span className="display tnum text-[26px] leading-none">{col.length}</span>
                  </header>
                  <ul className="flex flex-col gap-3">
                    {col.map((o) => (
                      <OrderCard key={o.id} o={o} notify={notify} />
                    ))}
                  </ul>
                  {col.length === 0 && <p className="px-1 py-6 text-center text-[13px] text-[var(--color-faint)]">Nothing here</p>}
                </section>
              );
            })}
          </div>
        </div>
      )}

      {canceled.length > 0 && (
        <p className="mt-6 text-[13px] text-[var(--color-muted)]">
          Canceled today: {canceled.map((o) => o.id).join(", ")}
        </p>
      )}
    </>
  );
}

function OrderCard({ o, notify }: { o: Order; notify: boolean }) {
  const { data, now, member, updateOrder } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const m = member(o.member);
  const next = NEXT[o.status];
  const gone = !!o.driver && !data?.drivers.some((d) => d.id === o.driver!.id); // disabled or deleted since
  const needsDriver = next?.to === "out" && (!o.driver || gone);
  const items = o.lines.map((l) => `${l.qty > 1 ? `${l.qty} × ` : ""}${byId(l.id)?.name ?? l.id}`);
  const fresh = now / 1000 - o.updated < 8;

  const lastText = o.texts?.at(-1);
  const act = async (change: { status?: OrderStatus; driver?: string | null }) => {
    setBusy(true);
    setError((await updateOrder(o.id, change.status ? { ...change, notify } : change)) ?? "");
    setBusy(false);
  };

  return (
    <li
      className={`border bg-[var(--color-raised)] p-4 shadow-[0_1px_0_rgb(17_17_17/0.04)] transition-[opacity,border-color] ${
        fresh ? "border-[var(--color-ink)]/40" : "border-[var(--color-hairline)]"
      } ${busy ? "opacity-60" : ""}`}
    >
      <div className="flex items-start gap-3">
        {m ? <Avatar m={m} size={34} /> : <span className="size-[34px] shrink-0 rounded-full bg-[var(--color-plate)]" aria-hidden />}
        <div className="min-w-0 flex-1">
          <p className="text-[14px] leading-tight font-medium">
            {m ? (
              <Link href={`/admin/clients?c=${m.id}`} className="hover:underline">
                {fullName(m)}
              </Link>
            ) : (
              "Member"
            )}
          </p>
          <p className="tnum mt-1 flex items-center gap-1.5 truncate text-[12px] whitespace-nowrap text-[var(--color-muted)]">
            {o.source === "sms" ? (
              <MessageCircle size={11} className="shrink-0" aria-label="Ordered by text" />
            ) : o.source === "admin" ? (
              <Headset size={11} className="shrink-0" aria-label="Placed by the Val team" />
            ) : (
              <Monitor size={11} className="shrink-0" aria-label="Ordered on the website" />
            )}
            <span className="truncate">{o.id}</span>
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="tnum text-[14px]">{money(o.total)}</p>
          <p className="mt-1 text-[11.5px] whitespace-nowrap text-[var(--color-faint)]">{ago(o.placed_at, now)}</p>
        </div>
      </div>

      <p className="mt-3 text-[13px] font-medium">
        {o.day} · {o.slot || "next window"}
      </p>
      <p className="mt-1 flex items-start gap-1.5 text-[12.5px] text-[var(--color-muted)]">
        <MapPin size={12} className="mt-0.5 shrink-0" aria-hidden />
        <span className="line-clamp-2">
          {o.address_label ? `${o.address_label} · ` : ""}
          {o.address_line || "Address on file"}
        </span>
      </p>
      <p className="mt-2 line-clamp-2 text-[12.5px]" title={items.join(", ")}>
        <span className="tnum text-[var(--color-muted)]">{itemCount(o.lines)} item{itemCount(o.lines) === 1 ? "" : "s"}: </span>
        {items.join(", ")}
      </p>

      {o.status !== "confirmed" && o.status !== "delivered" && (
        <div className="mt-3">
          <label className="sr-only" htmlFor={`drv-${o.id}`}>Driver for {o.id}</label>
          <select
            id={`drv-${o.id}`}
            className="field h-9 py-0 text-[13px]"
            value={o.driver?.id ?? ""}
            disabled={busy}
            onChange={(e) => act({ driver: e.target.value || null })}
          >
            <option value="">{data?.drivers.length ? "Assign a driver…" : "No drivers yet. Add one under Drivers"}</option>
            {gone && <option value={o.driver!.id} disabled>{o.driver!.name} (not driving now)</option>}
            {data?.drivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          {o.driver && (
            <p className="mt-1.5 text-[12px] text-[var(--color-muted)]">
              {o.driver.vehicle} · <span className="tnum">{o.driver.plate}</span>
            </p>
          )}
        </div>
      )}
      {o.status === "delivered" && o.driver && <p className="mt-3 text-[12.5px] text-[var(--color-muted)]">Delivered by {o.driver.name}</p>}
      {o.rating && (
        <p className="mt-1.5 text-[12.5px]">
          <span className="tnum">Driver rated {o.rating.stars} of 5</span>
          {o.rating.comment && <span className="block text-[var(--color-muted)]">“{o.rating.comment}”</span>}
        </p>
      )}

      {next && (
        <div className="mt-3 flex items-center gap-2">
          <button
            className="btn btn-sm btn-primary h-9 min-w-0 flex-1 px-3"
            disabled={busy || needsDriver}
            title={needsDriver ? "Assign a driver first" : undefined}
            onClick={() => act({ status: next.to })}
          >
            <next.Icon size={14} strokeWidth={1.8} aria-hidden /> {needsDriver ? "Assign a driver first" : next.label}
          </button>
          <button
            className="icon-btn p-2 text-[var(--color-muted)]"
            aria-label={`Cancel ${o.id}`}
            title="Cancel order"
            disabled={busy}
            onClick={() => confirm(`Cancel order ${o.id}? The member’s tracking page will say it was canceled${notify ? ", and Val will text them" : ""}.`) && act({ status: "canceled" })}
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}
      {lastText && (
        <p
          className={`mt-2.5 flex items-start gap-1.5 text-[12px] ${lastText.sent ? "text-[var(--color-muted)]" : "text-[var(--color-clay)]"}`}
          title={lastText.sent ? lastText.text : lastText.reason}
        >
          {lastText.sent ? <MessageCircle size={12} className="mt-0.5 shrink-0" aria-hidden /> : <MessageSquareOff size={12} className="mt-0.5 shrink-0" aria-hidden />}
          <span>
            {lastText.sent
              ? `Texted ${m?.first ?? "the member"}: ${STEP_TEXT[lastText.status] ?? lastText.status} · ${ago(lastText.at, now)}`
              : `Text not sent (${STEP_TEXT[lastText.status] ?? lastText.status}): ${lastText.reason ?? "unknown error"}`}
          </span>
        </p>
      )}
      {o.onfleet?.error && <p className="mt-2 text-[12px] text-[var(--color-clay)]">Onfleet: {o.onfleet.error}</p>}
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-[var(--color-clay)]">
          {error}
        </p>
      )}
    </li>
  );
}
