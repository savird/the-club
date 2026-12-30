"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Lock, MessageCircle, ScanLine } from "lucide-react";
import { BANK_CONNECTED, MEMBERSHIP_FREE, PERSONA, PLANS, type Member } from "@/lib/data";
import { useSession } from "@/lib/session";
import { accountStep, formatPhone } from "@/lib/account";
import { Field, PASSWORD_HELP, PasswordField } from "@/components/PasswordField";
import { DeliveryNote } from "@/components/DeliveryNote";
import { BirthDate, birthDateProblem } from "./BirthDate";
import { IdByPhone } from "./IdByPhone";
import { SignupHelp } from "./SignupHelp";
import { TextValCode, textHref } from "./TextValCode";
import { CaptureFrame, Checklist, FailCard, ResultCard, useDocCheck, verifyDocument, type DocResult } from "@/app/join/Verify";

/*
 * Joining Val: their details with a username and password, their ID, and a plan. The server keeps track of
 * each step under a ticket and makes the account only once the ID has passed (cfs-backend/app/api/account.py). Used on its own at /join and inline at checkout.
 */

const STEPS = ["Account", "Age and ID", "Plan"] as const;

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
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [checked, setChecked] = useState(false); // problems on the account step show once they try to continue
  const [refused, setRefused] = useState<Record<string, string>>({}); // what the server said about each field, until it changes
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [joining, setJoining] = useState<{ ticket: string; sampleId?: boolean; as: string } | null>(null); // the server took their details
  // ID photos and the check
  const [idFront, setIdFront] = useState<string | null>(null);
  const [idBack, setIdBack] = useState<string | null>(null);
  const [phonePassed, setPhonePassed] = useState(false); // their phone took the photos, and the ID passed
  const [idRun, setIdRun] = useState(false);
  const [idResult, setIdResult] = useState<DocResult | null>(null);
  const idCheck = useDocCheck(ID_CHECKS, idRun, idResult);
  const [dob, setDob] = useState("");
  const dobOk = !birthDateProblem(dob);
  const [plan, setPlan] = useState("Yearly");
  const [valNumber, setValNumber] = useState("");

  useEffect(() => {
    fetch("/api/val/sms/info")
      .then((r) => r.json())
      .then((d) => d.nora_number && setValNumber(d.nora_number))
      .catch(() => {});
  }, []);
  // the last step waits for a text from their number to Val, which the server listens for
  const [texted, setTexted] = useState(false);
  const ticket = joining?.ticket ?? "";
  useEffect(() => setTexted(false), [ticket]);
  const expired = useRef<(message: string) => void>(() => {});
  useEffect(() => { expired.current = startOver; });
  useEffect(() => {
    if (step !== 2 || texted || !ticket) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const r = await accountStep<{ came: boolean; number: string }>("text/state", { ticket });
      if (over) return;
      if (r.number) setValNumber(r.number);
      if (r.came) return setTexted(true);
      if (/timed out/.test(r.message)) return expired.current(r.message);
      timer = setTimeout(() => void ask(), 2000);
    };
    void ask();
    return () => { over = true; clearTimeout(timer); };
  }, [step, texted, ticket]);
  const problems = {
    name: fullName.trim() ? "" : "Enter your full name.",
    email: !/^\S+@\S+\.\S+$/.test(email.trim()) ? "Enter an email address, like name@example.com." : "",
    mobile: mobile.replace(/\D/g, "").length === 10 ? "" : "Enter a 10-digit US mobile number.",
    username: username.trim() ? "" : "Enter a username.",
    password: password ? "" : "Enter a password.",
    confirm: !confirm ? "Enter your password again." : confirm === password ? "" : "The passwords don’t match.",
  };
  type Key = keyof typeof problems;
  const problem = (k: Key) => (checked && problems[k]) || refused[k] || "";
  const FIELDS = ["name", "email", "mobile", "username", "password", "confirm"] as const;
  const typed = (k: Key, set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    setRefused((r) => ({ ...r, [k]: "" }));
  };
  /** Back on the first step, with what the server refused beside its field. */
  const refuse = (errors: Record<string, string>) => {
    const { phone, ...rest } = errors;
    const now: Record<string, string> = { ...rest, ...(phone ? { mobile: phone } : {}) };
    setRefused(now);
    setStep(0);
    setTimeout(() => document.getElementById(FIELDS.find((k) => now[k]) ?? "")?.focus());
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
    setPhonePassed(false);
    setIdRun(false);
    setIdResult(null);
  };

  const finish = (account: Member) => {
    signedInAs(account);
    onDone();
  };
  /** Their hour to finish ran out: the details have to be sent again. */
  const startOver = (message: string) => {
    setJoining(null);
    resetId();
    setStep(0);
    setError(message);
  };
  const next = async () => {
    setError("");
    if (step === 0) {
      const bad = FIELDS.find((k) => problems[k]);
      if (bad) {
        setChecked(true);
        document.getElementById(bad)?.focus();
        return;
      }
      const as = JSON.stringify([username, password, mobile]);
      if (joining?.as === as) return setStep(1);
      setBusy(true);
      const r = await accountStep<{ ticket: string; sample_id: boolean; errors: Record<string, string> }>("start", { username, password, confirm, phone: mobile, ticket: joining?.ticket ?? "" });
      setBusy(false);
      if (r.ok && r.ticket) {
        setJoining({ ticket: r.ticket, sampleId: r.sample_id, as });
        setStep(1);
      } else if (r.errors) refuse(r.errors);
      else setError(r.message);
      return;
    }
    if (step === 1) return setStep(2);
    setBusy(true);
    const r = await accountStep<{ account: Member; errors: Record<string, string> }>("join", { ticket: joining?.ticket ?? "", email: email.trim(), plan });
    setBusy(false);
    if (r.ok && r.account) finish(r.account);
    else if (r.errors) refuse(r.errors);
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

      <div key={step} className="mt-10 w-full max-w-[560px] animate-[fade-up_300ms_var(--ease-out)_both]">
        {step === 0 && (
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
            <form id="join-account" noValidate className="mt-10 space-y-6" onSubmit={(e) => { e.preventDefault(); if (!busy) void next(); }}>
              <Field id="name" label="Full name" autoComplete="name" value={fullName} onChange={(e) => { setFullName(e.target.value); resetId(); }} help="As it appears on your ID." error={problem("name")} />
              <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={typed("email", setEmail)} error={problem("email")} />
              <Field id="mobile" label="Mobile number" type="tel" autoComplete="tel" value={mobile} onChange={typed("mobile", (v) => setMobile(formatPhone(v)))} help={`For delivery updates, and how ${PERSONA.name} knows you when you text.`} error={problem("mobile")} />
              <Field id="username" label="Username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={30} value={username} onChange={typed("username", setUsername)} help="You’ll sign in with this. Capitals don’t matter." error={problem("username")} />
              <PasswordField id="password" label="Password" autoComplete="new-password" value={password} onChange={typed("password", setPassword)} help={PASSWORD_HELP} error={problem("password")} />
              <PasswordField id="confirm" label="Confirm password" autoComplete="new-password" value={confirm} onChange={typed("confirm", setConfirm)} error={problem("confirm")} />
            </form>
          </>
        )}

        {step === 1 && (
          <>
            <h1 className={h1}>Age and ID</h1>
            <p className="mt-3 text-[var(--color-muted)]">Members must be 21 or older. Your driver checks the same ID at the door.</p>
            <div className="mt-10 space-y-8">
              <BirthDate id="dob" value={dob} onChange={(iso) => { setDob(iso); resetId(); }} />
              {phonePassed && (
                <ResultCard
                  title="ID verified"
                  rows={[["Name", fullName.trim()], ["Date of birth", `${dob.slice(5, 7)}/${dob.slice(8)}/${dob.slice(0, 4)}`], ["Age", "21+ confirmed"]]}
                  note="Checked with your phone. The photos aren't stored."
                />
              )}
              {!phonePassed && !idRun && <IdByPhone ticket={joining?.ticket ?? ""} name={fullName.trim()} dob={dobOk ? dob : ""} onPassed={() => { resetId(); setPhonePassed(true); }} onGone={startOver} />}
              {!phonePassed && <div className="grid gap-5 sm:grid-cols-2">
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
              </div>}
              {!phonePassed && !idRun && (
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
            <p className="mt-3 text-[var(--color-muted)]">Member Discount and free delivery* on both.{!BANK_CONNECTED && !MEMBERSHIP_FREE && " Bank payment isn’t available yet, so nothing is charged today."}</p>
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
                    {MEMBERSHIP_FREE && <span className="sr-only">Was </span>}
                    <span className={`num leading-none ${MEMBERSHIP_FREE ? "text-[24px] text-[var(--color-muted)] line-through" : "text-[36px]"}`}>${p.perMonth % 1 ? p.perMonth.toFixed(2) : p.perMonth}</span>
                    {MEMBERSHIP_FREE && (
                      <>
                        <span className="sr-only">, now </span>
                        <span className="num text-[36px] leading-none">$0</span>
                      </>
                    )}
                    <span className="text-[14px] text-[var(--color-muted)]">per month</span>
                  </span>
                  {!MEMBERSHIP_FREE && <span className="mt-2 block text-[13px] text-[var(--color-muted)]">{p.billed}</span>}
                </button>
              ))}
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-between gap-6 rounded-[var(--radius-card)] border border-[var(--color-ivory)] p-5">
              <div className="min-w-0 flex-1 basis-[240px]">
                {valNumber ? (
                  <p role="status" className="text-[22px] leading-snug font-bold sm:text-[24px]" data-text-val>
                    {texted ? <span className="flex items-center gap-2.5"><Check size={24} strokeWidth={3} className="shrink-0 text-[var(--color-sage)]" aria-hidden /> Got your text</span> : `Scan the QR code and send a text to ${PERSONA.name} to complete your membership.`}
                  </p>
                ) : (
                  <p className="flex items-center gap-2 text-[15px] font-medium">
                    <MessageCircle size={17} strokeWidth={1.6} className="text-[var(--color-brass)]" aria-hidden /> Text {PERSONA.name} anytime
                  </p>
                )}
                {valNumber && !texted && (
                  <p className="mt-3 text-[15px]">
                    Send it from {formatPhone(mobile)}. She can&rsquo;t text you until you do.<span className="sm:hidden"> On this phone, just tap her number.</span>
                  </p>
                )}
                {(!valNumber || texted) && (
                  <p className="mt-1 text-[14px] text-[var(--color-muted)]">
                    Save her number and text her to shop, reorder or check on a delivery. No login needed.
                  </p>
                )}
                {valNumber && (
                  <a href={textHref(valNumber)} className="num mt-4 inline-block text-[28px] leading-none tracking-tight hover:text-[var(--color-brass)]">
                    +1 {formatPhone(valNumber)}
                  </a>
                )}
              </div>
              {valNumber && <TextValCode number={valNumber} className="mx-auto sm:mx-0" />}
            </div>
          </>
        )}
      </div>

      {error && <p role="alert" className="mt-8 w-full max-w-[560px] text-[14px] text-[var(--color-clay)]">{error}</p>}
      <div className="mt-auto flex w-full max-w-[560px] items-center justify-between gap-4 pt-12">
        {step > 0 ? (
          <button className="btn btn-text text-[15px]" onClick={() => { setError(""); setStep(step - 1); }}>
            Back
          </button>
        ) : (
          <span />
        )}
        <button className="btn btn-lg btn-primary min-w-[180px]" disabled={busy || (step === 1 && !idCheck.passed && !phonePassed) || (step === 2 && !texted)} {...(step === 0 ? { type: "submit" as const, form: "join-account" } : { onClick: () => void next() })}>
          {step === STEPS.length - 1 ? (
            <>
              <Lock size={16} aria-hidden /> {busy ? "One moment…" : "Start membership"}
            </>
          ) : busy ? "One moment…" : "Continue"}
        </button>
      </div>
    </div>
  );
}
