// The cart on an open page changes the moment someone else changes it, on another copy of the backend: Val by text (a
// separate process, like the Mac that answers texts) and the team. The page is told, and doesn't keep asking.
// Needs two throwaway dry-run backends on one database with Realtime (or its stand-in, tests/fake_realtime.py):
//   SITE=http://localhost:3271 AGENT=http://127.0.0.1:8271 AGENT2=http://127.0.0.1:8272 BACKEND_ENV="POSTGRES_URL=... SUPABASE_URL=... ..."
//   [RT_PID=<the stand-in's process, to stop it at the end>] node scripts/test-live-cart.mjs
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { guestId } from "./cart-code.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";

const { SITE: U, AGENT: A, AGENT2: B, BACKEND_ENV = "", RT_PID } = process.env;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return Date.now() - t; await sleep(20); } return 0; };
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }

const env = { PATH: process.env.PATH, HOME: process.env.HOME, NORA_SMS_DRY_RUN: "1", ...Object.fromEntries(BACKEND_ENV.split(" ").filter(Boolean).map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)])) };
const byText = (id, op, pid, qty) => execFileSync(".venv/bin/python", ["-c", `import sys, time
from app.store import cart_store
cart_store.lines(sys.argv[1])
print(time.time() * 1000)
cart_store.apply(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), source="sms")`, id, op, pid, String(qty)], { cwd: "../cfs-backend", env, encoding: "utf8" });
const [X, Y] = ["edb-003", "flw-001"];
const dana = await customer(A, { first: "Dana" }), other = await customer(A, { first: "Riley" });
const team = await adminHeader(B);
const byTeam = (id, op, pid, qty) => fetch(`${B}/admin/cart`, { method: "POST", headers: { ...team, "Content-Type": "application/json" }, body: JSON.stringify({ member: id, op, id: pid, qty }) }).then((r) => r.ok);

for (const id of [X, Y]) await fetch(`${B}/admin/stock/${id}/manual`, { method: "POST", headers: { ...team, "Content-Type": "application/json" }, body: JSON.stringify({ status: "in_stock" }) });

const b = await chromium.launch({ channel: "chrome" });
const open = async (who) => {
  const c = await b.newContext({ viewport: { width: 1280, height: 900 } });
  if (who) await signInAs(c, U, who);
  const p = await c.newPage(), seen = { asked: 0, heard: [], topics: new Set() };
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  p.on("request", (r) => { if (r.url().includes("/api/val/cart?") && r.method() === "GET") seen.asked++; });
  p.on("websocket", (w) => w.url().includes("/realtime/v1") && w.on("framereceived", (f) => { const t = String(f.payload); if (t.includes('"broadcast"') && t.includes('"changed"')) seen.heard.push(t); }));
  await p.goto(`${U}/shop`, { waitUntil: "load" });
  return { p, seen, bag: () => p.evaluate(() => JSON.parse(sessionStorage.getItem("club-cart") ?? "[]").map((l) => `${l.id}x${l.qty}`).sort().join()) };
};
const one = await open(dana), two = await open(dana), else_ = await open(other);
await sleep(6000); // everyone connected
const before = one.seen.asked;
await sleep(5000);
ok(one.seen.asked - before <= 1, `an open page isn't asking all the time (${one.seen.asked - before} in 5 s)`);

const at = Number(byText(dana.id, "add", X, 2));
await until(async () => (await one.bag()) === `${X}x2`);
ok((await one.bag()) === `${X}x2`, `added by text: on the page within ${Math.round(Date.now() - at)} ms`);
ok(await one.p.getByText(/text/i).first().isVisible(), "and the page says it came from a text");
const t = Date.now();
ok(await byTeam(dana.id, "add", Y, 1), "the team adds something on a call, through the other copy");
await until(async () => (await one.bag()) === `${X}x2,${Y}x1`);
ok((await one.bag()) === `${X}x2,${Y}x1`, `added by the team: on the page within ${Date.now() - t} ms`);
ok((await until(async () => (await two.bag()) === `${X}x2,${Y}x1`)) > 0, "the same on their other tab");
await byTeam(dana.id, "remove", X, 0);
ok((await until(async () => (await one.bag()) === `${Y}x1`)) > 0, "removed by the team: gone from the page");
ok((await else_.bag()) === "" && else_.seen.heard.length === 0, "someone else's page heard nothing");
const frames = one.seen.heard.join("");
ok(one.seen.heard.length >= 3 && ![X, Y, dana.id, "Dana", "sms", "admin"].some((s) => frames.includes(s)), "the signals say nothing about the cart or the customer");

const guest = await open();
await guest.p.evaluate((x) => sessionStorage.setItem("club-cart", JSON.stringify([{ id: x, qty: 1 }])), X);
await guest.p.reload({ waitUntil: "load" });
await until(() => guestId(guest.p));
const gid = await guestId(guest.p);
await sleep(5000);
byText(gid, "add", Y, 3);
ok((await until(async () => (await guest.bag()) === `${X}x1,${Y}x3`)) > 0, `a guest's page changes too (${await guest.bag()})`);

// off screen: not connected; back on: caught up
await one.p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
await sleep(1000);
const n = one.seen.heard.length;
await byTeam(dana.id, "set", Y, 5); await sleep(2000);
ok(one.seen.heard.length === n, "a page off screen isn't connected");
await one.p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
ok((await until(async () => (await one.bag()) === `${Y}x5`)) > 0, "and catches up when it's back");
await sleep(3000);

if (RT_PID) {
  process.kill(Number(RT_PID));
  await sleep(4000);
  await byTeam(dana.id, "set", Y, 7);
  ok((await until(async () => (await one.bag()) === `${Y}x7`, 6000)) > 0, "Realtime gone: the page goes back to asking, and still changes");
}
await Promise.race([b.close(), sleep(5000)]);
process.exit();
