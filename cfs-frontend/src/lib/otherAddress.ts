// A delivery address the member typed in (not one of their saved ones), kept in this browser for that account, so
// checkout, the account page and tracking can show it again.
import { accountKey } from "./accountKey";
import type { Address } from "./data";

const KEY = "club-other-address";

export function loadOtherAddress(): Address | null {
  try {
    const a = JSON.parse(localStorage.getItem(accountKey(KEY)) ?? "null") as Address | null;
    return a && typeof a.line === "string" && typeof a.label === "string" ? { ...a, id: "other" } : null;
  } catch {
    return null;
  }
}

export function saveOtherAddress(found: { label: string; line: string }): Address {
  const a: Address = { id: "other", label: found.label, line: found.line, note: "New" };
  try {
    localStorage.setItem(accountKey(KEY), JSON.stringify(a));
  } catch {}
  return a;
}
