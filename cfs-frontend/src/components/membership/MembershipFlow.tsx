"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Lock, MessageCircle, ScanLine } from "lucide-react";
import { BANK_CONNECTED, PERSONA, PLANS, type Member } from "@/lib/data";
import { useSession } from "@/lib/session";
import { accountStep, formatPhone, keepJoining, readJoining, type Joining } from "@/lib/account";
import { DeliveryNote } from "@/components/DeliveryNote";
import { BirthDate, birthDateProblem } from "./BirthDate";
import { CodeForm, sendCode, type Confirmed } from "./CodeForm";
import { SignupHelp } from "./SignupHelp";
import { CaptureFrame, Checklist, FailCard, ResultCard, useDocCheck, verifyDocument, type DocResult } from "@/app/join/Verify";

/*
 * Joining Val: their details and a code texted to their mobile, their ID, and a plan. The server keeps
 * track of each step under a ticket and makes the account only once the number is confirmed and the ID
 * has passed (cfs-backend/app/api/account.py). Used on its own at /join and inline at checkout.
 */

const STEPS = ["Account", "Age and ID", "Plan"] as const;

function Field({ id, label, help, error, ...rest }: { id: string; label: string; help?: string; error?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      <input id={id} className="field" aria-invalid={!!error} aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined} {...rest} />
      {error ? <p id={`${id}-error`} role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p> : help && <p id={`${id}-help`} className="field-help">{help}</p>}
    </div>
  );
}

const ID_CHECKS = ["Reading your ID", "Finding your name and date of birth", "Matching them to what you entered", "Checking the barcode on the back", "Checking it hasn't expired", "Confirming your age"];

const READ_NOTE = "Read from your photos and checked against what you entered and the barcode on the back. The photos aren't stored.";

export function MembershipFlow({
  onDone,
  signInHref = "/signin",
  compact = false,
}: {
  onDone: () => void;
  signInHref?: string;
  /** Smaller headings, for use inside checkout. */
  compact?: boolean;
}) {
  const { signedInAs } = useSession();
  const [step, setStep] = useState(0);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [mobile, setMobile] = useState("");
  const [checked, setChecked] = useState(false); // problems on the account step show once they try to continue
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [request, setRequest] = useState(""); // a code was sent: ask for it
  const [joining, setJoining] = useState<Joining | null>(null); // the number is confirmed
  // ID photos and the check
  const [idFront, setIdFront] = useState<string | null>(null);
  const [idBack, setIdBack] = useState<string | null>(null);
  const [idRun, setIdRun] = useState(false);
  const [idResult, setIdResult] = useState<DocResult | null>(null);
  const idCheck = useDocCheck(ID_CHECKS, idRun, idResult);
  const [dob, setDob] = useState("");
  const dobOk = !birthDateProblem(dob);
  const [plan, setPlan] = useState("Yearly");
  const [valNumber, setValNumber] = useState("");

  useEffect(() => {
    // they confirmed their number on the sign-in page, or reloaded this one
    const j = readJoining();
    if (j) {
      setJoining(j);
      setMobile(j.phone);
    }
    fetch("/api/val/sms/info")
      .then((r) => r.json())
      .then((d) => d.nora_number && setValNumber(d.nora_number))
      .catch(() => {});
  }, []);
  const problems = {
    name: fullName.trim() ? "" : "Enter your full name.",
    email: !/^\S+@\S+\.\S+$/.test(email.trim()) ? "Enter an email address, like name@example.com." : "",
    mobile: mobile.replace(/\D/g, "").length === 10 ? "" : "Enter a 10-digit US mobile number.",
  };

  const idTry = useRef(0); // each check, so a slow answer about a replaced photo is ignored
  const runId = async (sample = false) => {
    const mine = ++idTry.current;
    setIdRun(true);
    setIdResult(null);
    const result = await verifyDocument({ ticket: joining?.ticket ?? "", name: fullName.trim(), dob, front: idFront, back: idBack, sample });
    if (mine === idTry.current) setIdResult(result);
  };
  // anything the ID was checked against changed: check it again
  const resetId = () => {
    idTry.current++;
    setIdRun(false);
    setIdResult(null);
  };

  const finish = (account: Member) => {
    keepJoining(null);
    signedInAs(account);
    onDone();
  };
  const onConfirmed = (c: Confirmed) => {
    setRequest("");
    if (c.account) return finish(c.account); // the number already has an account: they're signed in
    if (!c.ticket) return;
    const j = { ticket: c.ticket, phone: mobile, sampleId: c.sample_id };
    keepJoining(j);
    setJoining(j);
    setStep(1);
  };
  /** Their hour to finish ran out: the number has to be confirmed again. */
  const startOver = (message: string) => {
    keepJoining(null);
    setJoining(null);
    resetId();
    setStep(0);
    setError(message);
  };
  const next = async () => {
    setError("");
    if (step === 0) {
      const bad = (["name", "email", "mobile"] as const).find((k) => problems[k]);
      if (bad) {
        setChecked(true);
        document.getElementById(bad)?.focus();
        return;
      }
      if (joining?.phone === mobile) return setStep(1);
      setBusy(true);
      const r = await sendCode(mobile);
      setBusy(false);
      if (r.request) setRequest(r.request);
      else setError(r.message);
      return;
    }
    if (step === 1) return setStep(2);
    setBusy(true);
    const r = await accountStep<{ account: Member }>("join", { ticket: joining?.ticket ?? "", email: email.trim(), plan });
    setBusy(false);
    if (r.ok && r.account) finish(r.account);
    else if (/timed out/.test(r.message)) startOver(r.message);
    else setError(r.message);
  };
  const h1 = compact ? "display text-[34px] sm:text-[40px]" : "display text-[44px] sm:text-[52px]";

  return (
    <div className="flex flex-1 flex-col">
      <nav aria-label="Membership progress" className="w-full max-w-[560px]">
        <ol className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${STEPS.length}, minmax(0, 1fr))` }}>
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === step ? "step" : undefined}>
              <div className={`h-[3px] rounded-full transition-colors duration-300 ${i <= step ? "bg-[var(--color-brass)]" : "bg-[var(--color-hairline-strong)]"}`} />
              <p className={`mt-2.5 hidden text-[12px] sm:block ${i === step ? "text-[var(--color-ivory)]" : "text-[var(--color-faint)]"}`}>{s}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[13px] text-[var(--color-muted)] sm:hidden">
          Step {step + 1} of {STEPS.length} · {STEPS[step]}
        </p>
      </nav>

      <div key={request ? "code" : step} className="mt-10 w-full max-w-[560px] animate-[fade-up_300ms_var(--ease-out)_both]">
        {step === 0 && request && (
          <>
            <h1 className={h1}>Confirm your mobile</h1>
            <div className="mt-8 max-w-[420px]">
              <CodeForm phone={mobile} request={request} onRequest={setRequest} onConfirmed={onConfirmed} onBack={() => setRequest("")} />
            </div>
          </>
        )}

        {step === 0 && !request && (
          <>
            <h1 className={h1}>Create your account</h1>
            <p className="mt-3 text-[var(--color-muted)]">
              We&rsquo;ll use these to confirm your order and text you when it&rsquo;s on its way. Already a member?{" "}
              <Link href={signInHref} className="btn-text">Sign in</Link>
            </p>
            <SignupHelp
              onUse={(d) => {
                if (d.name) { setFullName(d.name); resetId(); }
                if (d.email) setEmail(d.email);
                if (d.mobile) setMobile(formatPhone(d.mobile));
              }}
            />
            <div className="mt-10 space-y-6">
              <Field id="name" label="Full name" autoComplete="name" value={fullName} onChange={(e) => { setFullName(e.target.value); resetId(); }} help="As it appears on your ID." error={checked ? problems.name : ""} />
              <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={checked ? problems.email : ""} />
              <Field id="mobile" label="Mobile number" type="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(formatPhone(e.target.value))} help={`We’ll text you a code. It’s how you sign in, and how ${PERSONA.name} knows you when you text.`} error={checked ? problems.mobile : ""} />
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <h1 className={h1}>Age and ID</h1>
            <p className="mt-3 text-[var(--color-muted)]">Members must be 21 or older. Your driver checks the same ID at the door.</p>
            <div className="mt-10 space-y-8">
              <BirthDate id="dob" value={dob} onChange={(iso) => { setDob(iso); resetId(); }} />
              <div className="grid gap-5 sm:grid-cols-2">
                <CaptureFrame
                  id="id-front"
                  label="Front of your ID"
                  image={idFront}
                  onImage={(u) => { setIdFront(u); resetId(); }}
                  scanning={idRun && !idCheck.finished}
                />
                <CaptureFrame
                  id="id-back"
                  label="Back of your ID (not needed for a passport)"
                  image={idBack}
                  onImage={(u) => { setIdBack(u); resetId(); }}
                  scanning={idRun && !idCheck.finished}
                />
              </div>
              {!idRun && (
                <div className="flex flex-wrap items-center gap-4">
                  <button className="btn btn-primary" disabled={!idFront || !dobOk} onClick={() => void runId()}>
                    <ScanLine size={17} aria-hidden /> Verify my ID
                  </button>
                  {joining?.sampleId && !idFront && (
                    // only a test site (texting in rehearsal mode) offers or accepts this
                    <button className="btn-text text-[14px] text-[var(--color-muted)]" disabled={!dobOk} onClick={() => void runId(true)}>
                      Use a sample ID (owners only)
                    </button>
                  )}
                </div>
              )}
              {idRun && (
                <div>
                  {!(idCheck.finished && !idResult?.ok) && <Checklist steps={ID_CHECKS} done={idCheck.done} />}
                  {idCheck.finished && idResult && (idResult.ok ? (
                    <ResultCard
                      title="ID verified"
                      rows={[
                        ["Name", idResult.fields?.name ?? "Not readable"],
                        ["Date of birth", idResult.fields?.date_of_birth ?? "Not readable"],
                        ["Age", idResult.fields?.age != null ? `${idResult.fields.age} · 21+ confirmed` : "Not readable"],
                        ["ID number", idResult.fields?.number ?? "Not readable"],
                        ["Expires", idResult.fields?.expires ?? "Not readable"],
                        ...(idResult.fields?.barcode ? [["Barcode", idResult.fields.barcode] as [string, string]] : []),
                      ]}
                      note={READ_NOTE}
                    />
                  ) : (
                    <FailCard title="We couldn't verify this ID" problems={idResult.problems} onRetry={() => (idResult.expired ? startOver(idResult.problems[0]) : resetId())} />
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <h1 className={h1}>Choose your plan</h1>
            <p className="mt-3 text-[var(--color-muted)]">Member pricing and free delivery* on both.{!BANK_CONNECTED && " Bank payment isn’t available yet, so nothing is charged today."}</p>
            <DeliveryNote className="mt-2" />
            <div className="mt-10 grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Plan">
              {PLANS.map((p) => (
                <button
                  key={p.name}
                  role="radio"
                  aria-checked={plan === p.name}
                  onClick={() => setPlan(p.name)}
                  className={`rounded-[var(--radius-card)] border p-6 text-left transition-colors ${
                    plan === p.name ? "border-[var(--color-brass)] bg-[var(--color-brass)]/8" : "border-[var(--color-hairline-strong)] hover:border-[var(--color-ivory)]/40"
                  }`}
                >
                  <span className="flex items-center justify-between">
                    <span className="display text-[26px]">{p.name}</span>
                    <span className={`grid size-5 place-items-center rounded-full border ${plan === p.name ? "border-[var(--color-brass)] bg-[var(--color-brass)] text-[var(--color-on-brass)]" : "border-[var(--color-hairline-strong)]"}`} aria-hidden>
                      {plan === p.name && <Check size={12} strokeWidth={3} />}
                    </span>
                  </span>
                  <span className="mt-4 flex items-baseline gap-2">
                    <span className="num text-[36px] leading-none">${p.perMonth % 1 ? p.perMonth.toFixed(2) : p.perMonth}</span>
                    <span className="text-[14px] text-[var(--color-muted)]">per month</span>
                  </span>
                  <span className="mt-2 block text-[13px] text-[var(--color-muted)]">{p.billed}</span>
                </button>
              ))}
            </div>
            <div className="mt-8 rounded-[var(--radius-card)] border border-[var(--color-hairline-strong)] p-5">
              <p className="flex items-center gap-2 text-[15px] font-medium">
                <MessageCircle size={17} strokeWidth={1.6} className="text-[var(--color-brass)]" aria-hidden /> Text {PERSONA.name} anytime
              </p>
              <p className="mt-1 text-[14px] text-[var(--color-muted)]">
                Save her number and text her to shop, reorder or check on a delivery. No login needed.
              </p>
              {valNumber && (
                <a href={`sms:${valNumber}`} className="num mt-4 inline-block text-[28px] leading-none tracking-tight hover:text-[var(--color-brass)]">
                  +1 {formatPhone(valNumber)}
                </a>
              )}
            </div>
          </>
        )}
      </div>

      {error && !request && <p role="alert" className="mt-8 w-full max-w-[560px] text-[14px] text-[var(--color-clay)]">{error}</p>}
      {!request && (
        <div className="mt-auto flex w-full max-w-[560px] items-center justify-between gap-4 pt-12">
          {step > 0 ? (
            <button className="btn btn-text text-[15px]" onClick={() => { setError(""); setStep(step - 1); }}>
              Back
            </button>
          ) : (
            <span />
          )}
          <button className="btn btn-lg btn-primary min-w-[180px]" disabled={busy || (step === 1 && !idCheck.passed)} onClick={() => void next()}>
            {step === STEPS.length - 1 ? (
              <>
                <Lock size={16} aria-hidden /> {busy ? "One moment…" : "Start membership"}
              </>
            ) : busy ? "One moment…" : "Continue"}
          </button>
        </div>
      )}
    </div>
  );
}
