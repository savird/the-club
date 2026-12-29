import { useMemo } from "react";
import qrcode from "qrcode-generator";
import { PERSONA } from "@/lib/data";

const hello = () => `Hi ${PERSONA.name}`; // asked for each time: her name arrives with the site's settings, after this file loads
const e164 = (number: string) => `+1${number.replace(/\D/g, "").slice(-10)}`;

/** Opens a new text to her with the greeting typed in. "?&" is what both iPhones and Androids read. */
export const textHref = (number: string) => `sms:${e164(number)}?&body=${encodeURIComponent(hello())}`;

const QUIET = 4; // blank squares scanners need around the code
const BADGE = 0.22; // the Messages icon's share of the code's width; level H still reads with far more covered

/** A code that opens Messages on the phone that scans it, to her number, with the greeting typed in. Always dark on white, so it scans on a dark page too. */
export function TextValCode({ number, className = "" }: { number: string; className?: string }) {
  const greeting = hello();
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "H");
    qr.addData(`SMSTO:${e164(number)}:${greeting}`); // the form phone cameras know, message included
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    return { path: d, size: n + QUIET * 2 };
  }, [number, greeting]);
  const icon = (size - QUIET * 2) * BADGE;
  const at = (size - icon) / 2;

  return (
    <a href={textHref(number)} aria-label={`Text ${PERSONA.name}: opens Messages with “${greeting}”`} className={`block w-[176px] text-center ${className}`}>
      <svg viewBox={`0 0 ${size} ${size}`} className="block w-full rounded-[12px]" aria-hidden>
        <rect width={size} height={size} fill="#fff" />
        <path d={path} fill="#111" shapeRendering="crispEdges" />
        <rect x={at - 0.7} y={at - 0.7} width={icon + 1.4} height={icon + 1.4} rx={icon * 0.28} fill="#fff" />
        <svg x={at} y={at} width={icon} height={icon} viewBox="0 0 60 60">
          <defs>
            <linearGradient id="messages-green" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#5df777" />
              <stop offset="1" stopColor="#0bbd29" />
            </linearGradient>
          </defs>
          <rect width="60" height="60" rx="13.5" fill="url(#messages-green)" />
          <path d="M30 12.5c-11.6 0-21 7.3-21 16.4 0 5.7 3.7 10.7 9.4 13.6-.3 2-1.5 4-3.4 5.5 3.6-.2 6.9-1.5 9.3-3.4 1.8.4 3.7.6 5.7.6 11.6 0 21-7.3 21-16.3S41.6 12.5 30 12.5z" fill="#fff" />
        </svg>
      </svg>
      <span className="mt-2 block text-[13px] font-medium">Text her anytime</span>
    </a>
  );
}
