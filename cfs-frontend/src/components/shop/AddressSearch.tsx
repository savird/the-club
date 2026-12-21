"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MapPin } from "lucide-react";

export type FoundAddress = { label: string; line: string };

/**
 * A street-address field that suggests full addresses as you type ("1614 ellis" -> "1614 E Ellis St,
 * Phoenix, AZ 85034"). Arrow keys move through the list, Enter picks, Escape closes.
 */
export function AddressSearch({
  onPick,
  onCancel,
  label = "Street address",
  autoFocus,
}: {
  onPick: (a: FoundAddress) => void;
  onCancel?: () => void;
  label?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<FoundAddress[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  // Ask for suggestions a moment after typing stops; a newer query cancels the older one.
  useEffect(() => {
    const text = q.trim();
    if (text.length < 3) {
      setResults([]);
      setState("idle");
      return;
    }
    const ctl = new AbortController();
    const t = window.setTimeout(async () => {
      setState("loading");
      try {
        const r = await fetch(`/api/address?q=${encodeURIComponent(text)}`, { signal: ctl.signal });
        const d = (await r.json()) as { results?: FoundAddress[] };
        setResults(d.results ?? []);
        setActive(-1);
        setState(r.ok ? "done" : "error");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setState("error");
      }
    }, 220);
    return () => {
      ctl.abort();
      window.clearTimeout(t);
    };
  }, [q]);

  const pick = (a: FoundAddress) => {
    setQ(a.line);
    setOpen(false);
    onPick(a);
  };

  const showList = open && q.trim().length >= 3;
  const optId = (i: number) => `${id}-opt-${i}`;

  return (
    <div className="relative">
      <label htmlFor={`${id}-input`} className="field-label">
        {label}
      </label>
      <input
        ref={input}
        id={`${id}-input`}
        className="field"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList && results.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={active >= 0 ? optId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Start typing, e.g. 1614 Ellis"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(results.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(-1, i - 1));
          } else if (e.key === "Enter") {
            const a = results[active >= 0 ? active : 0];
            if (showList && a) {
              e.preventDefault();
              pick(a);
            }
          } else if (e.key === "Escape") {
            if (showList) setOpen(false);
            else onCancel?.();
          }
        }}
      />
      {showList && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Suggested addresses"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-auto border border-[var(--color-hairline-strong)] bg-[var(--color-raised)] shadow-[0_18px_48px_-12px_rgb(60_44_20/0.16),0_2px_6px_rgb(60_44_20/0.08)]"
        >
          {results.map((a, i) => {
            const rest = a.line.slice(a.label.length).replace(/^,\s*/, "");
            return (
              <li
                key={a.line}
                id={optId(i)}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()} // keep focus in the field
                onClick={() => pick(a)}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer gap-3 px-4 py-3 text-[14px] ${i === active ? "bg-[var(--color-raised-2)]" : ""}`}
              >
                <MapPin size={16} strokeWidth={1.4} className="mt-0.5 shrink-0 text-[var(--color-muted)]" aria-hidden />
                <span>
                  <span className="block font-medium text-[var(--color-ivory)]">{a.label}</span>
                  {rest && <span className="block text-[13px] text-[var(--color-muted)]">{rest}</span>}
                </span>
              </li>
            );
          })}
          {results.length === 0 && (
            <li className="px-4 py-3 text-[14px] text-[var(--color-muted)]" aria-live="polite">
              {state === "loading" || state === "idle" ? "Looking up addresses…" : state === "error" ? "Address search isn’t available right now." : "No matching addresses. Try adding the street name."}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
