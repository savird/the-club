"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Camera, Check, RotateCcw, ScanLine, Upload } from "lucide-react";

/* ------------------------------------------------------------------
   Document capture: a card-shaped frame with corner guides. Any image
   works. It's sent to be read when they ask for the check, and never stored.
   ------------------------------------------------------------------ */

function Corners() {
  const c = "absolute size-6 border-[var(--color-brass)]";
  return (
    <>
      <span className={`${c} top-3 left-3 border-t border-l`} />
      <span className={`${c} top-3 right-3 border-t border-r`} />
      <span className={`${c} bottom-3 left-3 border-b border-l`} />
      <span className={`${c} right-3 bottom-3 border-r border-b`} />
    </>
  );
}

export function CaptureFrame({
  id,
  label,
  image,
  onImage,
  scanning = false,
  camera = false,
}: {
  id: string;
  label: string;
  image: string | null;
  onImage: (url: string) => void;
  scanning?: boolean;
  /** Open the phone's camera straight away, not a choice of photos. */
  camera?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  // iPad can hand over a photo from Files with no type; its name still says what it is
  const isPhoto = (f: File) => f.type.startsWith("image/") || (!f.type && /\.(jpe?g|png|webp|gif|hei[cf])$/i.test(f.name));
  const take = (f?: File) => f && isPhoto(f) && onImage(URL.createObjectURL(f));

  return (
    <div>
      <p className="field-label" id={`${id}-label`}>{label}</p>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files?.[0]);
        }}
        className={`relative aspect-[1.586] w-full overflow-hidden rounded-none border transition-colors ${
          over ? "border-[var(--color-brass)] bg-[var(--color-brass)]/6" : image ? "border-[var(--color-hairline-strong)]" : "border-dashed border-[var(--color-hairline-strong)] bg-[var(--color-raised)]"
        }`}
      >
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt="" className="absolute inset-0 size-full object-cover" />
        ) : null}

        {!image && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
            <Camera size={26} strokeWidth={1.3} className="text-[var(--color-muted)]" aria-hidden />
            <p className="mt-3 text-[14px]">Place the card inside the frame</p>
            <p className="mt-1 text-[12px] text-[var(--color-muted)]">Flat, in good light, all four corners showing</p>
            <button className="btn btn-sm btn-outline mt-4" onClick={() => input.current?.click()} aria-describedby={`${id}-label`}>
              {camera ? <><Camera size={15} aria-hidden /> Take the photo</> : <><Upload size={15} aria-hidden /> Upload a photo</>}
            </button>
          </div>
        )}

        <Corners />
        {scanning && (
          <span className="scan-line pointer-events-none absolute inset-x-4 h-[2px] rounded-full bg-[var(--color-brass)] shadow-[0_0_16px_4px_rgb(17_17_17/0.45)]" aria-hidden />
        )}
        <input ref={input} id={id} type="file" accept="image/*" capture={camera ? "environment" : undefined} className="sr-only" tabIndex={-1} onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = ""; // so choosing the same photo again still counts
        }} />
      </div>
      {image && !scanning && (
        <button
          className="btn-text mt-2 inline-flex items-center gap-1.5 text-[13px] text-[var(--color-muted)]"
          type="button"
          aria-describedby={`${id}-label`}
          // the current photo stays until there's a new one, so cancelling loses nothing
          onClick={() => input.current?.click()}
        >
          <RotateCcw size={13} aria-hidden /> Retake or replace
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------
   Reading a real photo: the agent reads the card (OCR + Claude) and
   plain code checks name, date of birth, age and expiry.
   ------------------------------------------------------------------ */

export type DocResult = {
  ok: boolean;
  problems: string[];
  under_21?: boolean;
  fields?: { name?: string | null; date_of_birth?: string; age?: number | null; number?: string; expires?: string; issuer?: string | null; marked_sample?: boolean; barcode?: string | null };
  /** Their sign-up timed out: the number has to be confirmed again. */
  expired?: boolean;
};

/** Shrinks a photo to a sensible size for reading, as a JPEG data URL. */
async function toDataUrl(src: string, max = 1600): Promise<string> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.88);
}

/** Both sides as they're sent to be read. */
export const idPhotos = async (front: string | null, back: string | null) => ({
  image: front ? await toDataUrl(front) : "",
  back: back ? await toDataUrl(back, 2400) : "", // the barcode needs more detail than the printed front
});

/** Checks an ID against what they entered. The back photo's barcode is checked against the front. The server remembers the result. */
export async function verifyDocument(d: { ticket: string; name: string; dob: string; front: string | null; back: string | null; sample?: boolean }): Promise<DocResult> {
  const failed = (message = "The card couldn't be read right now. Try again."): DocResult => ({ ok: false, problems: [message] });
  try {
    const photos = await idPhotos(d.front, d.back);
    const r = await fetch("/api/account/id", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket: d.ticket, name: d.name, dob: d.dob, ...photos, sample: !!d.sample }),
    });
    const b = await r.json();
    return r.ok ? b : { ...failed(typeof b.message === "string" ? b.message : undefined), expired: r.status === 401 };
  } catch {
    return failed();
  }
}

/** Ticks through the checks, but holds on the last check until the real result is in. */
export function useDocCheck(steps: string[], running: boolean, result: DocResult | null, msEach = 600) {
  const [n, setN] = useState(0);
  const cap = result ? steps.length : steps.length - 1;
  useEffect(() => {
    if (!running) {
      setN(0);
      return;
    }
    if (n >= cap) return;
    const t = setTimeout(() => setN((x) => x + 1), msEach);
    return () => clearTimeout(t);
  }, [running, n, cap, msEach]);
  const finished = running && !!result && n >= steps.length;
  return { done: n, finished, passed: finished && !!result?.ok };
}

export function FailCard({ title, problems, onRetry }: { title: string; problems: string[]; onRetry: () => void }) {
  return (
    <div role="alert" className="mt-5 animate-[fade-up_300ms_var(--ease-out)_both] rounded-[var(--radius-card)] border border-[var(--color-clay)]/45 bg-[var(--color-raised)] p-5">
      <p className="flex items-center gap-2 text-[15px] font-medium">
        <AlertCircle size={20} className="text-[var(--color-clay)]" aria-hidden />
        {title}
      </p>
      <ul className="mt-3 space-y-1.5 text-[14px] leading-snug">
        {problems.map((p) => <li key={p}>{p}</li>)}
      </ul>
      <button className="btn btn-sm btn-outline mt-4" onClick={onRetry}>
        <RotateCcw size={14} aria-hidden /> Try again
      </button>
    </div>
  );
}

export function Checklist({ steps, done }: { steps: string[]; done: number }) {
  return (
    <ul className="mt-5 space-y-2.5" role="status" aria-live="polite">
      {steps.map((s, i) => (
        <li key={s} className={`flex items-center gap-3 text-[14px] transition-colors ${i < done ? "" : i === done ? "text-[var(--color-ivory)]" : "text-[var(--color-faint)]"}`}>
          <span
            className={`grid size-5 shrink-0 place-items-center rounded-full border transition-colors ${
              i < done ? "border-[var(--color-sage)] bg-[var(--color-sage)] text-white" : "border-[var(--color-hairline-strong)]"
            }`}
          >
            {i < done ? <Check size={12} strokeWidth={3} aria-hidden /> : i === done ? <span className="size-1.5 animate-pulse rounded-full bg-[var(--color-brass)]" /> : null}
          </span>
          {s}
        </li>
      ))}
    </ul>
  );
}

export function ResultCard({ title, rows, note }: { title: string; rows: [string, string][]; note: string }) {
  return (
    <div className="mt-5 animate-[fade-up_300ms_var(--ease-out)_both] rounded-[var(--radius-card)] border border-[var(--color-sage)]/40 bg-[var(--color-raised)] p-5">
      <p className="flex items-center gap-2 text-[15px] font-medium">
        <span className="grid size-6 place-items-center rounded-full bg-[var(--color-sage)] text-white">
          <Check size={14} strokeWidth={3} aria-hidden />
        </span>
        {title}
      </p>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-[var(--color-muted)]">{k}</dt>
            <dd className="tnum">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 flex items-center gap-1.5 text-[12px] text-[var(--color-faint)]">
        <ScanLine size={13} aria-hidden /> {note}
      </p>
    </div>
  );
}
