// With no stock source on, nothing can be confirmed: the shop still shows everything, says "Out of stock", and
// nothing can be added, on a phone and a computer. The team sees why, and can switch an item on by hand.
//   cd cfs-backend && env -i PATH="$PATH" HOME="$HOME" .venv/bin/python -m tests.browser_server 8242 http://localhost:3242 8942 off
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8242 npx next dev -p 3242
// The website keeps the shop's data for up to a minute, so start both fresh.
//   [ONLY=team] [SHOTS=dir] node scripts/test-no-stock-source.mjs
import { chromium } from "playwright";
import { adminHeader, signIn } from "./admin-sign-in.mjs";
import { codeOf } from "./cart-code.mjs";

const U = process.env.SITE ?? "http://localhost:3242";
const A = process.env.AGENT ?? "http://127.0.0.1:8242";
const shots = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(100); } return false; };
const ID = "flw-001";
const { catalog } = await fetch(`${A}/data`).then((r) => r.json());
const name = catalog.find((p) => p.id === ID).name;
ok(catalog.length > 0 && catalog.every((p) => !p.in_stock && p.stock.status === "unknown"), `nothing is confirmed (${catalog.length} products)`);

const b = await chromium.launch({ channel: "chrome" });
const open = async (opts, path) => {
  const p = await (await b.newContext(opts)).newPage();
  p.setDefaultTimeout(15_000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}${path}`, { waitUntil: "domcontentloaded" });
  return p;
};
const SIZES = { phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, computer: { viewport: { width: 1440, height: 1000 } } };
const adds = (p) => p.getByRole("button", { name: /^add\b.*(cart|bag)|^add$/i }).count();
for (const [size, opts] of process.env.ONLY === "team" ? [] : Object.entries(SIZES)) {
  const p = await open(opts, `/shop/${ID}?nogate`);
  await p.getByRole("heading", { name }).first().waitFor();
  ok(await until(() => p.getByText("Out of stock").first().isVisible()), `${size}: the product is shown, and says out of stock`);
  ok(!/unknown|to be confirmed/i.test(await p.locator("body").innerText()), `${size}: and nothing about it being unconfirmed`);
  ok((await adds(p)) === 0, `${size}: no way to add it`);
  if (shots) await p.screenshot({ path: `${shots}/off-product-${size}.png` });
  await p.goto(`${U}/shop?nogate`, { waitUntil: "domcontentloaded" });
  ok(await until(async () => (await p.getByText("Out of stock").count()) > 5), `${size}: the shop lists products as out of stock`);
  ok((await adds(p)) === 0, `${size}: and none can be added`);
  if (shots) await p.screenshot({ path: `${shots}/off-shop-${size}.png`, fullPage: false });
}

// the team: refused until someone says it's there
const h = { ...(await adminHeader(A, "6025550104")), "Content-Type": "application/json" };
const g = await fetch(`${A}/guests`, { method: "POST" }).then((r) => r.json());
const code = await codeOf(A, g.id);
const t = await open(SIZES.computer, "/admin/calls?nogate");
await signIn(t, A, "6025550103");
await t.fill("#guest-code", code);
await t.getByRole("button", { name: "Open this cart" }).click();
await t.fill("#add-product", name);
const row = t.locator("li", { hasText: name }).filter({ hasText: "Out of stock (not confirmed)" }).first();
ok(await until(() => row.isVisible()) && await row.getByRole("button", { name: "Add", exact: true }).isDisabled(), "team: told it's not confirmed, and can't add it");
await fetch(`${A}/admin/stock/${ID}/manual`, { method: "POST", headers: h, body: JSON.stringify({ status: "in_stock" }) });
const p = await open(SIZES.computer, `/shop/${ID}?nogate`);
ok(await until(async () => { if ((await adds(p)) > 0) return true; await sleep(2000); await p.reload({ waitUntil: "domcontentloaded" }); await sleep(1000); return false; }, 90_000), "switched on by hand, it can be added");

// many at once on the Stock page, at both sizes: a category, then a brand
const rowsOf = () => fetch(`${A}/admin/stock`, { headers: h }).then((r) => r.json()).then((d) => d.rows);
const cookies = await t.context().cookies();
for (const [size, [label, key, value]] of [["computer", ["Category", "category", "Edibles"]], ["phone", ["Brand", "brand", "Copperstate Farms"]]]) {
  const context = await b.newContext(SIZES[size]);
  await context.addCookies(cookies);
  const s = await context.newPage();
  await s.goto(`${U}/admin/stock?nogate`, { waitUntil: "domcontentloaded" });
  await s.getByLabel(label, { exact: true }).selectOption(value);
  const before = await rowsOf(), mine = before.filter((r) => r[key] === value).length;
  await s.getByLabel(`Select all ${mine}`).check();
  if (shots) await s.screenshot({ path: `${shots}/bulk-${size}.png` });
  await s.getByRole("button", { name: "In stock for a day" }).click();
  await until(async () => (await rowsOf()).filter((r) => r[key] === value).every((r) => r.stock.status === "in_stock"));
  const after = await rowsOf();
  ok(after.filter((r) => r[key] === value).every((r) => r.stock.status === "in_stock"), `${size}: all ${mine} in ${value} set in stock at once`);
  ok(after.every((r, i) => r[key] === value || r.stock.status === before[i].stock.status), `${size}: and nothing else changed`);
  ok(await s.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${size}: nothing runs off the screen`);
}
{
  const s = await (async () => { const c = await b.newContext(SIZES.computer); await c.addCookies(cookies); return c.newPage(); })();
  await s.goto(`${U}/admin/stock?nogate`, { waitUntil: "domcontentloaded" });
  await s.locator("[data-stock-row]").first().waitFor();
  ok((await s.locator("[data-ending]").count()) === 0, "just set: no warning yet");
}
// a day later
await fetch(`${A}/test/age-switches`, { method: "POST" });
const s = await (async () => { const c = await b.newContext(SIZES.computer); await c.addCookies(cookies); return c.newPage(); })();
await s.goto(`${U}/admin/stock?nogate`, { waitUntil: "domcontentloaded" });
ok(await until(async () => /It has ended for \d+/.test(await s.locator("[data-ending]").innerText())), "a day later: the team is told it has ended");
if (shots) await s.screenshot({ path: `${shots}/ended.png` });
await s.getByRole("button", { name: "Show them" }).click();
await s.getByLabel(/^Select all \d+/).check();
await s.getByRole("button", { name: "In stock for a day" }).click();
ok(await until(async () => (await s.locator("[data-ending]").count()) === 0), "and can set them all again");
await Promise.race([b.close(), sleep(5000)]); // Chrome can hang while closing
process.exit();
