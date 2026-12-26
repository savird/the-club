"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Lock, MessageCircle, ScanLine } from "lucide-react";
import { MEMBERS, DEFAULT_MEMBER, PERSONA, PLANS } from "@/lib/data";
import { useSession } from "@/lib/session";
import { DeliveryNote } from "@/components/DeliveryNote";
import { PasswordField } from "@/components/PasswordField";
import { BirthDate, birthDateProblem } from "./BirthDate";
import { SignupHelp } from "./SignupHelp";
import { BankLink } from "@/app/join/BankLink";
import { ArizonaCheck, AZ_CHECKS } from "@/app/join/ArizonaCheck";
import { CaptureFrame, Checklist, FailCard, ResultCard, SampleId, useChecks, useDocCheck, verifyDocument, type DocResult } from "@/app/join/Verify";

/*
 * Joining Val: account, ID, the state eligibility check
 * (AZDHS, simulated), bank, plan. The plan step registers the member's mobile so they can text Val.
 * Used on its own at /join and inline at checkout, where it is the gate before the order.
 */

const ALL_STEPS = ["Account", "Age and ID", "Arizona check", "Bank", "Plan"] as const;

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

// What the sample documents say, for presenting without a real card.
const SAMPLE_ID: DocResult = {
  ok: true, problems: [], sample: true,
  fields: { name: "Scott Barker", date_of_birth: "April 18, 1991", age: 35, number: "••••4417", expires: "April 18, 2031", barcode: "Matches the front" },
};
const READ_NOTE = "Read from your photos and checked against what you entered and the barcode on the back. The photos aren't stored.";
const digits = (s: string) => s.replace(/\D/g, "").slice(-10);
const pretty = (s: string) => {
  const d = digits(s);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : s;
};


export function MembershipFlow({
  onDone,
  skipAccount = false,
  signInHref = "/signin",
  compact = false,
}: {
  onDone: () => void;
  /** Already signed in: start at ID. */
  skipAccount?: boolean;
  signInHref?: string;
  /** Smaller headings, for use inside checkout. */
  compact?: boolean;
}) {
  const STEPS = skipAccount ? ALL_STEPS.slice(1) : ALL_STEPS;
  const offset = skipAccount ? 1 : 0;
  const { join } = useSession();
  const [step, setStep] = useState(0);
  const [bank, setBank] = useState<string | null>(null);
  const onLinked = useCallback((summary: string | null) => setBank(summary), []);
  // ID capture and the simulated check
  const [idFront, setIdFront] = useState<string | null>(null);
  const [idBack, setIdBack] = useState<string | null>(null);
  const [idSample, setIdSample] = useState(false);
  const [idRun, setIdRun] = useState(false);
  const [idResult, setIdResult] = useState<DocResult | null>(null);
  const idCheck = useDocCheck(ID_CHECKS, idRun, idResult);
  // what the member typed, which the ID must match
  const [fullName, setFullName] = useState("Scott Barker");
  const [dob, setDob] = useState("1991-04-18");
  const idReady = (idSample || !!idFront) && !birthDateProblem(dob); // the back is needed for a license or state ID (its barcode), not a passport
  const [email, setEmail] = useState("scott@gmail.com");
  const [password, setPassword] = useState("clubdemo2026");
  const [confirm, setConfirm] = useState("clubdemo2026");
  const [checked, setChecked] = useState(false); // problems on the account step show once they try to continue
  const [confirmLeft, setConfirmLeft] = useState(false); // ...or, for the second password, once they leave it
  const [plan, setPlan] = useState("Yearly");
  // state eligibility (AZDHS) runs by itself when the step opens
  const [stateRun, setStateRun] = useState(false);
  const stateCheck = useChecks(AZ_CHECKS, stateRun, 900);
  // the mobile number Val will recognize when they text her
  const [mobile, setMobile] = useState("");
  const [valNumber, setValNumber] = useState("");
  const [finishing, setFinishing] = useState(false);

  const at = step + offset; // index into ALL_STEPS
  useEffect(() => {
    if (at === 2) setStateRun(true);
  }, [at]);
  useEffect(() => {
    fetch("/api/val/sms/info")
      .then((r) => r.json())
      .then((d) => d.nora_number && setValNumber(d.nora_number))
      .catch(() => {});
  }, []);
  const problems = {
    name: fullName.trim() ? "" : "Enter your full name.",
    email: !/^\S+@\S+\.\S+$/.test(email.trim()) ? "Enter an email address, like name@example.com." : "",
    password: password ? "" : "Create a password.",
    confirm: !confirm ? "Type your password again." : confirm !== password ? "These passwords don’t match. Type the same password in both fields." : "",
  };
  // someone else's account: they sign in to it, not join as it (the prefilled demo account is fine)
  const taken = MEMBERS.some((m) => m.id !== DEFAULT_MEMBER.id && m.email.toLowerCase() === email.trim().toLowerCase());
  const accountOk = !taken && !Object.values(problems).some(Boolean);
  const canNext =
    at === 1 ? idCheck.passed : at === 2 ? stateCheck.finished : at === 3 ? !!bank : true;

  const idTry = useRef(0); // each check, so a slow answer about a replaced photo is ignored
  const runId = async () => {
    const mine = ++idTry.current;
    setIdRun(true);
    setIdResult(null);
    const result = idSample || !idFront ? SAMPLE_ID : await verifyDocument("id", idFront, fullName, dob, idBack);
    if (mine === idTry.current) setIdResult(result);
  };
  // anything the ID was checked against changed: check it again, and the state eligibility after it
  const resetId = () => {
    idTry.current++;
    setIdRun(false);
    setIdResult(null);
    setStateRun(false);
  };

  const finish = async () => {
    setFinishing(true);
    if (digits(mobile).length === 10) {
      try {
        localStorage.setItem("club-phone", digits(mobile));
      } catch {}
      // register the number so texts from it reach Val as this member; never block joining on it
      await Promise.race([
        fetch("/api/val/sms/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: mobile }) }).catch(() => {}),
        new Promise((r) => setTimeout(r, 2500)),
      ]);
    }
    const [first, ...rest] = fullName.trim().split(/\s+/);
    // sign in as the person who just joined; a page that calls join() again afterwards keeps these details
    if (!skipAccount) join({ first, last: rest.join(" "), email: email.trim(), phone: mobile.trim() ? pretty(mobile) : "" });
    onDone();
  };
  const next = () => {
    if (at === 0 && !accountOk) {
      setChecked(true);
      const bad = taken ? "email" : (["name", "email", "password", "confirm"] as const).find((k) => problems[k]);
      document.getElementById(bad === "confirm" ? "password-confirm" : bad!)?.focus();
      return;
    }
    if (step === STEPS.length - 1) finish();
    else setStep(step + 1);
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

      <div key={step} className="mt-10 w-full max-w-[560px] animate-[fade-up_300ms_var(--ease-out)_both]">
        {at === 0 && (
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
                if (d.mobile) setMobile(d.mobile);
              }}
            />
            <div className="mt-10 space-y-6">
              <Field id="name" label="Full name" autoComplete="name" value={fullName} onChange={(e) => { setFullName(e.target.value); resetId(); }} help="As it appears on your ID." error={checked ? problems.name : ""} />
              <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={checked ? problems.email : ""} />
              {taken && (
                <p role="alert" className="!mt-2 text-[13px] text-[var(--color-clay)]">
                  That email already has an account. <Link href={signInHref} className="underline underline-offset-4">Sign in instead</Link>
                </p>
              )}
              <Field id="mobile" label="Mobile number" type="tel" autoComplete="tel" placeholder="+1 (602) 697-3300" value={mobile} onChange={(e) => setMobile(e.target.value)} help={`${PERSONA.name}, your concierge, will recognize you when you text from this number.`} />
              <PasswordField id="password" label="Create a password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} help="Demo only. Your password isn’t stored." error={checked ? problems.password : ""} />
              <PasswordField
                id="password-confirm"
                label="Confirm your password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onBlur={() => setConfirmLeft(true)}
                error={checked || (confirmLeft && confirm) ? problems.confirm : ""}
              />
            </div>
          </>
        )}

        {at === 1 && (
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
                  onImage={(u) => { setIdFront(u); setIdSample(false); resetId(); }}
                  scanning={idRun && !idCheck.finished}
                  sample={idSample ? <SampleId /> : undefined}
                />
                <CaptureFrame
                  id="id-back"
                  label="Back of your ID (not needed for a passport)"
                  image={idBack}
                  onImage={(u) => { setIdBack(u); setIdSample(false); resetId(); }}
                  scanning={idRun && !idCheck.finished}
                  sample={idSample ? <SampleId back /> : undefined}
                />
              </div>
              {!idRun && (
                <div className="flex flex-wrap items-center gap-4">
                  <button className="btn btn-primary" disabled={!idReady} onClick={runId}>
                    <ScanLine size={17} aria-hidden /> Verify my ID
                  </button>
                  {!idSample && !idFront && (
                    <button className="btn-text text-[14px] text-[var(--color-muted)]" onClick={() => setIdSample(true)}>
                      Use a sample ID for the demo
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
                      note={idResult.sample ? "Sample ID for the demo." : READ_NOTE}
                    />
                  ) : (
                    <FailCard title="We couldn't verify this ID" problems={idResult.problems} onRetry={resetId} />
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {at === 2 && (
          <>
            <h1 className={h1}>Arizona check</h1>
            <p className="mt-3 text-[var(--color-muted)]">
              Arizona requires us to confirm your ID is valid and that you&rsquo;re eligible before your first order. This takes a few seconds.
            </p>
            <ArizonaCheck id={idResult} name={fullName} done={stateCheck.done} />
          </>
        )}

        {at === 3 && (
          <>
            <h1 className={h1}>Link your bank</h1>
            <p className="mt-3 text-[var(--color-muted)]">Orders are paid straight from your checking account. No cards, no cash at the door.</p>
            <div className="mt-10">
              <BankLink onLinked={onLinked} />
            </div>
          </>
        )}

        {at === 4 && (
          <>
            <h1 className={h1}>Choose your plan</h1>
            <p className="mt-3 text-[var(--color-muted)]">Member pricing and free delivery* on both. The fee is paid from the bank you just linked.</p>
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
                  +1 {pretty(valNumber)}
                </a>
              )}
            </div>
          </>
        )}
      </div>

      <div className="mt-auto flex w-full max-w-[560px] items-center justify-between gap-4 pt-12">
        {step > 0 ? (
          <button
            className="btn btn-text text-[15px]"
            onClick={() => setStep(step - 1)}
          >
            Back
          </button>
        ) : (
          <span />
        )}
        <button
          className="btn btn-lg btn-primary min-w-[180px]"
          disabled={!canNext || finishing}
          onClick={next}
        >
          {step === STEPS.length - 1 ? (
            <>
              <Lock size={16} aria-hidden /> Start membership
            </>
          ) : (
            "Continue"
          )}
        </button>
      </div>
    </div>
  );
}
