"use client";

import { usePathname } from "next/navigation";
import { useSession } from "@/lib/session";
import { ValChat } from "@/components/shop/ValChat";

/** Pages that keep the screen to themselves: the team console, sign-in and joining, and checkout. */
const HIDDEN = ["/pay", "/admin", "/signin", "/join", "/checkout", "/come-back-later"];

/**
 * "Speak to someone" and "Ask Val" at the bottom right of every member-facing page, the landing
 * page included, with the chat window they open. One copy for the whole site.
 */
export function ConciergeDock() {
  const path = usePathname() || "/";
  const { memberId, joined } = useSession();
  if (HIDDEN.some((p) => path === p || path.startsWith(`${p}/`)) || path.endsWith("/trip")) return null; // the trip report is a document
  return (
    <>
      {/* room for the bottom bar (Speak to someone, Ask Val) on phones */}
      <div className="h-[76px] sm:hidden" aria-hidden />
      {/* a new account starts a new conversation; the last one was with someone else */}
      <ValChat key={joined?.email ?? memberId ?? "guest"} />
    </>
  );
}
