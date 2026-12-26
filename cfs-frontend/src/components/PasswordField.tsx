"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

/** A password input with a show/hide button. `error` is announced and shown under the field. */
export function PasswordField({
  id, label, help, error, labelEnd, ...rest
}: { id: string; label: string; help?: string; error?: string; labelEnd?: React.ReactNode } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [shown, setShown] = useState(false);
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="field-label">{label}</label>
        {labelEnd}
      </div>
      <div className="relative">
        <input
          id={id}
          className="field"
          style={{ paddingRight: 52 }}
          type={shown ? "text" : "password"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={!!error}
          aria-describedby={note}
          {...rest}
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-controls={id}
          className="absolute inset-y-0 right-0 grid w-12 place-items-center text-[var(--color-muted)] transition-colors hover:text-[var(--color-ivory)]"
        >
          {shown ? <EyeOff size={18} strokeWidth={1.5} aria-hidden /> : <Eye size={18} strokeWidth={1.5} aria-hidden />}
        </button>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p>
      ) : help ? (
        <p id={`${id}-help`} className="field-help">{help}</p>
      ) : null}
    </div>
  );
}
