"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Member } from "@/lib/data";

/*
 * Who is signed in. The sign-in itself is an httpOnly cookie the page can't read; this asks the server
 * whose it is. Anyone can browse and fill a cart as a guest, and joins at checkout.
 */

type SessionApi = {
  /** Whether we know yet who this is. */
  ready: boolean;
  /** Not known yet, and the server was asked and couldn't say. It's asked again until it does. */
  unreachable: boolean;
  signedIn: boolean;
  /** Everyone with an account is a member. */
  member: boolean;
  memberId?: string;
  profile: Member;
  /** The server just signed them in, joined them, or changed their account. */
  signedInAs: (account: Member) => void;
  signOut: () => Promise<void>;
  /** The server said they aren't signed in after all (it ended, or someone else signed in): look again. Gives who it
   *  is now (null: nobody), or undefined if something newer answered first. */
  recheck: () => Promise<Member | null | undefined>;
};

const NOBODY: Member = { id: "", first: "", last: "", email: "", phone: "", since: "", plan: "", addresses: [] };
const Ctx = createContext<SessionApi | null>(null);

/** Fired in this tab when a different account (or nobody) is signed in. */
export const ACCOUNT_EVENT = "val-account";
const TABS = "val-account-changed"; // a localStorage key: tells this browser's other tabs to look again
let current = "";

/** A localStorage key for things kept per account in this browser, so the next person to sign in doesn't see them. */
export const accountKey = (base: string) => (current ? `${base}:${current}` : base);

export function SessionProvider({ children }: { children: ReactNode }) {
  // undefined: not known yet · null: a guest
  const [account, setAccount] = useState<Member | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);

  const show = useCallback((a: Member | null) => {
    asked.current++; // an older answer still on its way is out of date now
    const changed = current !== (a?.id ?? "");
    current = a?.id ?? "";
    setAccount(a);
    setFailed(false);
    if (changed) window.dispatchEvent(new Event(ACCOUNT_EVENT));
  }, []);

  /** Asks the server, trying again until it answers: a member must never be shown as a guest because of a hiccup. */
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    for (let wait = 500; mine === asked.current; wait = Math.min(wait * 2, 8000)) {
      const r = await fetch("/api/account/me", { cache: "no-store" }).catch(() => null);
      const d = r?.ok ? ((await r.json().catch(() => null)) as { account: Member | null } | null) : null;
      if (mine !== asked.current) return;
      if (d) {
        show(d.account);
        return d.account;
      }
      setFailed(true);
      await new Promise((done) => setTimeout(done, wait));
    }
  }, [show]);

  useEffect(() => {
    const asking = asked;
    void refresh();
    // signed in or out in another tab, or back to a page the browser kept: look again
    const onStorage = (e: StorageEvent) => e.key === TABS && void refresh();
    const onShow = (e: PageTransitionEvent) => e.persisted && void refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onShow);
    return () => {
      asking.current++;
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onShow);
    };
  }, [refresh]);

  const value = useMemo<SessionApi>(() => {
    const tellTabs = () => {
      try {
        localStorage.setItem(TABS, String(Date.now()));
      } catch {}
    };
    return {
      ready: account !== undefined,
      unreachable: account === undefined && failed,
      signedIn: !!account,
      member: !!account,
      memberId: account?.id,
      profile: account ?? NOBODY,
      signedInAs: (a) => {
        show(a);
        tellTabs();
      },
      recheck: refresh,
      signOut: async () => {
        await fetch("/api/account/logout", { method: "POST" }).catch(() => null);
        show(null);
        tellTabs();
      },
    };
  }, [account, failed, show, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside SessionProvider");
  return v;
}

/** The signed-in member (empty while signed out; pages check signedIn before showing it). */
export const useMember = () => useSession().profile;
