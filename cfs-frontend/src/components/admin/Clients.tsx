"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Headset, Lock, MessageCircle, Minus, Monitor, PhoneCall, PhoneMissed, Plus, Search, Trash2, X } from "lucide-react";
import { ADDRESSES, DELIVERY_SLOTS, PRODUCTS, TAX_RATE, byId, money, unitPrice } from "@/lib/data";
import { ProductArt } from "@/components/ProductArt";
import { SOURCE_LABEL, ago, cartTotal, eventText, fullName, itemCount, needsFollowUp, useAdmin, type Member } from "./data";
import { Avatar, CallRow, Empty, OrderPill, PageHeader, Panel } from "./ui";

export function Clients() {
  const { data, now } = useAdmin();
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState("");
  if (!data) return null;
  const { members, calls } = data;
  const shown = members.filter((m) => `${fullName(m)} ${m.email} ${m.phone}`.toLowerCase().includes(q.trim().toLowerCase()));
  const current = members.find((m) => m.id === params.get("c")) ?? members[0];

  return (
    <>
      <PageHeader title="Clients" sub={`${members.length} members · carts update live as they shop, text Val or you change them`} />
      <div className="grid gap-10 lg:grid-cols-[280px_1fr] lg:gap-12">
        <aside aria-label="Client list">
          <label htmlFor="client-q" className="sr-only">Find a client</label>
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--color-muted)]" aria-hidden />
            <input id="client-q" className="field pl-9" placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <ul className="mt-4 border-t border-[var(--color-hairline)]">
            {shown.map((m) => {
              const last = m.cart.events.at(-1);
              const fresh = last && now / 1000 - last.at < 10 && last.source !== "admin";
              const owed = calls.filter((c) => c.member === m.id && needsFollowUp(c)).length;
              const on = current?.id === m.id;
              return (
                <li key={m.id}>
                  <button
                    onClick={() => router.replace(`/admin/clients?c=${m.id}`, { scroll: false })}
                    aria-current={on}
                    className={`relative flex w-full items-center gap-3 border-b border-[var(--color-hairline)] px-3 py-3.5 text-left transition-colors ${
                      on ? "bg-[var(--color-plate)]" : "hover:bg-[var(--color-plate)]/50"
                    }`}
                  >
                    {on && <span className="absolute inset-y-0 left-0 w-0.5 bg-[var(--color-ink)]" aria-hidden />}
                    <Avatar m={m} size={38} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-[15px] font-medium">
                        {fullName(m)}
                        {fresh && <span className="size-1.5 animate-pulse rounded-full bg-[var(--color-sage)]" title="Cart just changed" />}
                      </span>
                      <span className="tnum block truncate text-[12.5px] text-[var(--color-muted)]">
                        {itemCount(m.cart.lines) ? `${itemCount(m.cart.lines)} in cart · ${money(cartTotal(m.cart.lines))}` : "Cart empty"}
                      </span>
                    </span>
                    {owed > 0 && (
                      <span className="tnum flex items-center gap-1 text-[12px] text-[var(--color-clay)]" title={`${owed} call${owed === 1 ? "" : "s"} to follow up`}>
                        <PhoneMissed size={13} aria-hidden /> {owed}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && <li className="py-6 text-[14px] text-[var(--color-muted)]">No client matches “{q}”.</li>}
          </ul>
        </aside>
        {current && <ClientDetail key={current.id} m={current} />}
      </div>
    </>
  );
}

function ClientDetail({ m }: { m: Member }) {
  const { data, now, changeCart, callBack } = useAdmin();
  const [busy, setBusy] = useState<string | null>(null);
  const [calling, setCalling] = useState(false);
  const calls = (data?.calls ?? []).filter((c) => c.member === m.id);
  const orders = (data?.orders ?? []).filter((o) => o.member === m.id);
  const events = [...m.cart.events].reverse().filter((e) => e.kind !== "sync" || e.source !== "web").slice(0, 10);
  const change = async (op: "add" | "set" | "remove", id: string, qty = 1) => {
    setBusy(id);
    await changeCart(m.id, op, id, qty);
    setBusy(null);
  };

  return (
    <section aria-label={`${fullName(m)}’s details`} className="min-w-0">
      <div className="flex flex-wrap items-center gap-5 border-b border-[var(--color-hairline-strong)] pb-6">
        <Avatar m={m} size={64} />
        <div className="min-w-0 flex-1">
          <h2 className="display text-[38px] leading-none">{fullName(m)}</h2>
          <p className="mt-2 text-[14px] text-[var(--color-muted)]">
            Member since {m.since} · {m.plan} · <span className="tnum">{m.phone}</span>
          </p>
        </div>
        <button
          className="btn btn-sm btn-outline"
          disabled={calling}
          onClick={async () => {
            setCalling(true);
            const err = await callBack(m.id);
            setCalling(false);
            if (err) alert(err);
          }}
        >
          <PhoneCall size={15} strokeWidth={1.6} aria-hidden /> {calling ? "Calling…" : "Call and connect"}
        </button>
      </div>

      <div className="mt-10 grid gap-12 2xl:grid-cols-[1.4fr_1fr]">
        <div className="min-w-0 space-y-12">
          <Panel
            title="Cart"
            action={
              <p className="tnum text-[14px] text-[var(--color-muted)]">
                {itemCount(m.cart.lines)} item{itemCount(m.cart.lines) === 1 ? "" : "s"} · <span className="text-[var(--color-ink)]">{money(cartTotal(m.cart.lines))}</span>
              </p>
            }
          >
            {m.cart.lines.length === 0 ? (
              <Empty>Nothing in the cart. Add something below and it appears on their screen right away.</Empty>
            ) : (
              <ul>
                {m.cart.lines.map((l) => {
                  const p = byId(l.id);
                  if (!p) return null;
                  return (
                    <li key={l.id} className={`flex items-center gap-4 border-b border-[var(--color-hairline)] py-3.5 transition-opacity ${busy === l.id ? "opacity-55" : ""}`}>
                      <span className="size-14 shrink-0 overflow-hidden bg-[var(--color-plate)]">
                        <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-[15px] leading-snug font-medium">{p.name}</p>
                        <p className="tnum mt-0.5 text-[13px] text-[var(--color-muted)]">
                          {p.brand} · {money(unitPrice(p, l.qty))} each
                        </p>
                      </div>
                      <div className="flex items-center border border-[var(--color-hairline-strong)]">
                        <button className="icon-btn p-2" aria-label={`One fewer ${p.name}`} onClick={() => change("set", l.id, l.qty - 1)} disabled={!!busy}>
                          <Minus size={14} aria-hidden />
                        </button>
                        <span className="tnum w-7 text-center text-[14px]" aria-live="polite">{l.qty}</span>
                        <button className="icon-btn p-2" aria-label={`One more ${p.name}`} onClick={() => change("add", l.id, 1)} disabled={!!busy}>
                          <Plus size={14} aria-hidden />
                        </button>
                      </div>
                      <span className="tnum hidden w-20 text-right text-[14px] sm:block">{money(unitPrice(p, l.qty) * l.qty)}</span>
                      <button className="icon-btn p-2 text-[var(--color-muted)]" aria-label={`Remove ${p.name}`} onClick={() => change("remove", l.id, 0)} disabled={!!busy}>
                        <Trash2 size={15} strokeWidth={1.6} aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <AddProduct onAdd={(id) => change("add", id, 1)} />
            {m.cart.lines.length > 0 && <CheckoutFor m={m} />}
          </Panel>

          <Panel
            title="Deliveries"
            action={
              <span className="flex gap-4">
                <Link href={`/admin/trips?username=${encodeURIComponent(m.id)}`} className="btn-text text-[13px]">Trip reports</Link>
                <Link href="/admin/deliveries" className="btn-text text-[13px]">Board</Link>
              </span>
            }
          >
            {orders.length === 0 ? (
              <Empty>No orders placed with Val yet.</Empty>
            ) : (
              <ul>
                {orders.slice(0, 6).map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--color-hairline)] py-3.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-medium">
                        {o.id} <span className="tnum font-normal text-[var(--color-muted)]">· {money(o.total)}</span>
                      </p>
                      <p className="text-[13px] text-[var(--color-muted)]">
                        {o.day} {o.slot} · {o.address_label || "Home"} · {o.driver ? o.driver.name : "no driver yet"}
                      </p>
                    </div>
                    <OrderPill s={o.status} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Recent activity">
            {events.length === 0 ? (
              <Empty>No cart activity yet.</Empty>
            ) : (
              <ol>
                {events.map((e) => {
                  const Icon = e.source === "sms" ? MessageCircle : e.source === "admin" ? Headset : Monitor;
                  return (
                    <li key={e.v} className="flex items-start gap-3 border-b border-[var(--color-hairline)] py-3">
                      <Icon size={15} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[var(--color-muted)]" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] first-letter:uppercase">{eventText(e)}</p>
                        <p className="text-[12px] text-[var(--color-muted)] first-letter:uppercase">{SOURCE_LABEL[e.source] ?? e.source}</p>
                      </div>
                      <time className="shrink-0 text-[12px] text-[var(--color-muted)]">{ago(e.at, now)}</time>
                    </li>
                  );
                })}
              </ol>
            )}
          </Panel>
        </div>

        <div className="grid min-w-0 content-start gap-12 md:grid-cols-2 2xl:grid-cols-1">
          <Panel title="Details">
            <dl className="text-[14px]">
              {(
                [
                  ["Email", m.email],
                  ["Mobile", m.phone],
                  ["Delivery", m.address],
                  ["Pays with", m.bank],
                  ["Likes", m.likes.join(" · ") || "None noted"],
                  ["Avoids", m.dislikes.join(" · ") || "None noted"],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="grid grid-cols-[92px_1fr] gap-3 border-b border-[var(--color-hairline)] py-3">
                  <dt className="text-[var(--color-muted)]">{k}</dt>
                  <dd className="tnum min-w-0 break-words">{v}</dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Panel title="Calls">
            {calls.length === 0 ? (
              <Empty>No calls yet.</Empty>
            ) : (
              <ul>
                {calls.slice(0, 6).map((c) => (
                  <CallRow key={c.id} c={c} showWho={false} />
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Past orders" className="md:col-span-2 2xl:col-span-1">
            <ul>
              {m.pastOrders.slice(0, 4).map((o) => (
                <li key={o.id} className="border-b border-[var(--color-hairline)] py-3 text-[14px]">
                  <div className="flex justify-between gap-3">
                    <span className="font-medium">{o.id}</span>
                    <span className="tnum text-[var(--color-muted)]">
                      {o.date} · {money(o.total)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[13px] text-[var(--color-muted)]">{o.items.join(", ")}</p>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </section>
  );
}

function AddProduct({ onAdd }: { onAdd: (id: string) => void }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return PRODUCTS.filter((p) => `${p.name} ${p.brand} ${p.category} ${p.format}`.toLowerCase().includes(t)).slice(0, 6);
  }, [q]);
  return (
    <div className="mt-4">
      <label htmlFor="add-product" className="sr-only">Add a product to this cart</label>
      <div className="relative">
        <Plus size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--color-muted)]" aria-hidden />
        <input
          id="add-product"
          ref={input}
          className="field pl-9"
          placeholder="Add a product: search flower, gummies, a brand…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
        {q && (
          <button className="icon-btn absolute top-1/2 right-2 -translate-y-1/2 p-1.5 text-[var(--color-muted)]" aria-label="Clear search" onClick={() => setQ("")}>
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      {q.trim() && (
        <ul className="border border-t-0 border-[var(--color-hairline-strong)] bg-[var(--color-raised)]">
          {hits.length === 0 && <li className="px-3 py-3 text-[14px] text-[var(--color-muted)]">No product matches “{q}”.</li>}
          {hits.map((p) => (
            <li key={p.id} className="flex items-center gap-3 border-b border-[var(--color-hairline)] px-3 py-2.5 last:border-b-0">
              <span className="size-10 shrink-0 overflow-hidden bg-[var(--color-plate)]">
                <ProductArt category={p.category} brand={p.brand} image={p.image} className="size-full" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px]">{p.name}</span>
                <span className="tnum block text-[12px] text-[var(--color-muted)]">
                  {p.brand} · {p.category} · {money(p.member_price)}
                </span>
              </span>
              <button
                className="btn btn-sm btn-outline h-8 px-3"
                onClick={() => {
                  onAdd(p.id);
                  setQ("");
                  input.current?.focus();
                }}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Val team checks out the member's cart for them: delivery window, address, then place it. */
function CheckoutFor({ m }: { m: Member }) {
  const { checkout } = useAdmin();
  const [day, setDay] = useState<"Today" | "Tomorrow">("Today");
  const [slot, setSlot] = useState(DELIVERY_SLOTS.Today.at(-1) ?? "");
  const [address, setAddress] = useState(ADDRESSES.find((a) => a.id === "home")?.id ?? ADDRESSES[0]?.id ?? "home");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const subtotal = cartTotal(m.cart.lines);
  const tax = Math.round(subtotal * TAX_RATE * 100) / 100;

  const place = async () => {
    const where = ADDRESSES.find((a) => a.id === address);
    if (!confirm(`Place this order for ${m.first}? ${money(subtotal + tax)} to ${m.bank}, delivered ${day.toLowerCase()} ${slot} to ${where?.label ?? "home"}.`)) return;
    setBusy(true);
    setResult(null);
    const r = await checkout(m.id, { day, slot, address, notify });
    setBusy(false);
    if ("error" in r) return setResult({ ok: false, text: r.error });
    setResult({
      ok: true,
      text: `Order ${r.order.id} placed and on the Deliveries board. ${
        r.texted.sent ? `${m.first} was texted.` : notify ? `The text didn’t go out: ${r.texted.reason ?? "unknown error"}` : "No text sent."
      }`,
    });
  };

  return (
    <div className="mt-8 border border-[var(--color-hairline-strong)] p-5">
      <h3 className="text-[15px] font-medium">Check out for {m.first}</h3>
      <p className="mt-1 text-[13px] text-[var(--color-muted)]">
        Charged to {m.bank}. Arizona&rsquo;s purchase limit is checked before it&rsquo;s placed.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <label className="text-[12px] text-[var(--color-muted)]">
          Day
          <select
            className="field mt-1 h-10 py-0 text-[14px] text-[var(--color-ink)]"
            value={day}
            onChange={(e) => {
              const d = e.target.value as "Today" | "Tomorrow";
              setDay(d);
              setSlot(DELIVERY_SLOTS[d].at(-1) ?? "");
            }}
          >
            {Object.keys(DELIVERY_SLOTS).map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label className="text-[12px] text-[var(--color-muted)]">
          Window
          <select className="field mt-1 h-10 py-0 text-[14px] text-[var(--color-ink)]" value={slot} onChange={(e) => setSlot(e.target.value)}>
            {DELIVERY_SLOTS[day].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="text-[12px] text-[var(--color-muted)]">
          Deliver to
          <select className="field mt-1 h-10 py-0 text-[14px] text-[var(--color-ink)]" value={address} onChange={(e) => setAddress(e.target.value)}>
            {ADDRESSES.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="mt-2 truncate text-[12.5px] text-[var(--color-muted)]">{ADDRESSES.find((a) => a.id === address)?.line}</p>
      <dl className="tnum mt-4 space-y-1 text-[14px]">
        <div className="flex justify-between"><dt className="text-[var(--color-muted)]">Subtotal</dt><dd>{money(subtotal)}</dd></div>
        <div className="flex justify-between"><dt className="text-[var(--color-muted)]">Tax</dt><dd>{money(tax)}</dd></div>
        <div className="flex justify-between"><dt className="text-[var(--color-muted)]">Delivery</dt><dd>Free</dd></div>
        <div className="flex justify-between border-t border-[var(--color-hairline)] pt-2 font-medium"><dt>Total</dt><dd>{money(subtotal + tax)}</dd></div>
      </dl>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--color-muted)]">
          <input type="checkbox" className="accent-[var(--color-ink)]" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Text {m.first} the order
        </label>
        <button className="btn btn-primary h-10 px-5" disabled={busy} onClick={place}>
          <Lock size={14} aria-hidden /> {busy ? "Placing…" : `Place order · ${money(subtotal + tax)}`}
        </button>
      </div>
      {result && (
        <p role="status" className={`mt-3 text-[13px] ${result.ok ? "text-[var(--color-sage)]" : "text-[var(--color-clay)]"}`}>
          {result.ok ? <Link href="/admin/deliveries" className="underline underline-offset-2">{result.text}</Link> : result.text}
        </p>
      )}
    </div>
  );
}
