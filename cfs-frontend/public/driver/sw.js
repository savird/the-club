// Alerts for the driver page while it isn't on screen. A push says only "something happened": what it was is asked
// here, from Val, with the driver's own sign-in (cfs-backend/app/channels/driver_push.py). Nothing is cached.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

self.addEventListener("push", (e) => {
  e.waitUntil(
    (async () => {
      const sub = await self.registration.pushManager.getSubscription();
      const apple = !!sub && new URL(sub.endpoint).hostname.endsWith("push.apple.com"); // Safari wants something shown every time
      let alerts = null;
      try {
        const r = await fetch("/api/driver/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: sub.endpoint }) });
        if (r.ok) alerts = (await r.json()).alerts;
      } catch {}
      const onScreen = (await windows()).some((c) => new URL(c.url).pathname === "/driver" && c.visibilityState === "visible");
      if (onScreen && !apple) return; // the same news is already in front of the driver
      if (!alerts || (!alerts.length && apple)) alerts = [{ id: "val", title: "Val Driver", body: "Open Val Driver to see what’s new." }];
      await Promise.all(alerts.map((a) => self.registration.showNotification(a.title, { body: a.body, tag: a.id, renotify: true, icon: "/driver/icon-192.png", vibrate: [200, 100, 200] })));
    })(),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(windows().then((all) => all.find((c) => new URL(c.url).pathname === "/driver")?.focus() ?? self.clients.openWindow("/driver")));
});
