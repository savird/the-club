// The member's side of a delivery, in a real browser, at each step the driver takes. Test orders only:
// it refuses to run unless the backend keeps orders in memory and only rehearses texts, e.g.
//   cd cfs-backend  && VAL_OWNER_PHONES=+16025550105 NORA_SMS_DRY_RUN=1 .venv/bin/uvicorn main:app --port 8150
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8150 npx next dev -p 3150
//   cd cfs-frontend && node scripts/test-delivery.mjs [screenshot folder]
// DRIVER=<program> sends the driver's steps through that program (<program> <order> <step>) instead of the API.
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3150", A = process.env.AGENT ?? "http://127.0.0.1:8150", OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
let admin = {};
const call = async (path, method = "GET", body) => (await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...admin }, body: body && JSON.stringify(body) })).json();
if (!(await call("/sms/status")).dry_run) { console.log("This backend can send real texts. Run it as described at the top."); process.exit(1); }
admin = await adminHeader(A);
const over = await call("/admin/overview");
if (over.shared !== false || over.onfleet !== false) { console.log("This backend is live. Run it as described at the top."); process.exit(1); }

const LINES = [{ id: "vap-001", qty: 1 }, { id: "edb-003", qty: 2 }];
const place = async (member, label, line) => {
  const id = `VL-${Math.floor(20600 + Math.random() * 79000)}`;
  await call("/orders", "POST", { id, member, slot: "7:00–8:00 PM", address_label: label, address_line: line, lines: LINES, promo: "PILOT" }); // free, so nothing to pay
  if ((await call(`/orders/${id}`)).payment) await call("/ezepay/sessions", "POST", { order_id: id }).then((s) => call(`/ezepay/sessions/${s.id}/authorize`, "POST", { agree: true }));
  return id;
};
const ID = { valid_id: true, name_match: true, age_21: true, dob: "1990-01-01" };
const drive = (id, action) => process.env.DRIVER
  ? console.log("      app:", execFileSync(process.env.DRIVER, [id, action]).toString().trim())
  : call(`/driver/d1/orders/${id}`, "POST", { action, ...(action === "delivered" ? { id_check: ID } : {}) });

const b = await chromium.launch({ channel: "chrome" });
const view = async (id, member, size) => {
  const p = await (await b.newContext({ viewport: size })).newPage();
  p.setDefaultNavigationTimeout(60000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}/orders/${id}?nogate&as=${member}`);
  await p.getByRole("heading", { level: 1 }).waitFor({ timeout: 45000 }); // the dev server compiles the page first
  return p;
};
const shows = (p, title) => p.getByRole("heading", { level: 1, name: title }).waitFor({ timeout: 9000 }).then(() => true, () => false);
const stepNow = (p) => p.locator('ol[aria-label="Order status"] li[aria-current=step]').innerText().catch(() => "");
const shot = async (p, n) => { if (OUT) { await p.waitForTimeout(700); await p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); } };

await call("/cart?member=scott", "PUT", { lines: LINES }); // what Scott is about to buy
const mine = await place("scott", "Home", "418 Ocotillo Lane, Phoenix, AZ 85018");
const other = await place("idris", "Work", "1200 Mesquite Plaza, Suite 310, Phoenix, AZ 85016");
const [p, q] = await Promise.all([view(mine, "scott", { width: 1280, height: 900 }), view(other, "idris", { width: 390, height: 844 })]);
const seen = []; // everything this member's browser is sent about orders
p.on("response", async (r) => { if (r.url().includes("/api/orders/")) seen.push(await r.text().catch(() => "")); });

ok(await shows(p, "Order confirmed"), "confirmed shows");
ok(await p.getByText("Driver not assigned yet").isVisible(), "no driver is shown before one is assigned");
await drive(mine, "accept");
const d = (await call(`/orders/${mine}`)).driver;
ok(await shows(p, `${d.name.split(" ")[0]} is picking up`), "driver assigned shows");
ok((await stepNow(p)).includes("Driver assigned"), "current step is Driver assigned");
ok(await p.getByText(d.vehicle).first().isVisible() && await p.getByText(d.plate).first().isVisible(), `actual driver and vehicle: ${d.name}, ${d.vehicle}, ${d.plate}`);
await drive(mine, "at_store");
await call(`/admin/orders/${other}`, "PATCH", { driver: "d1", status: "out", notify: false }); // the same driver's other stop
await drive(mine, "picked_up");
ok(await shows(p, "Out for delivery"), "out for delivery shows");
await shows(q, "Out for delivery");
await p.waitForTimeout(2500);
const body = await p.locator("body").innerText();
const leaks = [other, "Mesquite", "Idris"].filter((w) => body.includes(w) || seen.some((s) => s.includes(w)));
ok(!leaks.length, `multi-stop route: nothing about the other stop on the page or in its data${leaks.length ? ` (${leaks})` : ""}`);
ok(await p.locator(".club-pin-home").count() <= 1, "map has only this member's address");
ok(!/\d+ min\b/.test(body), "multi-stop route: no made-up minutes, the window instead");
await shot(p, "out-multistop");
const mapPins = await q.locator(".club-pin-home").count();
ok(mapPins <= 1 && !(await q.locator("body").innerText()).includes("Ocotillo"), "the other member sees only theirs");

const bag = () => p.locator("#cart-button").getAttribute("aria-label");
ok(await shows(p, "Out for delivery"), "still out for delivery until the driver finishes");
await drive(mine, "arrived");
ok(await shows(p, "at your door"), "at the door shows");
ok(!(await p.getByText("How was your delivery").count()), "no rating prompt before delivery");
await drive(mine, "delivered");
ok(await shows(p, "Delivered at"), "delivered shows");
ok(await p.getByRole("heading", { name: /How was your delivery/ }).isVisible(), "rating and comment prompt appears");
await p.waitForTimeout(2500);
ok((await bag()).includes("0 items") && !(await call("/cart?member=scott")).lines.length, `the bag is empty (${await bag()})`);
await shot(p, "delivered");
await p.getByLabel("5 of 5, Excellent").check({ force: true });
await p.getByLabel("Comment (optional)").fill("Right on time");
await p.getByRole("button", { name: "Send rating" }).click();
ok(await p.getByText("Thanks for rating").waitFor({ timeout: 6000 }).then(() => true, () => false), "rating is sent");
ok((await call(`/orders/${mine}`)).rating?.comment === "Right on time", "rating is saved on the order");
await p.reload();
ok(await p.getByText("Thanks for rating").waitFor({ timeout: 9000 }).then(() => true, () => false), "a reload keeps the rating");
await p.goto(`${U}/orders/${mine}/trip?nogate`);
await p.getByText("Stop 1").first().waitFor({ timeout: 9000 }).catch(() => {});
const trip = await p.locator("body").innerText();
ok(!trip.includes("Mesquite") && !trip.includes(other), "trip report has only this delivery");
await q.goto(`${U}/orders/VL-1`);
ok(await shows(q, "No live tracking"), "an unknown order shows no invented driver");
await q.goto(`${U}/orders/${other}`); await shows(q, "Out for delivery");
ok(await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone screen");
await shot(q, "phone");
await b.close();
