"use client";

import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Check, Contrast, Moon, Sun } from "lucide-react";
import { KEYS, haptics, saved } from "./driver";

type Icon = ComponentType<{ size?: number | string; className?: string; strokeWidth?: number }>;

/** Two of Apple's symbols the app uses that lucide doesn't have. */
export const NorthArrow: Icon = ({ size = 18, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" strokeLinecap="round" className={className} aria-hidden>
    <path d="M12 1.5v4M12 7.5 17.5 22 12 18.4 6.5 22Z" />
  </svg>
);
export const PinSpot: Icon = ({ size = 18, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" className={className} aria-hidden>
    <circle cx="12" cy="5.5" r="4" fill="currentColor" stroke="none" />
    <path d="M12 9.5v8.5M8.6 15C5.300 15.500 3 16.700 3 18.300 3 20.400 7 22 12 22s9-1.600 9-3.700c0-1.600-2.300-2.800-5.600-3.300" />
  </svg>
);

export const Caps = ({ children, size = 11, className = "text-[var(--color-muted)]" }: { children: ReactNode; size?: number; className?: string }) => (
  <p className={`d-caps ${className}`} style={{ fontSize: size }}>{children}</p>
);
export const Line = () => <div className="h-px shrink-0 bg-[var(--color-hairline)]" />;

export function Mark({ size }: { size: number }) {
  return (
    <span className="display grid shrink-0 place-items-center rounded-full border-[1.2px] border-[var(--color-ink)]" style={{ width: size, height: size, fontSize: size * 0.52 }} aria-hidden>
      V
    </span>
  );
}

export function Primary({ children, dark, disabled, onClick, className = "", submit }: { children: ReactNode; dark?: boolean; disabled?: boolean; onClick?: () => void; className?: string; submit?: boolean }) {
  return (
    <button type={submit ? "submit" : "button"} className={`d-btn ${dark ? "d-dark" : "d-primary"} ${className}`} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function Head({ icon: I, tint = "", kicker, title, sub }: { icon: Icon; tint?: string; kicker: string; title: string; sub: string }) {
  return (
    <div className="flex gap-3">
      <span className={`mt-1 flex w-[22px] shrink-0 justify-center ${tint}`}><I size={21} strokeWidth={1.7} /></span>
      <div className="min-w-0">
        <p className="text-[12px] text-[var(--color-muted)]">{kicker}</p>
        <h2 className="display mt-0.5 text-[26px]">{title}</h2>
        <p className="mt-1 text-[14px] text-[var(--color-muted)]">{sub}</p>
      </div>
    </div>
  );
}

export function Hint({ children, icon: I }: { children: ReactNode; icon?: Icon }) {
  return (
    <div
      className={`mt-4 flex gap-2 border-l-2 px-3 py-2 text-[13.5px] ${I ? "border-[var(--color-copper)] bg-[color-mix(in_srgb,var(--color-copper)_8%,transparent)]" : "border-[var(--color-hairline-strong)] text-[var(--color-muted)]"}`}
    >
      {I && <I size={17} strokeWidth={1.7} className="shrink-0" />}
      <p>{children}</p>
    </div>
  );
}

export function Box({ on }: { on: boolean }) {
  return (
    <span className={`grid size-6 shrink-0 place-items-center border ${on ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-[var(--color-canvas)]" : "border-[var(--color-hairline-strong)]"}`} aria-hidden>
      {on && <Check size={15} strokeWidth={3.5} />}
    </span>
  );
}
export function CheckRow({ on, toggle, children }: { on: boolean; toggle: () => void; children: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} onClick={() => (haptics.tick(), toggle())} className="flex w-full items-center gap-3 py-3 text-left text-[15px]">
      <Box on={on} />
      {children}
    </button>
  );
}

/** Three numbers side by side with thin lines between them. */
export function Stats({ items, className = "" }: { items: [string, string][]; className?: string }) {
  return (
    <dl className={`tnum flex border-y border-[var(--color-hairline)] py-3 text-center ${className}`}>
      {items.map(([k, v], i) => (
        <div key={k} className={`flex-1 ${i ? "border-l border-[var(--color-hairline)]" : ""}`}>
          <dt className="text-[11px] text-[var(--color-muted)]">{k}</dt>
          <dd className="mt-0.5 text-[16px] font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * For the steps that can't be undone (pickup, hand-off, return): drag the handle to the end to confirm. A tap can't
 * trigger it by accident. With a keyboard or a screen reader it's a button.
 */
export function Slide({ title, busy, disabled, ink, onDone }: { title: string; busy: boolean; disabled: boolean; ink?: boolean; onDone: () => void }) {
  const H = 58;
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(0);
  const [done, setDone] = useState(false);
  const from = useRef<number | null>(null);
  const armed = useRef(false);
  const travel = () => Math.max(1, (track.current?.clientWidth ?? 300) - H);
  const wasBusy = useRef(false);
  useEffect(() => {
    // The step didn't go through: put the handle back so the driver can try again.
    if (wasBusy.current && !busy) {
      setDone(false);
      setDrag(0);
    }
    wasBusy.current = busy;
  }, [busy]);

  const confirm = () => {
    armed.current = false;
    setDone(true);
    haptics.tap();
    onDone();
  };
  const off = disabled || busy || done;
  const full = done || busy;
  const down = (e: PointerEvent) => {
    if (off) return;
    from.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
    haptics.tap();
  };
  const move = (e: PointerEvent) => {
    if (from.current === null) return;
    const x = Math.min(travel(), Math.max(0, e.clientX - from.current));
    if (x > travel() * 0.85 !== armed.current) {
      armed.current = !armed.current;
      haptics.tick();
    }
    setDrag(x);
  };
  const up = (e: PointerEvent) => {
    if (from.current === null) return;
    from.current = null;
    if (e.type === "pointerup" && drag > travel() * 0.85) confirm();
    else setDrag(0);
  };
  const tint = ink ? "var(--color-ink)" : "var(--copper-fill)", on = ink ? "var(--color-canvas)" : "#fff";
  const x = full ? `calc(100% - ${H}px)` : `${drag}px`;
  const slow = from.current === null ? "300ms cubic-bezier(0.22, 1, 0.36, 1)" : "0ms";
  return (
    <div
      ref={track}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={busy ? "One moment" : title}
      onKeyDown={(e: KeyboardEvent) => {
        if ((e.key === "Enter" || e.key === " ") && !off && !e.repeat) {
          e.preventDefault();
          confirm();
        }
      }}
      onClick={(e) => e.detail === 0 && !off && confirm()} // a screen reader's double-tap, never a finger
      className="d-slide relative mt-6 overflow-hidden"
      style={{ height: H, background: `color-mix(in srgb, ${tint} 12%, transparent)` }}
    >
      <div className="absolute inset-y-0 left-0" style={{ width: full ? "100%" : drag + H, background: tint, transition: `width ${slow}` }} />
      <span className="absolute inset-0 grid place-items-center text-[16px] font-semibold" style={{ paddingLeft: busy ? 0 : H * 0.6, color: busy ? on : undefined, opacity: busy ? 1 : full ? 0 : Math.max(0, 1 - (drag / 250) * 1.8) }}>
        <span className={off || drag ? "" : "d-shimmer"}>{busy ? "One moment…" : title}</span>
      </span>
      <div
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="absolute inset-y-0 grid touch-none place-items-center border-[1.5px]"
        style={{ left: x, width: H, borderColor: tint, background: full ? tint : "var(--color-canvas)", color: full ? on : "var(--color-ink)", transition: `left ${slow}` }}
        data-handle
      >
        {busy ? <span className="d-spin" /> : done ? <Check size={20} strokeWidth={2.5} /> : <ArrowRight size={21} strokeWidth={2.4} />}
      </div>
    </div>
  );
}

/** Over the whole page, wherever it's opened from: a step that slides in would otherwise hold it inside itself. */
const overAll = (what: ReactNode) => createPortal(what, document.querySelector(".d-phone") ?? document.body);

/** Keeps the keyboard inside, closes with Escape, and gives the focus back. */
function useModal(onClose?: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") return close.current?.();
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), input, textarea, select, a[href], [tabindex='0']")];
      const [first, last] = [all[0], all[all.length - 1]];
      if (e.shiftKey ? document.activeElement === first || document.activeElement === box.current : document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      before?.focus?.();
    };
  }, []);
  return box;
}

/** A sheet that slides up. It closes with a swipe down, a tap above it, Escape, or the phone's Back button. */
export function Sheet({ label, height, onClose, children }: { label: string; height: string; onClose: () => void; children: ReactNode }) {
  const box = useModal(onClose);
  const close = useRef(onClose);
  close.current = onClose;
  const [pull, setPull] = useState(0);
  const from = useRef<number | null>(null);
  useEffect(() => {
    // Back closes the sheet instead of leaving the page
    let gone = false;
    const t = window.setTimeout(() => window.history.pushState({ ...window.history.state, sheet: true }, ""));
    const back = () => {
      gone = true;
      close.current();
    };
    window.addEventListener("popstate", back);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("popstate", back);
      if (!gone && window.history.state?.sheet) window.history.back();
    };
  }, []);
  return overAll(
    <div className="d-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal aria-label={label} className="d-sheet outline-none" style={{ height, transform: pull ? `translateY(${pull}px)` : undefined, animation: pull ? "none" : undefined }}>
        <div
          className="flex h-4 shrink-0 touch-none items-end justify-center"
          onPointerDown={(e) => {
            from.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => from.current !== null && setPull(Math.max(1, e.clientY - from.current))}
          onPointerUp={() => {
            from.current = null;
            if (pull > 90) onClose();
            else setPull(0);
          }}
          onPointerCancel={() => ((from.current = null), setPull(0))}
        >
          <span className="h-[5px] w-9 rounded-full bg-[var(--color-hairline-strong)]" />
        </div>
        {children}
      </div>
    </div>,
  );
}

/** A question or a notice in the middle of the screen. */
export function Alert({ title, text, yes, no, onYes, onNo }: { title: string; text: string; yes: string; no?: string; onYes: () => void; onNo?: () => void }) {
  const box = useModal(onNo ?? onYes);
  return overAll(
    <div className="d-scrim" style={{ zIndex: 60 }}>
      <div ref={box} tabIndex={-1} role="alertdialog" aria-modal aria-labelledby="d-alert-title" aria-describedby="d-alert-text" className="d-alert outline-none">
        <p id="d-alert-title" className="px-2 text-[17px] font-semibold">{title}</p>
        <p id="d-alert-text" className="mt-2 px-2 text-[16px] text-[var(--color-muted)]">{text}</p>
        <div className="mt-5 flex gap-2">
          {no && <button type="button" className="d-pill" onClick={onNo}>{no}</button>}
          <button type="button" className="d-pill" onClick={onYes}>{yes}</button>
        </div>
      </div>
    </div>,
  );
}

// --- light and dark ---

export type Look = "system" | "light" | "dark";
export const LOOKS: [Look, string, Icon][] = [["system", "Automatic", Contrast], ["light", "Light", Sun], ["dark", "Dark", Moon]];

/** Light, dark, or whatever the phone is set to. Remembered on this phone, signed in or not. */
export function useLook(): [Look, (l: Look) => void] {
  const [look, setLook] = useState<Look>("system");
  useEffect(() => {
    const was = saved.get(KEYS.theme);
    if (was === "light" || was === "dark") setLook(was);
  }, []);
  useEffect(() => {
    const phone = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = look === "dark" || (look === "system" && phone.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", dark ? "#111111" : "#faf9f6"));
    };
    apply();
    phone.addEventListener("change", apply);
    return () => phone.removeEventListener("change", apply);
  }, [look]);
  return [look, (l) => (saved.set(KEYS.theme, l), setLook(l))];
}

/** Always in reach: at the top of the sign-in page and of every tab. */
export function LookButton({ look, onLook }: { look: Look; onLook: (l: Look) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => (e instanceof globalThis.KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [open]);
  const [, name, Now] = LOOKS.find(([k]) => k === look) ?? LOOKS[0];
  return (
    <div ref={box} className="relative">
      <button type="button" className="grid size-11 place-items-center" aria-label={`Light or dark: ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Now size={21} strokeWidth={2} />
      </button>
      {open && (
        <div className="d-menu" role="radiogroup" aria-label="Light or dark">
          {LOOKS.map(([k, text, I]) => (
            <button key={k} type="button" role="radio" aria-checked={k === look} className="flex h-11 w-full items-center gap-3 px-3 text-left text-[17px]" onClick={() => (haptics.tick(), onLook(k), setOpen(false))}>
              <span className="w-4">{k === look && <Check size={16} strokeWidth={2.6} />}</span>
              <I size={19} strokeWidth={1.8} />
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
