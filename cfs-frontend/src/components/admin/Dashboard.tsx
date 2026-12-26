"use client";

import Link from "next/link";
import { ArrowRight, Headset, MessageCircle, Monitor, Package, PhoneMissed, Truck } from "lucide-react";
import { money } from "@/lib/data";
import { ACTIVE, SOURCE_LABEL, ago, cartTotal, eventText, fullName, isToday, itemCount, needsFollowUp, useAdmin, type OrderStatus } from "./data";
import { FindCart } from "./FindCart";
import { Avatar, Empty, ORDER_LABEL, PageHeader, Panel, VIA } from "./ui";

const PIPELINE: OrderStatus[] = ["confirmed", "packed", "out", "delivered"];

export function Dashboard() {
  const { data, now, member } = useAdmin();
  if (!data) return null;
  const { members, calls, orders } = data;

  const openCarts = members.filter((m) => m.cart.lines.length);
  const cartValue = openCarts.reduce((s, m) => s + cartTotal(m.cart.lines), 0);
  const followUps = calls.filter(needsFollowUp);
  const today = orders.filter((o) => isToday(o.placed_at) && o.status !== "canceled");
  const active = orders.filter((o) => ACTIVE.has(o.status));
  const sales = today.reduce((s, o) => s + o.total, 0);
  const stage = (s: OrderStatus) => (s === "delivered" ? today : orders).filter((o) => o.status === s).length;

  // what needs a person now: missed calls first, then deliveries waiting on the team
  const attention = [
    ...followUps.map((c) => ({
      key: `c${c.id}`,
      at: c.at,
      Icon: PhoneMissed,
      tone: "text-[var(--color-clay)] bg-[var(--color-clay)]/10",
      title: `${member(c.member) ? fullName(member(c.member)!) : c.phone || "Unknown caller"} needs a call back`,
      note: `${VIA[c.via]} · ${c.status === "unanswered" ? "didn’t pick up" : c.status === "failed" ? "call failed" : "nobody answered"}`,
      href: "/admin/calls",
    })),
    ...orders
      .filter((o) => o.status === "confirmed" || (o.status === "packed" && !o.driver))
      .map((o) => ({
        key: `o${o.id}`,
        at: o.placed_at,
        Icon: o.status === "confirmed" ? Package : Truck,
        tone: "text-[var(--color-copper)] bg-[var(--color-copper)]/10",
        title: o.status === "confirmed" ? `Pack order ${o.id}` : `Assign a driver to ${o.id}`,
        note: `${member(o.member) ? fullName(member(o.member)!) : "Member"} · ${o.day} ${o.slot}`,
        href: "/admin/deliveries",
      })),
  ];

  // everything that happened, newest first: cart changes, orders and calls
  const feed = [
    ...members.flatMap((m) =>
      m.cart.events
        .filter((e) => e.kind !== "sync" && e.kind !== "reset")
        .map((e) => ({ key: `e${m.id}${e.v}`, at: e.at, who: m, text: eventText(e), how: SOURCE_LABEL[e.source] ?? e.source, source: e.source })),
    ),
    ...calls.map((c) => ({
      key: `c${c.id}`,
      at: c.at,
      who: member(c.member),
      text: c.via === "callback" ? "was called back" : c.via === "inbound" ? "called Val" : "asked to speak to someone",
      how: c.status === "connected" ? "connected" : c.status === "answered" ? "waiting for us" : c.status === "unanswered" ? "didn’t pick up" : c.status,
      source: "call",
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 14);

  const hour = new Date(now).getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <>
      <PageHeader
        title={greeting}
        sub={new Date(now).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) + " · Phoenix"}
      />

      <FindCart />

      {/* headline numbers */}
      <dl className="grid grid-cols-2 border-y border-[var(--color-hairline-strong)] lg:grid-cols-4">
        <Stat label="Sales today" value={money(sales)} note={`${today.length} order${today.length === 1 ? "" : "s"}`} href="/admin/deliveries" />
        <Stat label="Out for delivery" value={String(stage("out"))} note={`${active.length} active in all`} href="/admin/deliveries" />
        <Stat
          label="Calls to follow up"
          value={String(followUps.length)}
          note={followUps.length ? "Waiting on the team" : "All caught up"}
          alert={followUps.length > 0}
          href="/admin/calls"
        />
        <Stat label="Open carts" value={String(openCarts.length)} note={`${money(cartValue)} waiting to check out`} href="/admin/clients" />
      </dl>

      <div className="mt-12 grid gap-12 xl:grid-cols-[1.15fr_1fr]">
        <div className="min-w-0 space-y-12">
          <Panel title="Needs attention" action={<span className="tnum text-[13px] text-[var(--color-muted)]">{attention.length}</span>}>
            {attention.length === 0 ? (
              <Empty>Nothing waiting. Every call got through and every order is moving.</Empty>
            ) : (
              <ul>
                {attention.slice(0, 8).map((a) => (
                  <li key={a.key}>
                    <Link href={a.href} className="group flex items-center gap-4 border-b border-[var(--color-hairline)] py-3.5 transition-colors hover:bg-[var(--color-ink)]/[0.025]">
                      <span className={`grid size-9 shrink-0 place-items-center rounded-full ${a.tone}`}>
                        <a.Icon size={15} strokeWidth={1.7} aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-medium">{a.title}</span>
                        <span className="block truncate text-[13px] text-[var(--color-muted)]">{a.note}</span>
                      </span>
                      <time className="shrink-0 text-[12px] text-[var(--color-muted)]">{ago(a.at, now)}</time>
                      <ArrowRight size={15} className="shrink-0 text-[var(--color-muted)] transition-transform group-hover:translate-x-0.5" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Delivery pipeline" action={<Link href="/admin/deliveries" className="btn-text text-[13px]">Open board</Link>}>
            <ol className="mt-5 grid grid-cols-4 gap-2">
              {PIPELINE.map((s, i) => {
                const n = stage(s);
                return (
                  <li key={s}>
                    <div className={`h-1 ${n ? "bg-[var(--color-ink)]" : "bg-[var(--color-hairline-strong)]"}`} style={{ opacity: n ? 1 - i * 0.18 : 1 }} />
                    <p className="display tnum mt-3 text-[34px] leading-none">{n}</p>
                    <p className="mt-1.5 text-[13px] text-[var(--color-muted)]">
                      {ORDER_LABEL[s]}
                      {s === "delivered" && " today"}
                    </p>
                  </li>
                );
              })}
            </ol>
          </Panel>

          <Panel title="Clients" action={<Link href="/admin/clients" className="btn-text text-[13px]">All clients</Link>}>
            <ul className="grid gap-px sm:grid-cols-3">
              {members.map((m) => (
                <li key={m.id}>
                  <Link href={`/admin/clients?c=${m.id}`} className="flex items-center gap-3 border-b border-[var(--color-hairline)] py-4 pr-3 transition-colors hover:bg-[var(--color-ink)]/[0.025]">
                    <Avatar m={m} size={38} />
                    <span className="min-w-0">
                      <span className="block text-[15px] font-medium">{fullName(m)}</span>
                      <span className="tnum block truncate text-[12.5px] text-[var(--color-muted)]">
                        {itemCount(m.cart.lines) ? `${itemCount(m.cart.lines)} in cart · ${money(cartTotal(m.cart.lines))}` : "Cart empty"}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        <Panel title="Live activity" action={<span className="text-[12px] text-[var(--color-muted)]">Across all clients</span>}>
          {feed.length === 0 ? (
            <Empty>No activity yet. Cart changes, texts and calls show up here as they happen.</Empty>
          ) : (
            <ol>
              {feed.map((f) => {
                const Icon = f.source === "sms" ? MessageCircle : f.source === "admin" ? Headset : f.source === "call" ? PhoneMissed : Monitor;
                const fresh = now / 1000 - f.at < 10;
                return (
                  <li key={f.key} className={`flex items-start gap-3 border-b border-[var(--color-hairline)] py-3 ${fresh ? "animate-[fade-up_400ms_var(--ease-out)_both]" : ""}`}>
                    <Icon size={15} strokeWidth={1.6} className="mt-1 shrink-0 text-[var(--color-muted)]" aria-hidden />
                    <p className="min-w-0 flex-1 text-[14px] leading-snug">
                      <span className="font-medium">{f.who ? fullName(f.who) : "Someone"}</span> {f.text}
                      <span className="block text-[12px] text-[var(--color-muted)]">{f.how}</span>
                    </p>
                    <time className="flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--color-muted)]">
                      {fresh && <span className="size-1.5 rounded-full bg-[var(--color-sage)]" aria-hidden />}
                      {ago(f.at, now)}
                    </time>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>
      </div>
    </>
  );
}

function Stat({ label, value, note, href, alert = false }: { label: string; value: string; note: string; href: string; alert?: boolean }) {
  return (
    <Link href={href} className="group border-[var(--color-hairline)] px-1 py-6 transition-colors hover:bg-[var(--color-ink)]/[0.025] max-lg:odd:border-r lg:border-r lg:px-6 lg:first:pl-1 lg:last:border-r-0">
      <dt className="label-caps flex items-center gap-2 text-[10.5px] text-[var(--color-muted)]">
        {alert && <span className="size-1.5 rounded-full bg-[var(--color-clay)]" aria-hidden />}
        {label}
      </dt>
      <dd className={`display tnum mt-3 text-[44px] leading-none ${alert ? "text-[var(--color-clay)]" : ""}`}>{value}</dd>
      <dd className="mt-2 text-[13px] text-[var(--color-muted)]">{note}</dd>
    </Link>
  );
}
