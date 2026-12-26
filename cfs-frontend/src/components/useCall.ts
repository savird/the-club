"use client";

import { useEffect, useState } from "react";
import type { CallStatus } from "@/lib/agent/events";

export type CallNow = { status: CallStatus; message: string; done: boolean };

const POLL_MS = 1500;
const GIVE_UP_MS = 10 * 60_000;

/** Follows a call as the phone service reports it, so the page says "connected" only once it is. */
export function useCall(id: string | null): CallNow | null {
  const [now, setNow] = useState<CallNow | null>(null);
  useEffect(() => {
    setNow(null);
    if (!id) return;
    let stop = false;
    let timer: number | undefined;
    const until = Date.now() + GIVE_UP_MS;
    const poll = async () => {
      window.clearTimeout(timer);
      let done = false;
      try {
        const r = await fetch(`/api/call-rep?call=${encodeURIComponent(id)}`, { cache: "no-store" });
        if (r.ok) {
          const c = (await r.json()) as CallNow;
          if (!stop) setNow(c);
          done = c.done;
        }
      } catch {}
      if (!stop && !done && Date.now() < until) timer = window.setTimeout(poll, POLL_MS);
      else stop = true;
    };
    // answering the call on this same phone hides the page; catch up as soon as they're back
    const back = () => document.visibilityState === "visible" && !stop && poll();
    document.addEventListener("visibilitychange", back);
    poll();
    return () => {
      stop = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, [id]);
  return now;
}
