"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "@/lib/session";
import type { LiveOrder } from "@/lib/trip";
import { SiteFooter } from "@/components/SiteChrome";
import { ShopHeader } from "@/components/shop/ShopHeader";
import { ThemeSync } from "@/components/shop/ThemeToggle";
import { FiledReport } from "./FiledReport";

/** The order's trip report once it's filed. Until then there's nothing to report, and the page says so. */
export function TripReport({ id }: { id: string }) {
  const { ready, memberId } = useSession();
  // undefined: not answered yet · null: no such order, or not this person's
  const [order, setOrder] = useState<LiveOrder | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      const r = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" }).catch(() => null);
      const d = r?.ok ? ((await r.json().catch(() => null)) as LiveOrder | null) : null;
      if (stop) return;
      setFailed(!d && r?.status !== 404);
      if (d) setOrder(d);
      else if (r?.status === 404) setOrder(null);
      if (!d?.trip_report && r?.status !== 404) timer = window.setTimeout(tick, 5000); // a filed report never changes
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [id, ready, memberId]);

  const rec = order?.trip_report;
  if (!rec)
    return (
      <div className="min-h-dvh">
        <ThemeSync />
        <ShopHeader />
        <main className="container-club py-24" aria-live="polite">
          <p className="max-w-[56ch] text-[var(--color-muted)]">
            {order === null
              ? `No trip report for order ${id}. If it’s your order, sign in to see it.`
              : order
                ? "The trip report is filed when the driver finishes the delivery. There’s nothing in it yet."
                : failed
                  ? "The trip report couldn’t be loaded. Trying again…"
                  : "Loading the trip report…"}
          </p>
          <Link href={order ? `/orders/${id}` : `/signin?next=${encodeURIComponent(`/orders/${id}/trip`)}`} className="btn btn-outline mt-6">
            {order ? "Back to the order" : "Sign in"}
          </Link>
        </main>
      </div>
    );

  return (
    <div className="min-h-dvh print:bg-white">
      <ThemeSync />
      <div className="print:hidden">
        <ShopHeader />
      </div>
      <main className="container-club pt-10 pb-24 print:p-0">
        <div className="mx-auto mb-6 flex max-w-[1000px] flex-wrap items-center justify-between gap-3 print:hidden">
          <Link href={`/orders/${rec.order}`} className="btn-text text-[14px]">
            Back to order {rec.order}
          </Link>
          <button className="btn btn-sm btn-outline" onClick={() => window.print()}>
            Print or save PDF
          </button>
        </div>
        <FiledReport rec={rec} />
      </main>
      <div className="print:hidden">
        <SiteFooter />
      </div>
    </div>
  );
}
