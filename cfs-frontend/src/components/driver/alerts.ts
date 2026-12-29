import { call } from "./driver";

/**
 * Alerts while this page isn't on screen (public/driver/sw.js shows them). "ask": the driver hasn't been asked;
 * "install": an iPhone only allows them once the page is on the Home Screen.
 */
export type Alerts = "on" | "ask" | "blocked" | "install" | "none";

export function alertsNow(): Alerts {
  if (!("serviceWorker" in navigator)) return "none";
  if (!("PushManager" in window) || !("Notification" in window)) return /iPhone|iPad/.test(navigator.userAgent) ? "install" : "none";
  return Notification.permission === "granted" ? "on" : Notification.permission === "denied" ? "blocked" : "ask";
}

const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Asks if it hasn't yet, then tells Val how to reach this phone until the driver goes offline. */
export async function alertsOn(driver: string): Promise<Alerts> {
  let now = alertsNow();
  if (now === "ask") {
    await Notification.requestPermission().catch(() => null);
    now = alertsNow();
  }
  if (now !== "on") return now;
  try {
    const { key } = await call<{ key: string }>("alerts/key");
    await navigator.serviceWorker.register("/driver/sw.js");
    const worker = await navigator.serviceWorker.getRegistration("/driver/");
    if (!worker) return "none";
    await ready(worker);
    const want = bytes(key), has = await worker.pushManager.getSubscription();
    const old = has?.options.applicationServerKey;
    if (has && old && String(new Uint8Array(old)) !== String(want)) await has.unsubscribe(); // made for another key
    const sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    await call(`${encodeURIComponent(driver)}/alerts`, { address: sub.endpoint });
    return "on";
  } catch {
    return "none"; // this browser has no push service; the page still works
  }
}

function ready(worker: ServiceWorkerRegistration) {
  const starting = worker.installing ?? worker.waiting;
  if (worker.active || !starting) return;
  return new Promise<void>((done) => starting.addEventListener("statechange", () => starting.state === "activated" && done()));
}
