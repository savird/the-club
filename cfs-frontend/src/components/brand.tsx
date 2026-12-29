import Link from "next/link";

/** The V mark. `plain` drops the letter and keeps just the ring (used on formal documents like the trip report). */
export function Monogram({ size = 36, plain = false, color = "var(--color-ivory)", className }: { size?: number; plain?: boolean; color?: string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" className={className} aria-hidden>
      <circle cx="20" cy="20" r="19.25" fill="none" stroke={color} strokeWidth="0.75" />
      {!plain && (
        <text
          x="20"
          y="27.5"
          textAnchor="middle"
          fontFamily="var(--font-cormorant), 'Cormorant Garamond', serif"
          fontSize="22"
          fontWeight="500"
          fill={color}
        >
          V
        </text>
      )}
    </svg>
  );
}

/** The logo, everywhere it appears: the V mark and the word "Val". It takes the color of the text around it. */
export function Wordmark({ href = "/", className = "" }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 ${className}`} aria-label="Val, home">
      <Monogram size={32} color="currentColor" className="shrink-0" />
      <span className="font-[family-name:var(--font-display)] text-[25px] leading-none font-medium whitespace-nowrap sm:text-[27px]">
        Val
      </span>
    </Link>
  );
}

export function ValAvatar({ size = 40, status = false }: { size?: number; status?: boolean }) {
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <span className="absolute inset-0 overflow-hidden rounded-full ring-1 ring-[var(--color-hairline-strong)]">
        <ValFace />
      </span>
      {status && (
        <span
          className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-[var(--color-raised)] bg-[var(--color-sage)]"
          aria-hidden
        />
      )}
    </span>
  );
}

/** Val's face: her full portrait in the round frame, not zoomed. */
function ValFace() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/img/val/val.jpg" alt="" className="size-full object-cover grayscale-[35%]" draggable={false} aria-hidden />
  );
}
