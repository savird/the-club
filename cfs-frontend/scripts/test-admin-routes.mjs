// /admin/routes against the real backend: make routes, move a stop, send, send again. Phone and computer size.
// Everyone and every address is made up. Needs a fresh throwaway backend (orders are placed as of now, so today):
//   cd cfs-backend && env -i PATH="$PATH" HOME="$HOME" VAL_OWNER_PHONES=+16025550105 NORA_SMS_DRY_RUN=1 STOCK_SOURCE=catalog .venv/bin/uvicorn main:app --port 8384
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8384 npx next start -p 3384
//   SITE=http://localhost:3384 AGENT=http://127.0.0.1:8384 node scripts/test-admin-routes.mjs [screenshot folder]
import { chromium } from "playwright";
import { adminHeader, signIn } from "./admin-sign-in.mjs";
import { customer } from "./customer-sign-in.mjs";
import { driver } from "./driver-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3384", A = process.env.AGENT ?? "http://127.0.0.1:8384", OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sms = () => fetch(`${A}/sms/status`).then((r) => r.json());
if (!(await sms()).dry_run) { console.log("Use a throwaway backend, started with NORA_SMS_DRY_RUN=1."); process.exit(1); }
const team = await adminHeader(A);
const call = async (path, method = "GET", body, headers = team) => {
  const r = await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(d)}`);
  return d;
};
if ((await call("/admin/overview")).shared !== false) { console.log("This backend is live."); process.exit(1); }

const WEST = -112.2, EAST = -111.85;
async function order(first, location) {
  const c = await customer(A, { first, address: "" });
  const line = `${100 + first.length} Zzyzx Test Way, Phoenix, AZ`;
  await call("/account/addresses", "POST", { line, label: "Home", ...(location && { location }) }, c.headers);
  await call("/cart", "PUT", { lines: [{ id: "edb-003", qty: 2 }] }, c.headers);
  const { order: o } = await call("/orders/checkout", "POST", { member: c.id, day: "Today", slot: "11am - 1pm", address: "Home", promo: "PILOT", notify: false });
  return { ...o, first };
}
const dana = await driver(A, team, { name: "Dana Westwood" }), ana = await driver(A, team, { name: "Ana Eastman" });
const all = [];
for (const [n, at] of [["Wanda", [WEST, 33.45]], ["Wes", [WEST - 0.01, 33.46]], ["Eli", [EAST, 33.42]], ["Edith", [EAST, 33.42]]]) all.push(await order(n, at));
const lost = await order("Lost");
all.push(lost);
const stored = async (id) => (await call("/admin/overview")).orders.find((o) => o.id === id);

const b = await chromium.launch({ channel: "chrome" });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1100 } });
const p = await ctx.newPage();
p.setDefaultTimeout(20000);
p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
const asked = [];
let answer = true;
p.on("dialog", (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
const plans = [];
p.on("request", (r) => /api\/admin\/routes\//.test(r.url()) && plans.push([r.url().split("/").pop(), r.postDataJSON()]));
const shot = async (f, page = p) => OUT && (await page.waitForTimeout(1500), await page.screenshot({ path: `${OUT}/routes-${f}.png`, fullPage: true }));

await new Promise((r) => setTimeout(r, 31000)); // the owner's number gets one sign-in code every 30 seconds
await p.goto(`${U}/admin/routes?nogate`);
await signIn(p, A, "6025550105");
const route = (d) => p.getByRole("region", { name: `${d.name}’s route` });
const names = async (d) => (await route(d).locator("li p.font-medium").allInnerTexts()).map((s) => s.split(" ")[0]).sort().join();
const idle = () => p.locator("[aria-busy=false]").waitFor();
const pins = () => p.locator("[data-pin]").count();

await p.getByRole("button", { name: "Make routes", exact: true }).click();
await route(dana).waitFor();
ok((await p.locator("nav a[aria-current=page]").first().innerText()) === "Routes", "Routes is in the menu");
const both = [await names(dana), await names(ana)].sort((x, y) => x.length - y.length);
ok(both.join().split(",").length === 5 && both.some((x) => x.includes("Wanda") && x.includes("Wes")) && both.some((x) => x.includes("Eli") && x.includes("Edith")), `five orders split by side of town (${both.join(" | ")})`);
await p.locator("[data-pin]").nth(3).waitFor({ timeout: 5000 }).catch(() => {}); // the map loads after the lists
console.log("     pins:", await pins(), "unknown:", await p.getByText("couldn’t be found on the map").count());
ok(await pins() === 4 && await p.getByText("couldn’t be found on the map").count() === 1, "four numbered pins, and a warning on the address with no location");
ok((await route(dana).getByText(/2 items: 2 × /).count()) > 0 && /mi · finishes about \d/.test(await route(dana).innerText()), "stops show their items; the route shows miles and finish");
await p.waitForFunction(() => document.querySelectorAll(".leaflet-tile-loaded").length > 3);
ok(true, "map tiles loaded");
await shot("desktop");

const [west, east] = (await names(dana)).includes("Wanda") ? [dana, ana] : [ana, dana];
await p.getByRole("button", { name: `Move Wanda Tester to ${east.name}` }).click();
await p.waitForTimeout(300); await idle();
ok((await names(east)).includes("Wanda") && !(await names(west)).includes("Wanda"), "moving a stop puts it on the other route");
ok(!(await stored(all[0].id)).driver, "nothing is assigned before sending");

answer = false;
await p.getByRole("button", { name: "Send routes", exact: true }).click();
ok(asked.length === 1 && /Val will text members/.test(asked[0]) && !plans.some(([k]) => k === "send"), "Send asks first, and No sends nothing");
answer = true;
await p.getByRole("button", { name: "Send routes", exact: true }).click();
const result = p.getByRole("status").filter({ hasText: /Routes sent|Sent, with/ });
await result.waitFor(); await idle();
ok(/5 members texted/.test(await result.innerText()), `it says what was sent (${(await result.innerText()).replace(/\s+/g, " ")})`);
ok(await p.getByText("Sent", { exact: true }).count() === 5, "every stop is marked Sent");
ok((await stored(all[0].id)).driver?.id === east.id, "the moved stop belongs to the driver it was moved to");
await shot("desktop-sent");

await p.getByRole("button", { name: `Move Wanda Tester to ${west.name}` }).click();
await p.getByText(`With ${east.name} until you send`).waitFor();
ok(true, "a sent stop that's moved says who still has it");
await p.getByLabel("Text members their delivery time").uncheck();
const texts = (await sms()).outbox.length;
await idle();
await p.getByRole("button", { name: "Send routes", exact: true }).click();
await result.waitFor(); await idle();
ok(/Members won’t be texted/.test(asked.at(-1)) && /No members texted/.test(await result.innerText()) && (await sms()).outbox.length === texts, "with texting off, no one is texted");
ok((await stored(all[0].id)).driver?.id === west.id, "sending again moves the stop to its new driver");

await order("Newt", [EAST, 33.5]);
await p.getByText(/1 new order since/).waitFor();
ok(true, "a new order is pointed out");
// One is picked up: it must be pointed out, then leave the routes.
await call(`/admin/orders/${all[1].id}`, "PATCH", { status: "packed", notify: false });
await call(`/admin/orders/${all[1].id}`, "PATCH", { status: "out", notify: false });
await p.getByText(/Wes Tester: already picked up/).waitFor();
await p.getByRole("button", { name: `Move Eli Tester` }).click();
await p.getByRole("alert").filter({ hasText: all[1].id }).waitFor();
ok(true, "a plan with an order that's gone shows the backend's reason");
await p.getByRole("button", { name: "Make routes again" }).click();
await p.waitForTimeout(300); await idle();
const after = `${await names(dana)},${await names(ana)}`;
ok(after.includes("Newt") && !after.includes("Wes") && await p.getByText(/new order since|already picked up or/).count() === 0, `making them again brings it up to date (${after})`);

// All on one driver, then one driver only.
for (let n = 0; n < 6 && await route(ana).locator("li").count(); n++) { await route(ana).getByRole("button", { name: /^Move/ }).first().click(); await p.waitForTimeout(400); await idle(); }
ok(await route(ana).getByText("No stops.").count() === 1 && await route(dana).locator("li").count() === 5, "every stop can go to one driver, and the other route stays, empty");
await p.getByRole("button", { name: "Send routes", exact: true }).click();
await result.waitFor(); await idle();
ok(await route(ana).count() === 1, "and it can be sent");
await p.getByRole("button", { name: ana.name, exact: true }).click();
await p.getByRole("button", { name: "Make routes", exact: true }).click();
await route(dana).waitFor();
ok(await p.getByRole("button", { name: /^Move/ }).count() === 0 && await route(ana).count() === 0, "with one driver there's one route and nothing to move");

// What the backend rarely says: late, problems, no answer. These answers are made up here.
await p.route("**/api/admin/routes/plan", async (r) => { const a = await r.fetch(); const d = await a.json(); d.routes[0].late = true; await r.fulfill({ response: a, json: d }); });
await p.getByRole("button", { name: "Make routes again" }).click();
await p.getByText(/^Too late: at least one stop/).waitFor();
await p.route("**/api/admin/routes/send", (r) => r.fulfill({ json: { ok: true, routes: [], texted: 1, problems: ["VL-TEST: the text wasn't sent."] } }));
await idle();
await p.getByRole("button", { name: /^Send routes/ }).click();
await p.getByText("VL-TEST: the text wasn't sent.").waitFor();
ok(await p.getByText("Sent, with problems").count() === 1 && await p.getByText("1 member texted").count() === 1, "late routes and problems are shown (stubbed)");
await p.route("**/api/admin/routes/send", (r) => r.abort());
await idle();
await p.getByRole("button", { name: /^Send routes/ }).click();
await p.getByText(/may or may not have been sent/).waitFor();
ok(true, "no answer to a send isn't called a failure (stubbed)");

// A phone, signed in as the same person.
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
for (const theme of ["light", "dark"]) {
  const q = await phone.newPage();
  q.setDefaultTimeout(20000);
  q.on("pageerror", (e) => ok(false, `phone: page error: ${e.message}`));
  q.on("dialog", (d) => d.accept());
  await q.goto(`${U}/admin/routes?nogate`);
  await q.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
  await q.getByRole("button", { name: "Make routes", exact: true }).tap();
  await q.getByRole("region", { name: `${ana.name}’s route` }).waitFor();
  await q.getByRole("button", { name: /^Move/ }).first().tap();
  await q.waitForTimeout(400); await q.locator("[aria-busy=false]").waitFor();
  const wide = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(wide <= 0, `phone, ${theme}: moving works and nothing runs off the side`);
  if (theme === "light") {
    await q.getByRole("button", { name: /^Send routes/ }).tap();
    await q.getByText(/^Routes sent$|^Sent, with/).waitFor();
    await q.locator("[aria-busy=false]").waitFor();
    await q.waitForTimeout(1500); // the page scrolls smoothly
    const top = (await q.getByRole("status").filter({ hasText: /Routes sent|Sent, with/ }).boundingBox()).y;
    ok(top > 90 && top < 700, `phone: the routes can be sent, and the page goes to the result (${Math.round(top)}px down)`);
  }
  await shot(`phone-${theme}`, q);
}
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
