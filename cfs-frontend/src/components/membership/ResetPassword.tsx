"use client";

import { useState } from "react";
import type { Member } from "@/lib/data";
import { accountStep, formatPhone } from "@/lib/account";
import { Field, PASSWORD_HELP, PasswordField } from "@/components/PasswordField";

type Errors = Record<string, string>;

/**
 * Getting back in: a code texted to the account's number, then a new password. Accounts from before there
 * were passwords pick their username here too.
 */
export function ResetPassword({ onDone, onBack }: { onDone: (a: Member) => void; onBack: () => void }) {
  const [phone, setPhone] = useState("");
  const [request, setRequest] = useState(""); // a code was asked for
  const [code, setCode] = useState("");
  const [allowed, setAllowed] = useState<{ reset: string; username: string } | null>(null); // the code was right
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [note, setNote] = useState("");

  const run = async <T,>(step: string, body: unknown, field: string) => {
    setBusy(true);
    setErrors({});
    setNote("");
    const r = await accountStep<T & { errors: Errors }>(step, body);
    setBusy(false);
    if (r.ok) return r;
    setErrors(r.errors ?? { [field]: r.message });
    return null;
  };
  const ask = async () => {
    const r = await run<{ request: string }>("code", { phone }, "phone");
    if (r?.request) setRequest(r.request);
    return !!r;
  };

  return (
    <form
      className="mt-8 space-y-5"
      data-reset
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!request) return void ask();
        if (!allowed) {
          const r = await run<{ reset: string; username: string }>("verify", { phone, request, code }, "code");
          if (r?.reset) setAllowed({ reset: r.reset, username: r.username ?? "" });
          return;
        }
        if (password !== confirm) return setErrors({ confirm: "The passwords don't match." });
        const r = await run<{ account: Member }>("password", { reset: allowed.reset, username, password, confirm }, "form");
        if (r?.account) onDone(r.account);
      }}
    >
      {!request ? (
        <Field id="reset-phone" label="Mobile number" type="tel" autoComplete="tel" autoFocus value={phone} error={errors.phone} help="The number on your account. Val texts it a code." onChange={(e) => { setPhone(formatPhone(e.target.value)); setErrors({}); }} />
      ) : !allowed ? (
        <>
          <p role="status" className="text-[14px] text-[var(--color-muted)]">If <span className="tnum text-[var(--color-ivory)]">{phone}</span> is on an account, Val just texted it a 6-digit code.</p>
          <Field id="reset-code" label="Code" className="field tnum" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} error={errors.code ?? errors.phone} help={note} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setErrors({}); }} />
        </>
      ) : (
        <>
          {allowed.username ? (
            <p className="text-[14px] text-[var(--color-muted)]">Your username is <span className="font-medium text-[var(--color-ivory)]">{allowed.username}</span>.</p>
          ) : (
            <Field id="reset-username" label="Choose a username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus maxLength={30} value={username} error={errors.username} help="You’ll sign in with this and your password." onChange={(e) => { setUsername(e.target.value); setErrors({}); }} />
          )}
          <input type="hidden" autoComplete="username" value={allowed.username || username} readOnly />
          <PasswordField id="reset-password" label="New password" autoComplete="new-password" value={password} error={errors.password} help={PASSWORD_HELP} onChange={(e) => { setPassword(e.target.value); setErrors({}); }} />
          <PasswordField id="reset-confirm" label="Confirm password" autoComplete="new-password" value={confirm} error={errors.confirm} onChange={(e) => { setConfirm(e.target.value); setErrors({}); }} />
          {errors.form && <p role="alert" className="text-[13px] text-[var(--color-clay)]">{errors.form}</p>}
        </>
      )}
      <button className="btn btn-lg btn-primary w-full" disabled={busy || (!!request && !allowed && code.length < 6)}>
        {busy ? "One moment…" : !request ? "Text me a code" : !allowed ? "Continue" : "Save and sign in"}
      </button>
      <div className="flex justify-between gap-4">
        <button type="button" className="btn-text text-[13px]" onClick={onBack}>Back to sign in</button>
        {request && !allowed && (
          <button type="button" className="btn-text text-[13px]" disabled={busy} onClick={async () => { if (await ask()) { setCode(""); setNote("If 30 seconds have passed since the last code, a new one is on its way."); } }}>Send a new code</button>
        )}
      </div>
    </form>
  );
}
