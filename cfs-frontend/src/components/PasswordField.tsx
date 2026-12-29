"use client";

import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";

/** A labeled input with its help or error under it. */
export function Field({ id, label, help, error, after, ...rest }: { id: string; label: string; help?: ReactNode; error?: string; after?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      <div className="relative">
        <input id={id} className={`field ${after ? "!pr-12" : ""}`} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined} {...rest} />
        {after}
      </div>
      {error ? <p id={`${id}-error`} role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p> : help && <p id={`${id}-help`} className="field-help">{help}</p>}
    </div>
  );
}

/** A password box with an eye that shows or hides what's typed. Hidden to begin with, each box on its own. */
export function PasswordField(props: { id: string; label: string; help?: ReactNode; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <Field
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      maxLength={128}
      {...props}
      type={shown ? "text" : "password"}
      after={
        <button
          type="button"
          onClick={() => setShown(!shown)}
          aria-label={`${shown ? "Hide" : "Show"} ${props.label.toLowerCase()}`}
          aria-controls={props.id}
          className="absolute inset-y-0 right-0 grid w-12 place-items-center text-[var(--color-muted)] hover:text-[var(--color-ivory)]"
        >
          <Icon size={18} strokeWidth={1.6} aria-hidden />
        </button>
      }
    />
  );
}

export const PASSWORD_HELP = "At least 8 characters, with a letter and a number.";
