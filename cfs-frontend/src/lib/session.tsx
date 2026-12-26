"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { SESSION_KEY as KEY } from "@/lib/accountKey";
import { DEFAULT_MEMBER, findMember, memberById, type Member } from "@/lib/data";

/*
 * Demo session. Anyone can browse and fill a cart as a guest; checkout asks them to join.
 * Signing in uses one of the demo accounts (members.json), each with its own cart and text thread.
 * Joining as a guest signs them in on the demo account (scott), shown under the name, email and mobile
 * they entered: the backend only knows the accounts in members.json. Kept in this browser only.
 *
 * URL overrides for demos and recordings: ?as=guest, ?as=member, ?as=<member id> (e.g. ?as=idris).
 */

/** What someone entered when they created an account here. */
export type Joined = { first: string; last: string; email: string; phone: string };
export type Session = { signedIn: boolean; member: boolean; memberId?: string; joined?: Joined };
type SessionApi = Session & {
  ready: boolean;
  /** The signed-in member (only a fallback while signed out; pages check signedIn before showing it). */
  profile: Member;
  /** Signs in when the email or mobile and password match a demo account; false otherwise. */
  signIn: (login: string, password: string) => boolean;
  signOut: () => void;
  /** Finishes joining. `details` is who they said they are; without it the signed-in account is kept. */
  join: (details?: Joined) => void;
};

const GUEST: Session = { signedIn: false, member: false };
const Ctx = createContext<SessionApi | null>(null);

/** The session saved in this browser. */
function read(): Session {
  try {
    const saved = localStorage.getItem(KEY);
    const s: Session = saved ? { ...GUEST, ...JSON.parse(saved) } : GUEST;
    return s.signedIn ? { ...s, memberId: memberById(s.memberId).id } : s;
  } catch {
    return GUEST;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<Session>(GUEST);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const as = url.searchParams.get("as");
      if (as === "guest") localStorage.removeItem(KEY);
      else if (as) {
        const m = as === "member" ? DEFAULT_MEMBER : memberById(as);
        localStorage.setItem(KEY, JSON.stringify({ signedIn: true, member: true, memberId: m.id }));
      }
      // Used once: left in the address, a reload would switch back to this account after a new sign-in.
      if (as) {
        url.searchParams.delete("as");
        window.history.replaceState(window.history.state, "", url);
      }
    } catch {}
    setS(read());
    setReady(true);

    // Switching accounts in another tab, or coming back to a page the browser kept: follow the account
    // that is signed in now, instead of still showing the old one.
    const onStorage = (e: StorageEvent) => (e.key === KEY || e.key === null) && setS(read());
    const onShow = (e: PageTransitionEvent) => e.persisted && setS(read());
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onShow);
    };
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
      profile: s.joined ? { ...memberById(s.memberId), ...s.joined } : memberById(s.memberId),
      signIn: (login, password) => {
        const m = findMember(login, password);
        if (m) save({ signedIn: true, member: true, memberId: m.id });
        return !!m;
      },
      signOut: () => save(GUEST),
      join: (details) => {
        const now = read(); // not `s`: a page may call this again before it has re-rendered
        save({
          signedIn: true,
          member: true,
          memberId: now.memberId ?? DEFAULT_MEMBER.id,
          // the prefilled demo details are the demo account itself, not a new person
          joined: details && details.email.toLowerCase() !== DEFAULT_MEMBER.email.toLowerCase() ? details : now.joined,
        });
      },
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
