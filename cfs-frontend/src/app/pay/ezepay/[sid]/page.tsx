"use client";

// eZePay payment page — a MOCK of eZePay's hosted, Val-branded payment page (the "secure hand-off").
// The member approves an ACH debit from their enrolled bank account (or another account); eZePay
// posts the payment back to Val (signed, real time) and sends the member back to their order.
// Test mode: no bank is contacted. Deliberately styled as a separate, bank-hosted page.
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";
import { BANK_CONNECTED } from "@/lib/data";

type Session = {
  id: string;
  order: string;
  amount: number;
  status: "open" | "paid";
  channel: string;
  return_path: string;
  payee: string;
  member_first: string;
  enrolled: { label: string; bank: string } | null;
  order_summary: { id: string; lines: { id: string; name: string; qty: number }[]; total: number; tip: number; day?: string; slot?: string; address_label?: string };
};
type Payment = { id: string; status: string; account: string; amount: number; trace: string };

const T = {
  en: {
    secure: "Secure payment", test: "Test mode", paying: "Payment to", invoice: "Invoice", order: "Order", amount: "Amount due",
    summary: "Summary", detailed: "Detailed", items: "items", tip: "includes driver tip", method: "Pay from",
    enrolled: "Enrolled account", other: "Use a different bank account", routing: "Routing number", account: "Account number",
    checking: "Checking", savings: "Savings",
    agree: (amt: string, payee: string) => `I authorize ${payee} to debit ${amt} from the account above by ACH, one time, today. I can revoke this before it settles by contacting ${payee}.`,
    pay: (amt: string) => `Authorize ${amt}`, working: "Authorizing…", done: "Payment authorized", pending: "ACH debit pending · settles in 1–2 business days",
    back: "Returning you to Val…", backNow: "Back to Val", ref: "Confirmation", val: "Val is paying with your enrolled account",
    expired: "This payment link has expired or was already used.", already: "This order is already paid.",
    foot: "eZePay is a receivables service of Western Alliance Bank, Member FDIC. Card and bank details are held by the bank, never by the merchant.",
  },
  es: {
    secure: "Pago seguro", test: "Modo de prueba", paying: "Pago a", invoice: "Factura", order: "Pedido", amount: "Importe a pagar",
    summary: "Resumen", detailed: "Detallado", items: "artículos", tip: "incluye propina", method: "Pagar desde",
    enrolled: "Cuenta inscrita", other: "Usar otra cuenta bancaria", routing: "Número de ruta", account: "Número de cuenta",
    checking: "Corriente", savings: "Ahorros",
    agree: (amt: string, payee: string) => `Autorizo a ${payee} a debitar ${amt} de la cuenta indicada por ACH, una sola vez, hoy. Puedo revocarlo antes de que se liquide contactando a ${payee}.`,
    pay: (amt: string) => `Autorizar ${amt}`, working: "Autorizando…", done: "Pago autorizado", pending: "Débito ACH pendiente · se liquida en 1–2 días hábiles",
    back: "Volviendo a Val…", backNow: "Volver a Val", ref: "Confirmación", val: "Val está pagando con tu cuenta inscrita",
    expired: "Este enlace de pago caducó o ya se usó.", already: "Este pedido ya está pagado.",
    foot: "eZePay es un servicio de cobros de Western Alliance Bank, miembro de FDIC. Los datos bancarios los guarda el banco, nunca el comercio.",
  },
};

const money = (n: number) => `$${n.toFixed(2)}`;

function PayPage() {
  const { sid } = useParams<{ sid: string }>();
  const q = useSearchParams();
  const router = useRouter();
  const auto = q.get("auto") === "1";
  const [lang, setLang] = useState<"en" | "es">("en");
  const t = T[lang];
  const [s, setS] = useState<Session | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [useOther, setUseOther] = useState(false);
  const [routing, setRouting] = useState("");
  const [acct, setAcct] = useState("");
  const [type, setType] = useState<"checking" | "savings">("checking");
  const [agree, setAgree] = useState(false);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paid, setPaid] = useState<Payment | null>(null);
  const autoRan = useRef(false);

  useEffect(() => {
    fetch(`/api/ezepay/sessions/${encodeURIComponent(sid)}`, { cache: "no-store" })
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => ({})))?.message || "expired"))))
      .then((d: Session) => {
        setS(d);
        if (!d.enrolled) setUseOther(true);
      })
      .catch(() => setErr(T.en.expired));
  }, [sid]);

  const submit = async () => {
    if (!s) return;
    setBusy(true);
    setErr(null);
    const r = await fetch(`/api/ezepay/sessions/${encodeURIComponent(s.id)}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agree: true, account: useOther ? { routing, account: acct, type } : "enrolled" }),
    }).catch(() => null);
    const body = r ? await r.json().catch(() => null) : null;
    if (!r || !r.ok) {
      setBusy(false);
      setErr(body?.message || "The bank couldn't be reached. Try again.");
      return;
    }
    setPaid(body.payment);
    setBusy(false);
    window.setTimeout(() => router.push(body.return_path || `/orders/${s.order}`), 2600);
  };

  // Val placed the order: approve with the enrolled account after a beat, so it's visible
  useEffect(() => {
    if (!auto || !s || autoRan.current || s.status === "paid" || !s.enrolled) return;
    autoRan.current = true;
    const a = window.setTimeout(() => setAgree(true), 900);
    const b = window.setTimeout(() => void submit(), 2100);
    return () => { window.clearTimeout(a); window.clearTimeout(b); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, s]);

  const amt = s ? money(s.amount) : "";
  const canPay = !!s && agree && !busy && (!useOther || (routing.replace(/\D/g, "").length === 9 && acct.replace(/\D/g, "").length >= 4));

  return (
    <div className="min-h-dvh bg-[#eef1f5] font-[family-name:var(--font-inter)] text-[#1b2533]">
      <header className="border-b border-[#d7dde6] bg-[#0f2a47] text-white">
        <div className="mx-auto flex max-w-[960px] items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-[19px] font-semibold tracking-tight">eZe<span className="text-[#7fb2e5]">Pay</span></span>
            <span className="hidden text-[12px] text-white/70 sm:inline">· {t.secure}</span>
            <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-white/70"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          </div>
          <div className="flex items-center gap-3">
            <span className="rounded-full bg-[#f5b942] px-2 py-0.5 text-[11px] font-semibold tracking-wide text-[#3b2a00] uppercase">{t.test}</span>
            <button className="text-[12px] text-white/80 underline-offset-2 hover:underline" onClick={() => setLang(lang === "en" ? "es" : "en")}>
              {lang === "en" ? "Español" : "English"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[960px] gap-5 px-4 py-6 md:grid-cols-[1fr_360px] md:py-10">
        {!s && !err && <div className="h-64 animate-pulse rounded-lg bg-white" />}
        {err && !s && (
          <div className="rounded-lg bg-white p-6 text-[15px] shadow-sm md:col-span-2">{err}</div>
        )}

        {s && (
          <>
            <section className="rounded-lg bg-white p-5 shadow-sm md:p-7">
              <div className="flex items-center gap-3">
                <span className="grid size-11 place-items-center rounded-full bg-[#111111] font-[family-name:var(--font-cormorant)] text-[22px] text-[#f3f0e9]">V</span>
                <div>
                  <p className="text-[12px] tracking-wide text-[#5b6778] uppercase">{t.paying}</p>
                  <p className="text-[17px] font-semibold">{s.payee}</p>
                </div>
              </div>

              {paid ? (
                <div className="mt-8" role="status">
                  <div className="flex items-center gap-3">
                    <span className="grid size-10 place-items-center rounded-full bg-[#1f8a4c] text-white">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="M5 12l5 5L20 7" /></svg>
                    </span>
                    <div>
                      <p className="text-[20px] font-semibold">{t.done}</p>
                      <p className="text-[14px] text-[#5b6778]">{t.pending}</p>
                    </div>
                  </div>
                  <dl className="mt-6 grid grid-cols-2 gap-y-2 text-[14px]">
                    <dt className="text-[#5b6778]">{t.ref}</dt><dd className="text-right font-mono">{paid.id}</dd>
                    <dt className="text-[#5b6778]">{t.amount}</dt><dd className="text-right">{money(paid.amount)}</dd>
                    <dt className="text-[#5b6778]">{t.method}</dt><dd className="text-right">{paid.account}</dd>
                    <dt className="text-[#5b6778]">ACH trace</dt><dd className="text-right font-mono text-[12px]">{paid.trace}</dd>
                  </dl>
                  <p className="mt-6 text-[14px] text-[#5b6778]">{t.back}</p>
                  <button className="mt-3 rounded-md border border-[#c4ccd8] px-4 py-2 text-[14px]" onClick={() => router.push(s.return_path)}>{t.backNow}</button>
                </div>
              ) : s.status === "paid" ? (
                <div className="mt-8 text-[15px]">
                  <p>{t.already}</p>
                  <button className="mt-4 rounded-md border border-[#c4ccd8] px-4 py-2 text-[14px]" onClick={() => router.push(s.return_path)}>{t.backNow}</button>
                </div>
              ) : (
                <form className="mt-7" onSubmit={(e) => { e.preventDefault(); if (canPay) void submit(); }}>
                  {auto && s.enrolled && (
                    <p className="mb-4 rounded-md bg-[#f3f0e9] px-3 py-2 text-[13px] text-[#3a342c]">{t.val}</p>
                  )}
                  <fieldset>
                    <legend className="text-[13px] font-semibold tracking-wide text-[#5b6778] uppercase">{t.method}</legend>
                    {s.enrolled && (
                      <label className={`mt-3 flex cursor-pointer items-center gap-3 rounded-md border p-3 ${!useOther ? "border-[#0f2a47] ring-1 ring-[#0f2a47]" : "border-[#d7dde6]"}`}>
                        <input type="radio" name="acct" checked={!useOther} onChange={() => setUseOther(false)} className="accent-[#0f2a47]" />
                        <span className="grid size-9 place-items-center rounded bg-[#e7edf5] text-[#0f2a47]">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 10h18M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18M12 3l9 5H3l9-5z" /></svg>
                        </span>
                        <span>
                          <span className="block text-[15px] font-medium">{s.enrolled.label}</span>
                          <span className="block text-[12px] text-[#5b6778]">{s.enrolled.bank} · {t.enrolled}</span>
                        </span>
                      </label>
                    )}
                    <label className={`mt-2 flex cursor-pointer items-center gap-3 rounded-md border p-3 ${useOther ? "border-[#0f2a47] ring-1 ring-[#0f2a47]" : "border-[#d7dde6]"}`}>
                      <input type="radio" name="acct" checked={useOther} onChange={() => setUseOther(true)} className="accent-[#0f2a47]" />
                      <span className="text-[15px]">{t.other}</span>
                    </label>
                    {useOther && (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <label className="text-[13px] text-[#5b6778]">{t.routing}
                          <input inputMode="numeric" maxLength={9} value={routing} onChange={(e) => setRouting(e.target.value.replace(/\D/g, ""))} placeholder="021000021" className="mt-1 w-full rounded-md border border-[#c4ccd8] px-3 py-2 text-[15px] text-[#1b2533]" />
                        </label>
                        <label className="text-[13px] text-[#5b6778]">{t.account}
                          <input inputMode="numeric" maxLength={17} value={acct} onChange={(e) => setAcct(e.target.value.replace(/\D/g, ""))} className="mt-1 w-full rounded-md border border-[#c4ccd8] px-3 py-2 text-[15px] text-[#1b2533]" />
                        </label>
                        <div className="flex gap-4 text-[14px] sm:col-span-2">
                          {(["checking", "savings"] as const).map((k) => (
                            <label key={k} className="flex items-center gap-2"><input type="radio" name="type" checked={type === k} onChange={() => setType(k)} className="accent-[#0f2a47]" />{t[k]}</label>
                          ))}
                        </div>
                      </div>
                    )}
                  </fieldset>

                  <label className="mt-6 flex items-start gap-3 text-[13px] leading-snug text-[#3d4857]">
                    <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 size-4 accent-[#0f2a47]" />
                    <span>{t.agree(amt, s.payee)}</span>
                  </label>

                  {err && <p className="mt-4 text-[14px] text-[#b42318]" role="alert">{err}</p>}

                  <button type="submit" disabled={!canPay} className="mt-6 w-full rounded-md bg-[#0f2a47] py-3.5 text-[16px] font-semibold text-white disabled:opacity-40">
                    {busy ? t.working : t.pay(amt)}
                  </button>
                </form>
              )}
            </section>

            <aside className="h-fit rounded-lg bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-semibold tracking-wide text-[#5b6778] uppercase">{t.invoice}</p>
                <div className="flex rounded-md border border-[#d7dde6] text-[12px]">
                  <button className={`px-2 py-1 ${!detail ? "bg-[#0f2a47] text-white" : ""}`} onClick={() => setDetail(false)}>{t.summary}</button>
                  <button className={`px-2 py-1 ${detail ? "bg-[#0f2a47] text-white" : ""}`} onClick={() => setDetail(true)}>{t.detailed}</button>
                </div>
              </div>
              <p className="mt-3 text-[14px]">{t.order} <span className="font-mono">{s.order_summary.id}</span></p>
              <p className="text-[13px] text-[#5b6778]">
                {s.order_summary.lines.reduce((n, l) => n + l.qty, 0)} {t.items}
                {s.order_summary.day ? ` · ${s.order_summary.day} ${s.order_summary.slot ?? ""}` : ""}
              </p>
              {detail && (
                <ul className="mt-3 divide-y divide-[#eef1f5] text-[14px]">
                  {s.order_summary.lines.map((l) => (
                    <li key={l.id} className="flex justify-between py-2"><span>{l.name}</span><span className="text-[#5b6778]">× {l.qty}</span></li>
                  ))}
                </ul>
              )}
              <div className="mt-4 flex items-baseline justify-between border-t border-[#d7dde6] pt-4">
                <span className="text-[14px] text-[#5b6778]">{t.amount}</span>
                <span className="text-[28px] font-semibold tabular-nums">{amt}</span>
              </div>
              {s.order_summary.tip > 0 && <p className="text-right text-[12px] text-[#5b6778]">{t.tip} {money(s.order_summary.tip)}</p>}
            </aside>
          </>
        )}
      </main>
      <footer className="mx-auto max-w-[960px] px-4 pb-10 text-[11px] leading-relaxed text-[#6b7686]">
        {t.foot} Demo: test mode, no bank is contacted and no money moves.
      </footer>
    </div>
  );
}

/** No bank is connected: a payment link must not show an account or look like it can take money. */
function NotAvailable() {
  return (
    <main className="container-club grid min-h-dvh content-center py-16">
      <h1 className="display text-[40px]">Bank payment isn&rsquo;t available yet</h1>
      <p className="mt-4 max-w-[52ch] text-[var(--color-muted)]">No bank account is linked and nothing has been charged.</p>
      <p className="mt-8"><Link href="/shop" className="btn btn-primary">Back to the shop</Link></p>
    </main>
  );
}

export default function Page() {
  if (!BANK_CONNECTED) return <NotAvailable />;
  return (
    <Suspense fallback={null}>
      <PayPage />
    </Suspense>
  );
}
