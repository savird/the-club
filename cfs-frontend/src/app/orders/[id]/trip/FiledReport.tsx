"use client";

// The filed trip report: the transportation record the backend files automatically when the driver
// finishes the delivery in the driver app (ID checked, consumer signed, products handed over) or
// returns an undeliverable order. Laid out as the licensee's record under A.A.C. R9-18-312 (trip plan)
// and R9-18-312.01 (delivery to consumers). Every value comes from the filed record; nothing here is
// computed from the browser's copy of the order.

import { useEffect, useState } from "react";
import { money } from "@/lib/data";
import { COMPLIANCE } from "@/lib/trip";
import type { FiledTrip } from "@/lib/trip";
import { Monogram } from "@/components/brand";

const TZ = "America/Phoenix";
const d = (unix: number) => new Date(unix * 1000);
const time = (u?: number | null) => (u ? d(u).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : "—");
const timeS = (u?: number | null) =>
  u ? d(u).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—";
const date = (u: number) => d(u).toLocaleDateString("en-US", { timeZone: TZ, month: "2-digit", day: "2-digit", year: "numeric" });
const longDate = (u: number) => d(u).toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", year: "numeric" });
const stamp = (u: number) => `${date(u)} ${time(u)} MST`;
const ymd = (s: string) => {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "—";
};

const label = "text-[10px] font-semibold tracking-[0.12em] uppercase text-[var(--color-muted)]";
const th = "py-2 pr-4 text-left text-[10px] font-semibold tracking-[0.1em] uppercase text-[var(--color-muted)] whitespace-nowrap";
const td = "py-2.5 pr-4 align-top";
const thead = "border-y border-[var(--color-hairline-strong)] bg-[var(--color-canvas)] print:bg-transparent";
const wrap = "-mx-6 overflow-x-auto px-6 sm:mx-0 sm:px-0";

function Section({ n, title, cite, children }: { n: number; title: string; cite: string; children: React.ReactNode }) {
  return (
    <section className="break-inside-avoid border-t border-[var(--color-hairline-strong)] px-6 py-7 sm:px-10 print:px-0 print:py-5">
      <h2 className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <span className="flex items-baseline gap-3">
          <span className="tnum text-[13px] font-semibold text-[var(--color-muted)]">{n}.</span>
          <span className="text-[13px] font-semibold tracking-[0.12em] uppercase">{title}</span>
        </span>
        <span className="tnum text-[11.5px] text-[var(--color-muted)]">{cite}</span>
      </h2>
      {children}
    </section>
  );
}

function Field({ k, v, mono, tag }: { k: string; v: React.ReactNode; mono?: boolean; tag?: string }) {
  return (
    <div className="min-w-0">
      <dt className={label}>
        {tag && <span className="tnum mr-1.5 text-[var(--color-faint)] normal-case">({tag})</span>}
        {k}
      </dt>
      <dd className={`mt-1 text-[14px] leading-snug ${mono ? "tnum" : ""}`}>{v}</dd>
    </div>
  );
}

function Mark({ ok, text }: { ok: boolean; text?: string }) {
  return (
    <span
      className={`inline-block rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-semibold tracking-[0.06em] whitespace-nowrap uppercase ${
        ok ? "border-[var(--color-sage)]/60 text-[var(--color-sage)]" : "border-[var(--color-clay)]/60 text-[var(--color-clay)]"
      }`}
    >
      {text ?? (ok ? "Pass" : "Fail")}
    </span>
  );
}

function Sign({ role, name, note }: { role: string; name?: string; note: string }) {
  return (
    <div>
      <div className="flex h-12 items-end border-b border-[var(--color-ivory)]/60 pb-1">
        {name && <span className="font-display text-[24px] leading-none italic text-[var(--color-ivory)]/85">{name}</span>}
      </div>
      <p className="mt-2 text-[12.5px] font-medium">{role}</p>
      <p className="tnum text-[11.5px] text-[var(--color-muted)]">{note}</p>
    </div>
  );
}

export function FiledReport({ rec }: { rec: FiledTrip }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now() / 1000), 15000);
    return () => window.clearInterval(iv);
  }, []);

  const t = rec.times;
  const delivered = rec.outcome === "delivered";
  const ended = now >= t.end; // the end time is logged when the vehicle is back at the retail site
  const failed = rec.checks.filter((c) => c.status === "fail").length;
  const L = rec.licensee;
  const v = rec.vehicle;
  const units = rec.items.reduce((s, i) => s + i.qty, 0);
  const unitsText = `${units} ${units === 1 ? "unit" : "units"}`;
  const byCat = Object.entries(
    rec.items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.category]: (m[i.category] ?? 0) + i.qty }), {}),
  )
    .map(([c, n]) => `${n} ${n === 1 ? c.toLowerCase().replace(/s$/, "") : c.toLowerCase()}`)
    .join(", ");
  const w = rec.weights;
  const status = !delivered
    ? { text: "Returned · not delivered", tone: "clay" }
    : failed
      ? { text: "Exception · review required", tone: "clay" }
      : ended
        ? { text: "Closed · delivered", tone: "sage" }
        : { text: "Delivered · vehicle returning", tone: "brass" };
  const tone = { sage: "text-[var(--color-sage)] bg-[var(--color-sage)]/10", clay: "text-[var(--color-clay)] bg-[var(--color-clay)]/10", brass: "text-[var(--color-ivory)] bg-[var(--color-ivory)]/[0.05]" }[status.tone];
  const stop = rec.stops[0];

  return (
    <article className="mx-auto max-w-[1000px] border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(0_0_0/0.12)] print:max-w-none print:border-0 print:shadow-none">
      <div className="tnum flex flex-wrap items-center justify-between gap-2 bg-[var(--color-ink)] px-6 py-2 text-[10.5px] font-semibold tracking-[0.14em] text-[var(--color-canvas)] uppercase sm:px-10 print:bg-black print:text-white">
        <span>Transportation record · Consumer delivery</span>
        <span>Retain until {ymd(rec.retain_until)}</span>
      </div>

      {/* Letterhead and document control */}
      <header className="px-6 pt-8 pb-7 sm:px-10 print:px-0">
        <div className="flex flex-wrap items-start justify-between gap-8">
          <div className="flex items-start gap-4">
            <Monogram size={44} plain />
            <div>
              <p className="text-[15px] font-semibold">{L.name}</p>
              <p className="mt-0.5 text-[13px] text-[var(--color-muted)]">{L.address}</p>
              <p className="tnum mt-0.5 text-[13px] text-[var(--color-muted)]">
                {COMPLIANCE.license_type} · License {L.license}
              </p>
            </div>
          </div>
          <table className="tnum text-[12px]">
            <tbody>
              {[
                ["Trip plan no.", rec.number],
                ["Order no.", rec.order],
                ["Trip date", date(t.depart)],
                ["Filed", stamp(rec.filed_at)],
                ["Record", ended ? "Final" : "Final pending end time"],
              ].map(([k, val]) => (
                <tr key={k}>
                  <th scope="row" className="py-0.5 pr-4 text-left font-normal text-[var(--color-muted)]">{k}</th>
                  <td className="py-0.5 text-right font-medium">{val}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-8 border-t-2 border-[var(--color-ivory)] pt-5">
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.015em] sm:text-[32px]">Delivery Trip Plan and Report</h1>
          <p className="mt-1.5 text-[13.5px] text-[var(--color-muted)]">
            Arizona Administrative Code R9-18-312(D)–(G) and R9-18-312.01 · all times Mountain Standard Time
          </p>
        </div>

        <div className="mt-6 grid border border-[var(--color-hairline-strong)] sm:grid-cols-[1.3fr_1fr_1fr_1fr]">
          <div className={`p-4 ${tone}`}>
            <p className={label}>Status</p>
            <p className="mt-1.5 text-[15.5px] font-semibold">{status.text}</p>
            <p className="tnum mt-0.5 text-[12px] text-[var(--color-muted)]">
              {rec.checks.length - failed} of {rec.checks.length} requirements met
            </p>
          </div>
          {[
            { k: "Retail value carried", v: money(rec.retail_value), s: `${unitsText} · limit ${money(COMPLIANCE.max_vehicle_retail_value).replace(".00", "")}` },
            { k: "Vehicle", v: `${v.unit} · ${v.plate}`, s: `${v.year} ${v.make} ${v.model}` },
            { k: "Delivery agent", v: rec.agent.name, s: `License ${rec.agent.card}` },
          ].map((x) => (
            <div key={x.k} className="border-t border-[var(--color-hairline-strong)] p-4 sm:border-t-0 sm:border-l">
              <p className={label}>{x.k}</p>
              <p className="tnum mt-1.5 text-[15.5px] font-semibold">{x.v}</p>
              <p className="tnum mt-0.5 text-[12px] text-[var(--color-muted)]">{x.s}</p>
            </div>
          ))}
        </div>
      </header>

      {/* 1. Trip plan */}
      <Section n={1} title="Trip plan · completed before departure" cite="R9-18-312(D)(1)(a)–(f)">
        <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <Field tag="a" k="Facility agent in charge" v={`${rec.agent.name} · license ${rec.agent.card} (exp. ${rec.agent.expires})`} mono />
          <Field tag="b" k="Vehicle license plate" v={`AZ ${v.plate} · ${v.color} ${v.year} ${v.make} ${v.model} (${v.unit})`} mono />
          <Field tag="c" k="Date and start time" v={`${longDate(t.depart)}, ${time(t.depart)}`} mono />
          <Field
            tag="d"
            k="Marijuana transported"
            v={`${unitsText}, sealed (${byCat}) · ${w.flower_g} g flower, ${w.concentrate_g} g concentrate${w.thc_mg ? `, ${w.thc_mg} mg THC infused` : ""} · seal ${rec.seal}`}
            mono
          />
          <Field tag="e" k="Anticipated stops" v={`1 · ${stop.address} · est. arrive ${time(stop.est_arrive)}, depart ${time(stop.est_depart)}`} mono />
          <Field tag="f" k="Anticipated route" v={rec.route.description} />
        </dl>
        <p className="mt-5 text-[12px] text-[var(--color-muted)]">
          Plan opened {stamp(t.accepted)}; copy carried by the agent and provided to the establishment (R9-18-312(D)(2), (E)(1)). Consumer order {rec.order} attached as section 4
          (R9-18-312.01(B)(4)).
        </p>
      </Section>

      {/* 2. Stops */}
      <Section n={2} title="Stop log" cite="R9-18-312(E)(4)">
        <div className={wrap}>
          <table className="tnum w-full min-w-[640px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Stop</th>
                <th className={th}>Location</th>
                <th className={th}>Est. arrive</th>
                <th className={th}>Arrived</th>
                <th className={th}>Est. depart</th>
                <th className={th}>Departed</th>
                <th className={`${th} pr-3 text-right`}>Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              <tr>
                <td className={`${td} pl-3 text-[var(--color-muted)]`}>Start</td>
                <td className={td}>Retail site · {L.address}</td>
                <td className={td}>—</td>
                <td className={td}>—</td>
                <td className={td}>{time(t.depart)}</td>
                <td className={`${td} font-medium`}>{time(t.depart)}</td>
                <td className={`${td} pr-3 text-right`}>Loaded</td>
              </tr>
              <tr>
                <td className={`${td} pl-3 font-medium`}>1</td>
                <td className={td}>
                  {stop.address}
                  <span className="block text-[12px] text-[var(--color-muted)]">Window {stop.window}</span>
                </td>
                <td className={td}>{time(stop.est_arrive)}</td>
                <td className={`${td} font-medium`}>{time(stop.arrive)}</td>
                <td className={td}>{time(stop.est_depart)}</td>
                <td className={`${td} font-medium`}>{time(stop.depart)}</td>
                <td className={`${td} pr-3 text-right`}>
                  <Mark ok={delivered} text={delivered ? "Delivered" : "Not delivered"} />
                </td>
              </tr>
              <tr>
                <td className={`${td} pl-3 text-[var(--color-muted)]`}>End</td>
                <td className={td}>Retail site · {L.address}</td>
                <td className={td}>{time(t.end)}</td>
                <td className={`${td} font-medium`}>{ended ? time(t.end) : <span className="text-[var(--color-muted)]">En route</span>}</td>
                <td className={td}>—</td>
                <td className={td}>—</td>
                <td className={`${td} pr-3 text-right`}>{ended ? (delivered ? "Returned" : "Returned to vault") : "Pending"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="tnum mt-3 text-[12px] text-[var(--color-muted)]">
          Drive out {rec.route.minutes} min · {rec.route.miles} mi each way · GPS track and cabin video retained by the telematics provider.
        </p>
      </Section>

      {/* 3. Chain of custody */}
      <Section n={3} title="Trip log and chain of custody" cite="R9-18-312(E)–(F)">
        <div className={wrap}>
          <table className="tnum w-full min-w-[640px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Time</th>
                <th className={th}>Event</th>
                <th className={th}>By</th>
                <th className={`${th} pr-3`}>Location</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              {rec.events.map((e, i) => {
                const pending = e.at > now;
                return (
                  <tr key={i} className={pending ? "text-[var(--color-muted)]" : ""}>
                    <td className={`${td} pl-3 whitespace-nowrap`}>{pending ? `Due ${time(e.at)}` : timeS(e.at)}</td>
                    <td className={td}>{e.event}</td>
                    <td className={`${td} whitespace-nowrap`}>{e.by}</td>
                    <td className={`${td} pr-3 text-[var(--color-muted)]`}>{e.where}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      {/* 4. Order copy */}
      <Section n={4} title="Consumer order · copy attached to trip plan" cite="R9-18-312.01(B)(2)–(4)">
        <dl className="mb-6 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field k="Order no." v={rec.order} mono />
          <Field k="Received" v={rec.times.placed ? stamp(rec.times.placed) : "—"} mono />
          <Field k="Taken by" v={`${rec.order_desk.name} · ${rec.order_desk.card}`} mono />
          <Field k="Consumer" v={rec.consumer.name} />
          <Field k="Date of birth" v={ymd(rec.consumer.dob)} mono />
          <Field k="ID on order" v={`${rec.consumer.id.type} · ${rec.consumer.id.masked}`} mono />
          <div className="col-span-2">
            <Field k="Delivery address" v={rec.consumer.address} />
          </div>
        </dl>
        <div className={wrap}>
          <table className="w-full min-w-[680px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Product</th>
                <th className={th}>Package tag</th>
                <th className={th}>Size · potency</th>
                <th className={`${th} text-right`}>Qty</th>
                <th className={`${th} text-right`}>Retail ea.</th>
                <th className={`${th} pr-3 text-right`}>Retail price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              {rec.items.map((i) => (
                <tr key={i.sku}>
                  <td className={`${td} pl-3`}>
                    <p className="font-medium">{i.name}</p>
                    <p className="tnum text-[12px] text-[var(--color-muted)]">
                      {i.brand} · {i.category} · SKU {i.sku}
                    </p>
                  </td>
                  <td className={`${td} tnum text-[12.5px] whitespace-nowrap`}>{i.package}</td>
                  <td className={`${td} tnum text-[12.5px] whitespace-nowrap`}>
                    {i.format}
                    <span className="block text-[var(--color-muted)]">{i.potency}</span>
                  </td>
                  <td className={`${td} tnum text-right`}>{i.qty}</td>
                  <td className={`${td} tnum text-right`}>{money(i.retail_each)}</td>
                  <td className={`${td} tnum pr-3 text-right`}>{money(i.retail_value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="tnum mt-3 ml-auto max-w-[360px] text-[13.5px]">
          <div className="flex justify-between border-t-2 border-[var(--color-ivory)]/70 py-2.5 font-semibold">
            <dt>Total retail price</dt>
            <dd>{money(rec.retail_value)}</dd>
          </div>
          <div className="flex justify-between py-1 text-[12.5px] text-[var(--color-muted)]">
            <dt>Charged to consumer (incl. member pricing, tax, tip)</dt>
            <dd>{money(rec.charged)}</dd>
          </div>
          {rec.payment && (
            <div className="flex justify-between gap-4 py-1 text-[12.5px] text-[var(--color-muted)]">
              <dt>Paid by {rec.payment.method} · {rec.payment.processor}</dt>
              <dd className="text-right">{rec.payment.id} · {rec.payment.account}</dd>
            </div>
          )}
        </dl>
        <div className="mt-6 grid gap-8 sm:grid-cols-2">
          <Sign
            role="Consumer signature on receipt of order"
            name={rec.signature?.name}
            note={rec.signature ? `${rec.consumer.name} · signed ${stamp(rec.signature.at)} · R9-18-312.01(B)(6)(d)` : "Not signed: order not delivered"}
          />
        </div>
      </Section>

      {/* 5. ID verification */}
      <Section n={5} title="Age and identity verification at transfer" cite="R9-18-312.01(B)(6)(a)–(b) · R9-18-309(A)(1)">
        {rec.id_check ? (
          <>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <Field k="Document" v={rec.id_check.document.type} />
              <Field k="Number" v={rec.id_check.document.masked} mono />
              <Field k="Date of birth on ID" v={ymd(rec.id_check.dob)} mono />
              <Field k="Age at transfer" v={rec.id_check.age ?? "—"} mono />
              <Field k="Inspected by" v={rec.id_check.by} />
              <Field k="Inspected at" v={timeS(rec.id_check.at)} mono />
              <Field k="Method" v="In person, before transfer" />
              <Field k="Accepted under" v="A.R.S. § 4-241(K)" mono />
            </dl>
            <ul className="mt-5 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)] text-[13.5px]">
              {[
                ["Unexpired government-issued photo ID; photo matches the person accepting", rec.id_check.valid_id],
                ["Person accepting is the consumer who placed the order (name matches)", rec.id_check.name_match],
                ["21 years of age or older on the date of transfer", rec.id_check.age_21 && (rec.id_check.age ?? 21) >= 21],
              ].map(([k, ok]) => (
                <li key={k as string} className="flex items-center justify-between gap-4 py-2.5">
                  <span>{k}</span>
                  <Mark ok={!!ok} text={ok ? "Verified" : "Not verified"} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-[14px]">
            Not performed: {rec.problem?.text ?? "order not delivered"} ({rec.problem?.at ? time(rec.problem.at) : "—"}). No products transferred; all {unitsText} returned to the retail site
            under R9-18-312.01(D)(1).
          </p>
        )}
      </Section>

      {/* 6. Vehicle usage */}
      <Section n={6} title="Delivery vehicle and daily usage entry" cite="R9-18-312.01(A)(1)–(3)">
        <div className={wrap}>
          <table className="tnum w-full min-w-[640px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Unit</th>
                <th className={th}>Make · model</th>
                <th className={th}>AZ plate</th>
                <th className={th}>Date</th>
                <th className={th}>Period of use</th>
                <th className={`${th} pr-3 text-right`}>Retail value carried</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className={`${td} pl-3 font-medium`}>{v.unit}</td>
                <td className={td}>
                  {v.year} {v.make} {v.model} · {v.color}
                </td>
                <td className={td}>{v.plate}</td>
                <td className={td}>{date(t.depart)}</td>
                <td className={td}>
                  {time(t.depart)} – {ended ? time(t.end) : "open"}
                </td>
                <td className={`${td} pr-3 text-right font-medium`}>{money(rec.retail_value)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[12px] text-[var(--color-muted)]">
          Vehicle is unmarked, carries current Arizona registration and is available for Department inspection at the retail site within{" "}
          {COMPLIANCE.inspection_window_hours} hours of a request.
        </p>
      </Section>

      {/* 7. Compliance */}
      <Section n={7} title="Compliance verification" cite="A.A.C. Title 9, Ch. 18">
        <div className={wrap}>
          <table className="w-full min-w-[640px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>#</th>
                <th className={th}>Requirement and evidence</th>
                <th className={th}>Rule</th>
                <th className={`${th} pr-3 text-right`}>Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              {rec.checks.map((c, i) => (
                <tr key={c.label}>
                  <td className="tnum py-3 pr-3 pl-3 align-top text-[12px] text-[var(--color-faint)]">{String(i + 1).padStart(2, "0")}</td>
                  <td className="py-3 pr-4 align-top">
                    <p className="font-medium">{c.label}</p>
                    <p className="tnum mt-0.5 text-[12.5px] text-[var(--color-muted)]">{c.detail}</p>
                  </td>
                  <td className="tnum py-3 pr-4 align-top text-[12px] whitespace-nowrap text-[var(--color-muted)]">{c.cite}</td>
                  <td className="py-3 pr-3 text-right align-top">
                    <Mark ok={c.status === "pass"} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* 8. End of trip and attestation */}
      <Section n={8} title="End of trip and attestation" cite="R9-18-312(F)–(G)">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field k="Trip end time" v={ended ? stamp(t.end) : `Expected ${time(t.end)}`} mono />
          <Field k="Changes to plan" v={rec.changes.length ? rec.changes.join("; ") : "None"} />
          <Field k="Product returned" v={rec.returned_items.length ? `${unitsText} to vault` : "None"} />
          <Field k="Retain until" v={ymd(rec.retain_until)} mono />
        </dl>
        <p className="mt-6 text-[13px] leading-relaxed">
          I certify that this trip plan and report is true and complete, that the products listed were in my custody from loading until transfer
          {delivered ? " to the consumer named above" : " and return to the retail site"}, and that no other marijuana was in the vehicle.
        </p>
        <div className="mt-6 grid gap-8 sm:grid-cols-2">
          <Sign role="Facility agent in charge" name={rec.agent.name} note={`License ${rec.agent.card} · ${stamp(rec.times.handoff)}`} />
          <Sign role="Loaded, sealed and released by" name={rec.loader.name} note={`License ${rec.loader.card} · ${stamp(t.loaded)}`} />
        </div>
      </Section>

      <footer className="border-t-2 border-[var(--color-ivory)] px-6 py-5 sm:px-10 print:px-0">
        <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">
          Kept by the licensee for at least two years and made available to the Arizona Department of Health Services on request (R9-18-312(G)). Inspection requests: {L.inspection_contact}.
        </p>
        <div className="tnum mt-4 flex flex-wrap justify-between gap-2 border-t border-[var(--color-hairline)] pt-3 text-[10.5px] break-all text-[var(--color-faint)]">
          <span>
            {rec.number} · filed {stamp(rec.filed_at)}
          </span>
          <span>SHA-256 {rec.digest}</span>
        </div>
      </footer>
    </article>
  );
}
