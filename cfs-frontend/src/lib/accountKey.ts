// Which account this browser is signed in to, for things kept per account in localStorage (a typed-in
// address, subscriptions). Without it, the next person to sign in here would see the last one's.
export const SESSION_KEY = "club-session";

/** A stored key for the signed-in account. Guests and the demo account keep the plain key. */
export function accountKey(base: string): string {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as { memberId?: string; joined?: { email?: string } } | null;
    const who = s?.joined?.email || s?.memberId;
    return !who || who === "scott" ? base : `${base}:${who}`;
  } catch {
    return base;
  }
}
