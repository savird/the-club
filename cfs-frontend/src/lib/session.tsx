"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_MEMBER, findMember, memberById, type Member } from "@/lib/data";

/*
 * Demo session. Anyone can browse and fill a cart as a guest; checkout asks them to join.
 * Signing in uses one of the demo accounts (members.json), each with its own cart and text thread.
 * Joining as a guest signs them in as the demo account (scott). Kept in this browser only.
 *
 * URL overrides for demos and recordings: ?as=guest, ?as=member, ?as=<member id> (e.g. ?as=idris).
 */

export type Session = { signedIn: boolean; member: boolean; memberId?: string };
type SessionApi = Session & {
  ready: boolean;
  /** The signed-in member (only a fallback while signed out; pages check signedIn before showing it). */
  profile: Member;
  /** Signs in when the email or mobile and password match a demo account; false otherwise. */
  signIn: (login: string, password: string) => boolean;
  signOut: () => void;
  join: () => void;
};

const KEY = "club-session";
const GUEST: Session = { signedIn: false, member: false };
const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<Session>(GUEST);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let next = GUEST;
    try {
      const as = new URLSearchParams(window.location.search).get("as");
      if (as === "guest") localStorage.removeItem(KEY);
      else if (as) {
        const m = as === "member" ? DEFAULT_MEMBER : memberById(as);
        localStorage.setItem(KEY, JSON.stringify({ signedIn: true, member: true, memberId: m.id }));
      }
      const saved = localStorage.getItem(KEY);
      if (saved) next = { ...GUEST, ...JSON.parse(saved) };
      if (next.signedIn) next = { ...next, memberId: memberById(next.memberId).id };
    } catch {}
    setS(next);
    setReady(true);
  }, []);

  const save = useCallback((next: Session) => {
    setS(next);
    try {
      if (next.signedIn) localStorage.setItem(KEY, JSON.stringify(next));
      else localStorage.removeItem(KEY);
    } catch {}
  }, []);

  const value = useMemo<SessionApi>(
    () => ({
      ...s,
      ready,
      profile: memberById(s.memberId),
      signIn: (login, password) => {
        const m = findMember(login, password);
        if (m) save({ signedIn: true, member: true, memberId: m.id });
        return !!m;
      },
      signOut: () => save(GUEST),
      join: () => save({ signedIn: true, member: true, memberId: s.memberId ?? DEFAULT_MEMBER.id }),
    }),
    [s, ready, save],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside SessionProvider");
  return v;
}

/** The signed-in member's profile (only a fallback while signed out; pages check signedIn before showing it). */
export function useMember() {
  return useSession().profile;
}
