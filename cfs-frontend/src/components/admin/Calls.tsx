"use client";

import { useState } from "react";
import { FOLLOW_UP, isToday, needsFollowUp, useAdmin } from "./data";
import { GuestCarts } from "./GuestCarts";
import { OnSupport } from "./Shift";
import { CallRow, Empty, PageHeader } from "./ui";

export function Calls() {
  const { data } = useAdmin();
  const [view, setView] = useState<"follow" | "all">("follow");
  if (!data) return null;
  const { calls } = data;
  const follow = calls.filter(needsFollowUp);
  const today = calls.filter((c) => isToday(c.at));
  const connected = today.filter((c) => c.status === "connected").length;
  const missedToday = today.filter((c) => FOLLOW_UP.has(c.status)).length;
  const shown = view === "follow" ? follow : calls;

  return (
    <>
      <PageHeader
        title="Calls"
        sub="Every time someone asks for a person: the “Speak to someone” button, asking Val, or calling Val’s number."
      >
        <div className="flex border border-[var(--color-hairline-strong)] text-[13px]" role="group" aria-label="Show">
          {(
            [
              ["follow", `To follow up${follow.length ? ` · ${follow.length}` : ""}`],
              ["all", "All calls"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              className={`px-4 py-2 transition-colors ${view === k ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "hover:bg-[var(--color-ink)]/[0.05]"}`}
              aria-pressed={view === k}
              onClick={() => setView(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </PageHeader>

      <dl className="mb-10 grid grid-cols-3 border-y border-[var(--color-hairline-strong)]">
        {(
          [
            ["Today", today.length],
            ["Connected", connected],
            ["Missed or unanswered", missedToday],
          ] as const
        ).map(([k, v], i) => (
          <div key={k} className={`py-5 ${i ? "border-l border-[var(--color-hairline)] pl-6" : ""}`}>
            <dt className="label-caps text-[10.5px] text-[var(--color-muted)]">{k}</dt>
            <dd className={`display tnum mt-2 text-[34px] leading-none ${k.startsWith("Missed") && v ? "text-[var(--color-clay)]" : ""}`}>{v}</dd>
          </div>
        ))}
      </dl>

      <OnSupport />

      <GuestCarts />

      {shown.length === 0 ? (
        <Empty>{view === "follow" ? "Nothing to follow up. Every call got through or has been handled." : "No calls yet."}</Empty>
      ) : (
        <ul className="border-t border-[var(--color-hairline-strong)]">
          {shown.map((c) => (
            <CallRow key={c.id} c={c} />
          ))}
        </ul>
      )}
    </>
  );
}
