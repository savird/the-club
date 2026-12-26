"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { PhoneCall, PhoneIncoming, PhoneMissed } from "lucide-react";
import { FOLLOW_UP, ago, useAdmin, type Call, type CallStatus, type Member, type OrderStatus, initials } from "./data";

export function PageHeader({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-8">
      <div className="min-w-0">
        <h1 className="display text-[40px] leading-none sm:text-[48px]">{title}</h1>
        {sub && <p className="mt-3 text-[15px] text-[var(--color-muted)]">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-3">{children}</div>}
    </header>
  );
}

/** A titled block on a page: a hairline under the heading, optional link or action on the right. */
export function Panel({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 ${className}`} aria-label={title}>
      <div className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline-strong)] pb-3">
        <h2 className="display text-[24px] leading-none">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-[14px] text-[var(--color-muted)]">{children}</p>;
}

export function Avatar({ m, size = 40 }: { m: Pick<Member, "first" | "last">; size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full bg-[var(--color-plate)] text-[var(--color-ink)] ring-1 ring-[var(--color-hairline-strong)]"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      aria-hidden
    >
      <span className="display leading-none">{initials(m)}</span>
    </span>
  );
}

const CALL_PILL: Record<CallStatus, { label: string; tone: Tone }> = {
  calling: { label: "Calling", tone: "quiet" },
  ringing: { label: "Ringing", tone: "quiet" },
  answered: { label: "Waiting for us", tone: "warn" },
  connected: { label: "Connected", tone: "good" },
  missed: { label: "Missed", tone: "bad" },
  unanswered: { label: "Didn’t pick up", tone: "warn" },
  failed: { label: "Failed", tone: "bad" },
  requested: { label: "Wants a call back", tone: "warn" },
};
export const ORDER_LABEL: Record<OrderStatus, string> = {
  confirmed: "Confirmed",
  packed: "Packed",
  out: "Out for delivery",
  delivered: "Delivered",
  canceled: "Canceled",
};
const ORDER_TONE: Record<OrderStatus, Tone> = { confirmed: "warn", packed: "quiet", out: "info", delivered: "good", canceled: "bad" };

type Tone = "good" | "bad" | "warn" | "info" | "quiet";
const TONE: Record<Tone, string> = {
  good: "text-[var(--color-sage)] bg-[var(--color-sage)]/10",
  bad: "text-[var(--color-clay)] bg-[var(--color-clay)]/10",
  warn: "text-[var(--color-copper)] bg-[var(--color-copper)]/10",
  info: "text-[var(--color-ink)] bg-[var(--color-ink)]/[0.07]",
  quiet: "text-[var(--color-muted)] bg-[var(--color-ink)]/[0.05]",
};

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12px] whitespace-nowrap ${TONE[tone]}`}>{children}</span>;
}
export const CallPill = ({ s, resolved }: { s: CallStatus; resolved?: boolean }) => (
  <Pill tone={resolved ? "quiet" : CALL_PILL[s].tone}>
    {CALL_PILL[s].label}
    {resolved && " · handled"}
  </Pill>
);
export const OrderPill = ({ s }: { s: OrderStatus }) => <Pill tone={ORDER_TONE[s]}>{ORDER_LABEL[s]}</Pill>;

export const VIA: Record<Call["via"], string> = {
  button: "Pressed “Speak to someone”",
  nora: "Asked Val for a person",
  inbound: "Called Val’s number",
  callback: "Called back by the team",
};

/** One call: who, how they reached out, how it went, and what to do about it. */
export function CallRow({ c, showWho = true }: { c: Call; showWho?: boolean }) {
  const { now, member, callBack, resolveCall } = useAdmin();
  const m = member(c.member);
  const needs = FOLLOW_UP.has(c.status) && !c.resolved;
  const Icon = c.via === "inbound" ? PhoneIncoming : FOLLOW_UP.has(c.status) ? PhoneMissed : PhoneCall;
  return (
    <li className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-hairline)] py-3.5 ${c.resolved ? "opacity-65" : ""}`}>
      <span className={`grid size-9 shrink-0 place-items-center rounded-full ${needs ? "bg-[var(--color-clay)]/10 text-[var(--color-clay)]" : "bg-[var(--color-ink)]/[0.05] text-[var(--color-muted)]"}`}>
        <Icon size={15} strokeWidth={1.7} aria-hidden />
      </span>
      <div className="min-w-0 flex-1 basis-[calc(100%-52px)] sm:basis-0">
        {showWho && (
          <p className="text-[15px] font-medium">
            {m ? (
              <Link className="hover:underline" href={`/admin/clients?c=${m.id}`}>
                {[m.first, m.last].filter(Boolean).join(" ")}
              </Link>
            ) : (
              c.phone || "Unknown caller"
            )}
            {m && c.phone && <span className="tnum ml-2 text-[13px] font-normal text-[var(--color-muted)]">{c.phone}</span>}
          </p>
        )}
        <p className={showWho ? "text-[13px] text-[var(--color-muted)]" : "text-[14px]"}>
          {VIA[c.via]} · <time>{ago(c.at, now)}</time>
          {!!c.told?.length && ` · texted to ${c.told.join(", ")}`}
        </p>
      </div>
      <CallPill s={c.status} resolved={c.resolved} />
      {c.guest && showWho && (
        <Link className="btn-text text-[13px]" href={`/admin/calls?g=${c.guest}`}>
          Cart {c.guest}
        </Link>
      )}
      {needs && c.phone && (
        <button
          className="btn btn-sm btn-primary h-8 px-3"
          onClick={async () => {
            const err = await callBack(c.member, c.id);
            if (err) alert(err);
          }}
        >
          Call back
        </button>
      )}
      {FOLLOW_UP.has(c.status) && (
        <button className="btn-text text-[13px]" onClick={() => resolveCall(c.id, !c.resolved)}>
          {c.resolved ? "Reopen" : "Mark handled"}
        </button>
      )}
    </li>
  );
}
