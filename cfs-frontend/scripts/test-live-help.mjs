// Live help on a call, in two separate browser sessions: a shopper's and the team's. The shopper opens
// "Speak to someone", gets a code and reads it out; the team opens that cart and changes it; the shopper sees
// it without reloading. Also a wrong code, an expired one, a missed call, and an item that's out of stock.
// The phone service is a stand-in, so nobody is rung:
//   cd cfs-backend && env -i PATH="$PATH" HOME="$HOME" .venv/bin/python -m tests.browser_server 8241 http://localhost:3241 8941
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8241 npx next dev -p 3241
//   [ONLY=guest|member] [SHOTS=dir] node scripts/test-live-help.mjs
import { chromium } from "playwright";
import { signIn } from "./admin-sign-in.mjs";
import { customer, lastCode } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3241";
const A = process.env.AGENT ?? "http://127.0.0.1:8241";
const P = process.env.PHONE ?? "http://127.0.0.1:8941";
const shots = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(80); } return false; };
const post = (url, body) => fetch(url, { method: "POST", body: body && JSON.stringify(body) });
const behave = (b) => post(`${P}/behave`, b);
await fetch(`${P}/calls`); // the stand-in is what's running

const { catalog } = await fetch(`${A}/data`).then((r) => r.json());
const name = (id) => catalog.find((p) => p.id === id).name;
const [Y, Z] = ["flw-001", "vap-003"];
const b = await chromium.launch({ channel: "chrome" });
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1440, height: 1000 } };
const shot = (p, n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
const bag = (p) => p.evaluate(() => JSON.parse(sessionStorage.getItem("club-cart") ?? "[]").map((l) => `${l.id}x${l.qty}`).sort().join());
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

let visitor = Date.now() % 200; // each session its own address: calls are limited per visitor
const page = async (opts, path) => {
  const p = await (await b.newContext({ ...opts, extraHTTPHeaders: { "x-forwarded-for": `10.1.${process.pid % 250}.${++visitor}` } })).newPage();
  p.setDefaultTimeout(20_000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}${path}`, { waitUntil: "domcontentloaded" });
  return p;
};
const dialog = (p) => p.locator("[data-call-dialog] [role=dialog]");
const openHelp = async (p) => {
  for (let t = 0; t < 40 && !(await dialog(p).count()); t++) {
    await p.locator("[data-call-rep]").click({ timeout: 1500 }).catch(() => {});
    await sleep(250);
  }
};
const status = (p, s) => p.locator(`[data-call-status="${s}"]`).waitFor().then(() => true, () => false);
const codeOn = async (p) => { await until(async () => (await p.locator("[data-cart-code]").getAttribute("data-cart-code"))?.length === 6); return p.locator("[data-cart-code]").getAttribute("data-cart-code"); };

// the team's session, signed in on another "computer"
const t = await page(DESK, "/admin/calls?nogate");
await signIn(t, A, "6025550103");
const typeCode = async (c) => { await t.fill("#guest-code", c); await t.getByRole("button", { name: "Open this cart" }).click(); };
const cart = (c) => t.locator(`[data-guest-cart="${c}"]`);
const add = async (id) => { await t.fill("#add-product", name(id)); await t.locator("li", { hasText: name(id) }).getByRole("button", { name: "Add", exact: true }).first().click(); };

/** The team opens the code, adds and removes; the shopper's page follows by itself. */
async function helped(who, p, code) {
  await p.evaluate(() => (window.__same = true));
  await typeCode(code.toLowerCase());
  ok(await until(() => cart(code).isVisible()), `${who}: the code opens their cart`);
  await add(Y);
  let start = Date.now();
  ok(await until(async () => (await bag(p)).includes(`${Y}x1`)), `${who}: an added item shows on their page (${Date.now() - start} ms)`);
  await add(Z);
  ok(await until(async () => (await bag(p)).includes(`${Z}x1`)), `${who}: and a second`);
  await shot(t, `${who}-team`);
  await t.getByRole("button", { name: `Remove ${name(Y)}` }).click();
  start = Date.now();
  ok(await until(async () => !(await bag(p)).includes(Y)), `${who}: a removed one goes (${Date.now() - start} ms)`);
  ok(await p.evaluate(() => window.__same === true), `${who}: their page never reloaded`);
}

const only = process.env.ONLY;
let fresh = "", guestBag = async () => true;

// ---------------------------------------------------------------- a guest
async function guest() {
const bystander = await page(DESK, `/shop?nogate`);
const g = await page(PHONE, `/shop?nogate`);
await openHelp(g);
const words = await dialog(g).innerText();
ok(words.includes("Please sign in or provide your phone number below"), "guest: the new line is there");
ok(!/How should we reach you|We.ll call you, then ring/.test(words), "guest: the old lines are gone");
ok((await g.locator("[data-cart-code]").count()) === 0, "guest: no code before they've given a number");
await shot(g, "guest-ask");
await behave({});
const num = `60255501${20 + (Date.now() % 70)}`;
await g.fill("#call-phone", num);
await g.getByRole("button", { name: "Call me" }).click();
const code = await codeOn(g);
ok(/^[A-Z0-9]{6}$/.test(code), `guest: gets a code (${code})`);
ok((await dialog(g).innerText()).includes("Use this code for live help filling your cart"), "guest: with the new words beside it");
ok(await status(g, "connected"), "guest: connected to the team");
await shot(g, "guest-code");
ok(await fits(g), "guest: fits a phone");
await helped("guest", g, code);
ok((await bag(bystander)) === "", "someone else's cart didn't change");

// the screen can be closed and opened, or the page reloaded, without another call
const calls = () => fetch(`${P}/calls`).then((r) => r.json()).then((c) => c.length);
const placed = await calls();
await g.getByRole("button", { name: "Back to the shop" }).click();
await g.reload({ waitUntil: "domcontentloaded" });
await openHelp(g);
ok(!/You.re connected/.test(await dialog(g).innerText()), "guest: an earlier call isn't still called connected");
ok((await codeOn(g)) === code && (await calls()) === placed, "guest: the same code after closing and reloading, and no second call");

// out of stock: it sold out since the team's page loaded
await post(`${A}/test/stock/${Y}/out`);
await add(Y);
ok(await until(async () => (await t.locator("[data-cart-error]").innerText()).includes("is out of stock")), "out of stock: the team is told");
await sleep(1500);
ok(!(await bag(g)).includes(Y), "out of stock: it isn't added");
await shot(t, "out-of-stock");
await post(`${A}/test/stock/${Y}/in`);
const gone = catalog.find((p) => !p.in_stock && !p.retired);
await t.fill("#add-product", gone.name);
const outRow = t.locator("li", { hasText: gone.name }).filter({ hasText: "Out of stock" }).first();
ok(await outRow.getByRole("button", { name: "Add", exact: true }).isDisabled(), "out of stock: marked in the search, and can't be picked");

// wrong and expired codes
await typeCode("QQQQQQ");
ok(await until(async () => /No cart has the code QQQQQQ/.test(await t.locator("[data-code-problem]").innerText())), "wrong code: says so");
await sleep(3500); // the page keeps refreshing: that must not use up their tries
await post(`${A}/test/expire/${code}`);
await typeCode(code);
ok(await until(async () => /has expired/.test(await t.locator("[data-code-problem]").innerText())), "expired code: says so, and to ask for a new one");
await shot(t, "expired");
await g.reload({ waitUntil: "domcontentloaded" });
await openHelp(g);
fresh = await codeOn(g);
ok(fresh !== code, "expired code: opening the screen again gives a new one");
await typeCode(fresh);
ok(await until(async () => (await cart(fresh).innerText()).includes(name(Z))), "expired code: the new one opens the same cart");

// a missed call
await behave({ rep: "ignores" });
await g.getByRole("button", { name: "Call me again" }).click();
await g.fill("#call-phone", num);
await g.getByRole("button", { name: "Call me" }).click();
ok(await status(g, "missed"), "missed call: they're told it was missed");
ok(/call you back/i.test(await dialog(g).innerText()) && (await codeOn(g)) === fresh, "missed call: and that we'll call back, with the code still there");
await shot(g, "guest-missed");
ok(await until(() => t.locator("li", { hasText: `+1${num}` }).filter({ hasText: "Missed" }).first().isVisible()), "missed call: it's in the team's queue");
guestBag = async () => (await bag(g)) === `${Z}x1`;
}

// ---------------------------------------------------------------- a member, who starts as a guest and signs in from the screen
async function member() {
await behave({});
const who = await customer(A, { first: "Robin" });
await sleep(1000);
const m = await page(DESK, "/shop?nogate");
await openHelp(m);
await m.locator("[data-call-signin]").click();
await m.locator("#phone").waitFor();
await until(async () => { await m.fill("#phone", who.phone); await m.getByRole("button", { name: "Text me a code" }).click({ timeout: 1500 }); return true; });
await m.locator("#code").waitFor();
await m.fill("#code", await lastCode(A, who.phone));
await m.getByRole("button", { name: "Confirm" }).click();
await dialog(m).waitFor();
const mine = await codeOn(m);
ok(/^[A-Z0-9]{6}$/.test(mine) && mine !== fresh, `member: signing in brings them back to the screen with a code (${mine})`);
ok(await status(m, "connected"), "member: and calls the number on their account");
await shot(m, "member-code");
await helped("member", m, mine);
ok(await until(async () => (await fetch(`${A}/cart`, { headers: who.headers }).then((r) => r.json())).lines.map((l) => l.id).join() === Z), "member: it's their account's cart");
if (!only) ok(await guestBag(), "and the guest's cart is as it was");
}

if (only !== "member") await guest();
if (only !== "guest") await member();
await Promise.race([b.close(), sleep(5000)]); // Chrome can hang while closing
process.exit();
