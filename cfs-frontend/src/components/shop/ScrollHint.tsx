"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";

/** "More products below": sticks to the bottom of the screen inside the hero, and goes for good at the first scroll. */
export function ScrollHint({ href, className = "" }: { href: string; className?: string }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const check = () => {
      if (window.scrollY <= 8) return;
      setGone(true);
      window.removeEventListener("scroll", check);
    };
    check();
    window.addEventListener("scroll", check, { passive: true });
    return () => window.removeEventListener("scroll", check);
  }, []);
  return (
    <a
      href={href}
      data-scroll-hint={gone ? "gone" : "shown"}
      aria-hidden={gone}
      tabIndex={gone ? -1 : undefined}
      className={`smallcaps inline-flex h-9 items-center gap-2 transition-[opacity,visibility] duration-300 ${gone ? "pointer-events-none invisible opacity-0" : "opacity-100"} ${className}`}
    >
      More products
      <ChevronDown size={14} strokeWidth={1.5} className="motion-safe:animate-[hint-bob_1.8s_ease-in-out_infinite]" aria-hidden />
    </a>
  );
}
