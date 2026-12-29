"use client";

/** Where to hear that something changed (the backend's `live`, app/store/realtime.py). */
export type Live = { url: string; key: string; topic: string };

/**
 * Calls `changed` when the backend says there's something new, and `connected` when that starts or stops working.
 * The signal says nothing about what changed: ask the backend again. Returns a function that ends it.
 */
export function listen(live: Live, changed: () => void, connected: (yes: boolean) => void): () => void {
  let ended = false;
  let end = () => {};
  // loaded only once there's something to listen to, so pages don't wait for it
  void import("@supabase/realtime-js")
    .then(({ RealtimeClient }) => {
      if (ended) return;
      const client = new RealtimeClient(`${live.url.replace(/^http/, "ws")}/realtime/v1`, { params: { apikey: live.key } });
      client
        .channel(live.topic, { config: { broadcast: { self: false } } })
        .on("broadcast", { event: "changed" }, () => !ended && changed())
        .subscribe((status) => !ended && connected(status === "SUBSCRIBED")); // it reconnects by itself
      end = () => void client.disconnect();
    })
    .catch(() => {}); // not loaded: the page goes on asking often
  return () => {
    ended = true;
    end();
  };
}
