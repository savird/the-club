import { useMemo, type ReactNode } from "react";
import qrcode from "qrcode-generator";

const QUIET = 4; // blank squares scanners need around the code
const BADGE = 0.22; // the icon's share of the code's width; level H still reads with far more covered

/** A QR code with an icon in the middle, drawn in a 60 by 60 box. Always dark on white, so it scans on a dark page too. */
export function QrCode({ value, children }: { value: string; children: ReactNode }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "H");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
    return { path: d, size: n + QUIET * 2 };
  }, [value]);
  const icon = (size - QUIET * 2) * BADGE;
  const at = (size - icon) / 2;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="block w-full rounded-[12px]" aria-hidden>
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#111" shapeRendering="crispEdges" />
      <rect x={at - 0.7} y={at - 0.7} width={icon + 1.4} height={icon + 1.4} rx={icon * 0.28} fill="#fff" />
      <svg x={at} y={at} width={icon} height={icon} viewBox="0 0 60 60">
        {children}
      </svg>
    </svg>
  );
}
