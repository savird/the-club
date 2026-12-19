"use client";

import { usePathname } from "next/navigation";
import { NoraChat } from "@/components/shop/NoraChat";

/** Pages that keep the screen to themselves: the team console, sign-in and joining, and checkout. */
const HIDDEN = ["/admin", "/driver", "/signin", "/join", "/checkout", "/come-back-later"];

/**
 * "Speak to someone" and "Ask Nora" at the bottom right of every member-facing page, the landing
 * page included, with the chat window they open. One copy for the whole site.
 */
export function ConciergeDock() {
  const path = usePathname() || "/";
  if (HIDDEN.some((p) => path === p || path.startsWith(`${p}/`))) return null;
  return (
    <>
      {/* room for the bottom bar (Speak to someone, Ask Nora) on phones */}
      <div className="h-[76px] sm:hidden" aria-hidden />
      <NoraChat />
    </>
  );
}
