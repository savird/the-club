"use client";

// The filed trip report: what the backend filed when the driver finished the delivery, or returned an order
// that couldn't be delivered. Laid out as the licensee's record under A.A.C. R9-18-312 (trip plan) and
// R9-18-312.01 (delivery to consumers). Every value comes from the filed record. Where nobody recorded
// something the rules ask for, it says "Not recorded" instead of filling it in.

import { COMPLIANCE, money } from "@/lib/data";
import type { FiledTrip } from "@/lib/trip";
import { Monogram } from "@/components/brand";

const TZ = "America/Phoenix";
const d = (unix: number) => new Date(unix * 1000);
const time = (u?: number | null) => (u ? d(u).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : null);
const timeS = (u?: number | null) =>
  u ? d(u).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit" }) : null;
const date = (u: number) => d(u).toLocaleDateString("en-US", { timeZone: TZ, month: "2-digit", day: "2-digit", year: "numeric" });
const longDate = (u: number) => d(u).toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", year: "numeric" });
const stamp = (u: number) => `${date(u)} ${time(u)} MST`;
const ymd = (s?: string | null) => {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : null;
};
const NONE = <span className="text-[var(--color-muted)] italic">Not recorded</span>;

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
      <dd className={`mt-1 text-[14px] leading-snug ${mono ? "tnum" : ""}`}>{v ?? NONE}</dd>
    </div>
  );
}

const MARK = {
  pass: "border-[var(--color-sage)]/60 text-[var(--color-sage)]",
  fail: "border-[var(--color-clay)]/60 text-[var(--color-clay)]",
  not_collected: "border-[var(--color-hairline-strong)] text-[var(--color-muted)]",
};
function Mark({ s, text }: { s: keyof typeof MARK; text?: string }) {
  return (
    <span className={`inline-block rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-semibold tracking-[0.06em] whitespace-nowrap uppercase ${MARK[s]}`}>
      {text ?? { pass: "Pass", fail: "Fail", not_collected: "Not collected" }[s]}
    </span>
  );
}

export function FiledReport({ rec }: { rec: FiledTrip }) {
  const t = rec.times;
  const delivered = rec.outcome === "delivered";
  const count = (s: "pass" | "fail" | "not_collected") => rec.checks.filter((c) => c.status === s).length;
  const [failed, missing] = [count("fail"), count("not_collected")];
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
      : { text: "Delivered", tone: "sage" };
  const tone = { sage: "text-[var(--color-sage)] bg-[var(--color-sage)]/10", clay: "text-[var(--color-clay)] bg-[var(--color-clay)]/10" }[status.tone];
  const car = [v.description, v.plate && `plate ${v.plate}`].filter(Boolean).join(" · ") || null;

  return (
    <article className="mx-auto max-w-[1000px] border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(0_0_0/0.12)] print:max-w-none print:border-0 print:shadow-none">
      <div className="tnum flex flex-wrap items-center justify-between gap-2 bg-[var(--color-ink)] px-6 py-2 text-[10.5px] font-semibold tracking-[0.14em] text-[var(--color-canvas)] uppercase sm:px-10 print:bg-black print:text-white">
        <span>Transportation record · Consumer delivery</span>
        <span>Keep until {ymd(rec.retain_until)}</span>
      </div>

      {/* Letterhead and document control */}
      <header className="px-6 pt-8 pb-7 sm:px-10 print:px-0">
        <div className="flex flex-wrap items-start justify-between gap-8">
          <div className="flex items-start gap-4">
            <Monogram size={44} plain />
            <div>
              <p className="text-[15px] font-semibold">{L?.name ?? "Licensee"}</p>
              <p className="mt-0.5 text-[13px] text-[var(--color-muted)]">{L ? L.address : "Licensee details haven’t been confirmed for this report yet."}</p>
              {L && (
                <p className="tnum mt-0.5 text-[13px] text-[var(--color-muted)]">
                  {COMPLIANCE.license_type} · License {L.license}
                </p>
              )}
            </div>
          </div>
          <table className="tnum text-[12px]">
            <tbody>
              {[
                ["Report no.", rec.number],
                ["Order no.", rec.order],
                ["Trip date", t.depart ? date(t.depart) : "Not recorded"],
                ["Filed", stamp(rec.filed_at)],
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
              {count("pass")} met{failed ? ` · ${failed} failed` : ""} · {missing} not collected
            </p>
          </div>
          {[
            { k: "Retail value carried", v: money(rec.retail_value), s: `${unitsText} · limit ${money(COMPLIANCE.max_vehicle_retail_value).replace(".00", "")}` },
            { k: "Vehicle", v: v.plate ?? NONE, s: v.description ?? "" },
            { k: "Delivery agent", v: rec.agent.name ?? NONE, s: rec.agent.card ? `License ${rec.agent.card}` : "License not recorded" },
          ].map((x) => (
            <div key={x.k} className="border-t border-[var(--color-hairline-strong)] p-4 sm:border-t-0 sm:border-l">
              <p className={label}>{x.k}</p>
              <p className="tnum mt-1.5 text-[15.5px] font-semibold">{x.v}</p>
              <p className="tnum mt-0.5 text-[12px] text-[var(--color-muted)]">{x.s}</p>
            </div>
          ))}
        </div>
      </header>

      {missing > 0 && (
        <p className="border-t border-[var(--color-hairline-strong)] px-6 py-4 text-[13px] leading-relaxed sm:px-10 print:px-0" data-missing>
          <span className="font-semibold">Not a complete record.</span> {missing} of the {rec.checks.length} requirements in section 7 aren&rsquo;t collected by Val. They&rsquo;re marked, and have to be kept another way.
        </p>
      )}

      {/* 1. Trip plan */}
      <Section n={1} title="Trip plan" cite="R9-18-312(D)(1)(a)–(f)">
        <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <Field tag="a" k="Facility agent in charge" v={rec.agent.name && `${rec.agent.name} · ${rec.agent.card ? `license ${rec.agent.card}` : "license not recorded"}`} mono />
          <Field tag="b" k="Vehicle" v={car} mono />
          <Field tag="c" k="Date and start time" v={t.depart && `${longDate(t.depart)}, ${time(t.depart)}`} mono />
          <Field tag="d" k="Marijuana transported" v={`${unitsText} (${byCat}) · ${w.flower_g} g flower, ${w.concentrate_g} g concentrate${w.thc_mg ? `, ${w.thc_mg} mg THC infused, by package size` : ""}`} mono />
          <Field tag="e" k="Anticipated stops" v={`${rec.consumer.address || "Address not recorded"}${rec.window ? ` · window ${rec.window}` : ""}`} mono />
          <Field tag="f" k="Anticipated route" v={null} />
        </dl>
      </Section>

      {/* 2. Stops */}
      <Section n={2} title="Stop log" cite="R9-18-312(E)(4)">
        <div className={wrap}>
          <table className="tnum w-full min-w-[560px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Stop</th>
                <th className={th}>Location</th>
                <th className={th}>Arrived</th>
                <th className={th}>Departed</th>
                <th className={`${th} pr-3 text-right`}>Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              <tr>
                <td className={`${td} pl-3 text-[var(--color-muted)]`}>Start</td>
                <td className={td}>Retail site{L && ` · ${L.address}`}</td>
                <td className={td}>{time(t.at_store) ?? NONE}</td>
                <td className={td}>{time(t.depart) ?? NONE}</td>
                <td className={`${td} pr-3 text-right`}>—</td>
              </tr>
              <tr>
                <td className={`${td} pl-3 font-medium`}>1</td>
                <td className={td}>
                  {rec.consumer.address || NONE}
                  {rec.window && <span className="block text-[12px] text-[var(--color-muted)]">Window {rec.window}</span>}
                </td>
                <td className={td}>{time(t.arrive) ?? NONE}</td>
                <td className={td}>{NONE}</td>
                <td className={`${td} pr-3 text-right`}>
                  <Mark s={delivered ? "pass" : "fail"} text={delivered ? `Delivered ${time(t.handoff) ?? ""}` : "Not delivered"} />
                </td>
              </tr>
              <tr>
                <td className={`${td} pl-3 text-[var(--color-muted)]`}>End</td>
                <td className={td}>Retail site{L && ` · ${L.address}`}</td>
                <td className={td}>{time(t.end) ?? NONE}</td>
                <td className={td}>—</td>
                <td className={`${td} pr-3 text-right`}>—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      {/* 3. Trip log */}
      <Section n={3} title="Trip log" cite="R9-18-312(E)–(F)">
        <div className={wrap}>
          <table className="tnum w-full min-w-[480px] text-[13.5px]">
            <thead className={thead}>
              <tr>
                <th className={`${th} pl-3`}>Time</th>
                <th className={th}>Event</th>
                <th className={`${th} pr-3`}>By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-hairline)]">
              {rec.events.map((e, i) => (
                <tr key={i}>
                  <td className={`${td} pl-3 whitespace-nowrap`}>{timeS(e.at)}</td>
                  <td className={td}>{e.event}</td>
                  <td className={`${td} pr-3 whitespace-nowrap`}>{e.by ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* 4. Order copy */}
      <Section n={4} title="Consumer order" cite="R9-18-312.01(B)(2)–(4)">
        <dl className="mb-6 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field k="Order no." v={rec.order} mono />
          <Field k="Received" v={t.placed && stamp(t.placed)} mono />
          <Field k="Consumer" v={rec.consumer.name} />
          <Field k="Birth date, typed from the ID" v={ymd(rec.consumer.dob)} mono />
          <div className="col-span-2">
            <Field k="Delivery address" v={rec.consumer.address || null} />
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
                  <td className={`${td} tnum text-[12.5px] whitespace-nowrap`}>{i.package ?? NONE}</td>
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
            <dt>Charged to consumer{rec.promo ? ` (code ${rec.promo})` : " (incl. Member Discount, service fee, tax, tip)"}</dt>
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
          <Field k="Consumer’s signature on receipt (R9-18-312.01(B)(6)(d))" v={rec.signature && `${rec.signature.name} · ${stamp(rec.signature.at)}`} />
        </div>
      </Section>

      {/* 5. ID verification */}
      <Section n={5} title="Age and identity verification at transfer" cite="R9-18-312.01(B)(6)(a)–(b) · R9-18-309(A)(1)">
        {rec.id_check ? (
          <>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <Field k="Birth date on ID" v={ymd(rec.id_check.dob)} mono />
              <Field k="Age at transfer" v={rec.id_check.age} mono />
              <Field k="Recorded by" v={rec.id_check.by} />
              <Field k="Recorded at" v={timeS(rec.id_check.at)} mono />
              <Field k="Document type and number" v={null} />
            </dl>
            <ul className="mt-5 divide-y divide-[var(--color-hairline)] border-y border-[var(--color-hairline)] text-[13.5px]">
              {[
                ["Driver confirmed a valid government ID", rec.id_check.valid_id],
                ["Driver confirmed the name on the ID matches the order", rec.id_check.name_match],
                ["Driver confirmed the person is 21 or older", rec.id_check.age_21 && (rec.id_check.age ?? 21) >= 21],
              ].map(([k, ok]) => (
                <li key={k as string} className="flex items-center justify-between gap-4 py-2.5">
                  <span>{k}</span>
                  <Mark s={ok ? "pass" : "fail"} text={ok ? "Confirmed" : "Not confirmed"} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-[14px]">
            {delivered
              ? "No ID check was recorded: this order was marked delivered outside the driver app."
              : `Not performed: ${rec.problem?.text ?? "order not delivered"}${rec.problem?.at ? ` (${time(rec.problem.at)})` : ""}.`}
          </p>
        )}
      </Section>

      {/* 6. Vehicle */}
      <Section n={6} title="Delivery vehicle" cite="R9-18-312.01(A)(1)–(3)">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field k="Vehicle" v={v.description} />
          <Field k="Plate" v={v.plate} mono />
          <Field k="On the vehicle list as" v={v.unit} mono />
          <Field k="Retail value of this order" v={money(rec.retail_value)} mono />
        </dl>
      </Section>

      {/* 7. Compliance */}
      <Section n={7} title="Requirements" cite="A.A.C. Title 9, Ch. 18">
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
                    <Mark s={c.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* 8. End of trip */}
      <Section n={8} title="End of trip" cite="R9-18-312(F)–(G)">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Field k="Trip end time" v={t.end && stamp(t.end)} mono />
          <Field k="Changes to plan" v={null} />
          <Field k="Agent’s signature" v={null} />
          <Field k="Keep until" v={ymd(rec.retain_until)} mono />
        </dl>
      </Section>

      <footer className="border-t-2 border-[var(--color-ivory)] px-6 py-5 sm:px-10 print:px-0">
        <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">
          Kept by the licensee for at least two years and made available to the Arizona Department of Health Services on request (R9-18-312(G)).{L && ` Inspection requests: ${L.inspection_contact}.`}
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
