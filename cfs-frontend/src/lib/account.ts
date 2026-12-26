import type { Member } from "@/lib/data";

/** A step of signing in, joining or changing an account. `message` says what went wrong, if anything did. */
export async function accountStep<T = object>(step: string, body: unknown): Promise<{ ok: boolean; message: string } & Partial<T>> {
  const r = await fetch(`/api/account/${step}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const d = (await r?.json().catch(() => null)) as ({ message?: string } & Partial<T>) | null;
  return { ...(d ?? ({} as Partial<T>)), ok: !!r?.ok && !!d, message: typeof d?.message === "string" ? d.message : "That didn’t go through. Try again." };
}

export const saveAddress = (a: { label: string; line: string }) => accountStep<Member>("addresses", a);

/** Someone whose number is confirmed but who has no account yet: they can go straight to the ID step. */
export type Joining = { ticket: string; phone: string; sampleId?: boolean };
const KEY = "val-joining";

export function keepJoining(j: Joining | null) {
  try {
    if (j) sessionStorage.setItem(KEY, JSON.stringify(j));
    else sessionStorage.removeItem(KEY);
  } catch {}
}
export function readJoining(): Joining | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Joining | null;
  } catch {
    return null;
  }
}

/** (602) 555-0100 as they type. */
export const formatPhone = (v: string) => {
  const d = v.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").slice(0, 10);
  if (d.length < 4) return d;
  if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

export type PastOrder = { id: string; placed_at: number; status: string; total: number; lines: { id: string; qty: number }[]; items: string[] };
export type History = { saved: number; orders: PastOrder[] };
/** The member's own orders, newest first. Null when they couldn't be loaded. */
export async function fetchHistory(): Promise<History | null> {
  const r = await fetch("/api/account/orders", { cache: "no-store" }).catch(() => null);
  return r?.ok ? ((await r.json().catch(() => null)) as History | null) : null;
}
