import { QrCode } from "@/components/QrCode";
import { PERSONA } from "@/lib/data";

const hello = () => `Hi ${PERSONA.name}`; // asked for each time: her name arrives with the site's settings, after this file loads
const e164 = (number: string) => `+1${number.replace(/\D/g, "").slice(-10)}`;

/** Opens a new text to her with the greeting typed in. "?&" is what both iPhones and Androids read. */
export const textHref = (number: string) => `sms:${e164(number)}?&body=${encodeURIComponent(hello())}`;

/** A code that opens Messages on the phone that scans it, to her number, with the greeting typed in. */
export function TextValCode({ number, className = "" }: { number: string; className?: string }) {
  const greeting = hello();
  return (
    <a href={textHref(number)} aria-label={`Text ${PERSONA.name}: opens Messages with “${greeting}”`} className={`block w-[176px] text-center ${className}`}>
      {/* SMSTO is the form phone cameras know, message included */}
      <QrCode value={`SMSTO:${e164(number)}:${greeting}`}>
        <defs>
          <linearGradient id="messages-green" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#5df777" />
            <stop offset="1" stopColor="#0bbd29" />
          </linearGradient>
        </defs>
        <rect width="60" height="60" rx="13.5" fill="url(#messages-green)" />
        <path d="M30 12.5c-11.6 0-21 7.3-21 16.4 0 5.7 3.7 10.7 9.4 13.6-.3 2-1.5 4-3.4 5.5 3.6-.2 6.9-1.5 9.3-3.4 1.8.4 3.7.6 5.7.6 11.6 0 21-7.3 21-16.3S41.6 12.5 30 12.5z" fill="#fff" />
      </QrCode>
      <span className="mt-2 block text-[13px] font-medium">Text her anytime</span>
    </a>
  );
}
