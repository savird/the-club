"use client";

import { useRef, useState } from "react";
import { CalendarDays } from "lucide-react";

/*
 * Date of birth: typed as MM/DD/YYYY, or picked from the device's own calendar.
 * A plain date input can't be typed into on iPad (Safari ignores the keyboard), so the text field is
 * the main way in and the real date input sits, invisible, on the calendar button.
 */

const two = (n: string) => n.padStart(2, "0");

/** "1991-04-18" -> "04/18/1991" */
const shown = (iso: string) => (/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8)}/${iso.slice(0, 4)}` : "");

/** "4/18/1991" -> "1991-04-18"; empty for anything that isn't a real calendar date. */
export function parseBirthDate(text: string): string {
  const m = text.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return "";
  const [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (y < 1900 || date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return "";
  return `${m[3]}-${two(m[1])}-${two(m[2])}`;
}

/** Whole years since an ISO date. */
export function ageOn(iso: string, today = new Date()): number {
  const [y, m, d] = iso.split("-").map(Number);
  const before = today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d);
  return today.getFullYear() - y - (before ? 1 : 0);
}

/** Adds the slashes as the member types: 07041985 or 7/4/1985 both become 07/04/1985. */
function withSlashes(raw: string): string {
  const padded = raw.replace(/[^\d/]/g, "").replace(/^(\d)\//, "0$1/").replace(/^(\d\d)\/(\d)\//, "$1/0$2/");
  const n = padded.replace(/\D/g, "").slice(0, 8);
  return n.length < 2 ? n : n.length < 4 ? `${n.slice(0, 2)}/${n.slice(2)}` : `${n.slice(0, 2)}/${n.slice(2, 4)}/${n.slice(4)}`;
}

/** What's wrong with the date, or "" when it's a real date of someone old enough to join. */
export function birthDateProblem(iso: string): string {
  if (!iso) return "Enter your date of birth as month, day and year, like 07/04/1985.";
  const age = ageOn(iso);
  if (age < 0) return "That date is in the future. Check the year.";
  if (age < 21) return "Members must be 21 or older.";
  return "";
}

export function BirthDate({ id, value, onChange }: { id: string; value: string; onChange: (iso: string) => void }) {
  const [text, setText] = useState(shown(value));
  const [left, setLeft] = useState(false); // only complain once they've finished typing
  const picker = useRef<HTMLInputElement>(null);
  const problem = birthDateProblem(value);
  const error = problem && (left || text.length === 10) ? problem : "";
  const set = (t: string) => {
    setText(t);
    const iso = parseBirthDate(t);
    if (iso !== value) onChange(iso);
  };

  return (
    <div>
      <label htmlFor={id} className="field-label">Date of birth</label>
      <div className="relative">
        <input
          id={id}
          className="field tnum"
          style={{ paddingRight: 52 }}
          type="text"
          inputMode="numeric"
          autoComplete="bday"
          placeholder="MM/DD/YYYY"
          value={text}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : `${id}-help`}
          onChange={(e) => {
            const t = e.target.value;
            // browsers autofill birthdays as YYYY-MM-DD
            if (/^\d{4}-\d\d-\d\d$/.test(t)) return set(shown(t));
            // leave deletions and edits in the middle alone, so the cursor doesn't jump
            const atEnd = e.target.selectionStart === t.length;
            set(t.length > text.length && atEnd ? withSlashes(t) : t.replace(/[^\d/]/g, "").slice(0, 10));
          }}
          // tapping in selects the date, so typing replaces it instead of adding to a full field
          onFocus={(e) => e.target.setSelectionRange(0, e.target.value.length)}
          onBlur={() => {
            setLeft(true);
            if (value) setText(shown(value));
          }}
        />
        <span className="absolute inset-y-0 right-0 grid w-12 place-items-center text-[var(--color-muted)] focus-within:text-[var(--color-ivory)] focus-within:outline-1 focus-within:-outline-offset-4 focus-within:outline-[var(--color-ivory)]">
          <CalendarDays size={18} strokeWidth={1.5} aria-hidden />
          {/* the device's own date picker: tapping it opens the calendar on iPad and iPhone */}
          <input
            ref={picker}
            id={`${id}-picker`}
            type="date"
            aria-label="Pick your date of birth from a calendar"
            className="absolute inset-0 block size-full cursor-pointer overflow-hidden opacity-0 select-none"
            // no text of its own to select: on iPad a slow tap would grab it instead of opening the calendar
            style={{ fontSize: 0, WebkitAppearance: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
            min="1900-01-01"
            value={value}
            onClick={() => {
              // desktop browsers open it only from their own small icon; touch screens open it themselves
              if (!window.matchMedia("(pointer: fine)").matches) return;
              try {
                picker.current?.showPicker?.();
              } catch {}
            }}
            onChange={(e) => {
              setText(shown(e.target.value));
              onChange(e.target.value);
            }}
          />
        </span>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-2 text-[13px] text-[var(--color-clay)]">{error}</p>
      ) : (
        <p id={`${id}-help`} className="field-help">Type it, or tap the calendar to pick a day.</p>
      )}
    </div>
  );
}
