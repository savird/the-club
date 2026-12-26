// A guest's cart while they're on the phone, on a phone and a computer: the team finds it by the code
// on their screen, edits show up live without the page reloading, nobody else's cart changes, and the
// cart goes with them when they sign up. Setup as in test-guest-call.mjs (nobody is rung):
//   SITE=http://localhost:3210 AGENT=http://127.0.0.1:8210 [SHOTS=dir] [ONLY=phone|computer] node scripts/test-guest-cart.mjs
import { chromium } from "playwright";
import { signIn } from "./admin-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3210";
const A = process.env.AGENT ?? "http://127.0.0.1:8210";
const shots = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const soon = (p) => Promise.race([p, sleep(5000)]); // Chrome can hang while closing
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; };

const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }

const { catalog } = await fetch(`${A}/data`).then((r) => r.json());
const name = (id) => catalog.find((p) => p.id === id).name;
const [X, Y, Z] = ["edb-003", "flw-001", "vap-001"];
const member = (m) => fetch(`${A}/cart?member=${m}`).then((r) => r.json()).then((d) => JSON.stringify(d.lines));
const SIZES = { phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, computer: { viewport: { width: 1440, height: 1000 } } };

const b = await chromium.launch({ channel: "chrome" });
const bag = (p) => p.evaluate(() => JSON.parse(sessionStorage.getItem("club-cart") ?? "[]").map((l) => `${l.id}x${l.qty}`).sort().join());
const guestPage = async (opts, id) => {
  const p = await (await b.newContext(opts)).newPage();
  p.setDefaultTimeout(15_000);
  await p.goto(`${U}/shop/${id}?nogate&as=guest`, { waitUntil: "domcontentloaded" });
  await until(async () => {
    if ((await bag(p)) === `${id}x1`) return true;
    await p.getByRole("button", { name: "Add to cart" }).first().click({ timeout: 2000 }).catch(() => {});
    await sleep(500);
    return (await bag(p)) === `${id}x1`;
  });
  await until(() => p.evaluate(() => !!localStorage.getItem("club-guest")));
  // adding something opens the cart over the page; close it, as a shopper would
  await until(async () => { if (!(await p.getByRole("dialog", { name: "Cart" }).isVisible())) return true; await p.keyboard.press("Escape"); await sleep(400); return false; });
  return { p, code: await p.evaluate(() => JSON.parse(localStorage.getItem("club-guest") ?? "{}").code) };
};

for (const [size, opts] of Object.entries(SIZES).filter(([s]) => !process.env.ONLY || s === process.env.ONLY)) {
  const { p, code } = await guestPage(opts, X);
  const other = await guestPage(SIZES.computer, Y); // someone else shopping at the same time
  ok(/^[A-Z0-9]{4}$/.test(code ?? "") && code !== other.code, `${size}: each guest gets their own code (${code}, ${other.code})`);
  await p.evaluate(() => (window.__sameTab = true));
  const scott = await member("scott");

  // the team, on the same size of screen, types in the code
  const t = await (await b.newContext(opts)).newPage();
  t.setDefaultTimeout(15_000);
  await t.goto(`${U}/admin/calls?nogate`, { waitUntil: "domcontentloaded" });
  await signIn(t, A, { phone: "6025550103", computer: "6025550104" }[size]);
  await t.fill("#guest-code", code.toLowerCase());
  await t.getByRole("button", { name: "Open this cart" }).click();
  const cart = t.locator(`[data-guest-cart="${code}"]`);
  ok(await until(async () => (await cart.innerText().catch(() => "")).includes(name(X))), `${size}: the team sees what's in it`);

  // the team adds one while the guest changes theirs at the same moment
  await t.fill("#add-product", name(Z));
  const start = Date.now();
  await Promise.all([
    t.locator("li", { hasText: name(Z) }).getByRole("button", { name: "Add" }).first().click(),
    p.getByRole("button", { name: "Add to cart" }).first().click(),
  ]);
  const both = [`${X}x2`, `${Z}x1`].sort().join();
  ok(await until(async () => (await bag(p)) === both), `${size}: the team's item appears, and the guest's own change is kept (${Date.now() - start} ms)`);
  ok(await until(async () => { const s = await cart.innerText(); return s.includes(name(Z)) && /3 items/.test(s); }), `${size}: the team sees the same cart`);
  if (shots) { await p.waitForTimeout(400); await p.screenshot({ path: `${shots}/cart-${size}-guest.png` }); await t.screenshot({ path: `${shots}/cart-${size}-team.png`, fullPage: true }); }
  ok((await t.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${size}: the team's page fits the screen`);

  await t.getByRole("button", { name: `Remove ${name(X)}` }).click();
  ok(await until(async () => (await bag(p)) === `${Z}x1`), `${size}: an item the team removes goes from the guest's page`);
  await sleep(2500);
  ok((await bag(p)) === `${Z}x1`, `${size}: and stays gone`);
  ok(await p.evaluate(() => window.__sameTab === true), `${size}: the page never reloaded or moved`);
  ok((await bag(other.p)) === `${Y}x1`, `${size}: the other guest's cart didn't change`);
  ok((await member("scott")) === scott, `${size}: no member's cart changed`);

  // an edit made while the page is away (answering the call) survives a reload
  await t.getByRole("button", { name: `One more ${name(Z)}` }).click();
  await p.reload({ waitUntil: "domcontentloaded" });
  ok(await until(async () => (await bag(p)) === `${Z}x2`), `${size}: a reload keeps the team's edit`);

  // sign up, with the team still editing
  await p.goto(`${U}/join`, { waitUntil: "domcontentloaded" });
  const next = () => p.getByRole("button", { name: "Continue", exact: true }).click();
  // the team types in what they said out loud; it's offered on the guest's page, and used only if they tap
  const typed = { password: "Only-On-My-Screen-9" };
  const leaked = [];
  p.on("request", (r) => (r.postData() ?? "").includes(typed.password) && leaked.push(r.url()));
  await t.fill("#su-name", "Dana Test");
  await t.fill("#su-email", "dana@example.com");
  await t.fill("#su-mobile", "602 555 0140");
  await t.getByRole("button", { name: "Send to their screen" }).click();
  const help = p.locator("[data-signup-help]");
  ok(await help.waitFor().then(() => true, () => false), `${size}: the team's details are offered on the guest's sign-up page`);
  ok((await p.inputValue("#name")) !== "Dana Test", `${size}: nothing is filled in until they tap`);
  if (shots) await p.screenshot({ path: `${shots}/signup-${size}.png`, fullPage: true });
  await help.getByRole("button", { name: "Use these" }).click();
  ok((await p.inputValue("#name")) === "Dana Test" && (await p.inputValue("#email")) === "dana@example.com" && (await p.inputValue("#mobile")).replace(/\D/g, "").endsWith("6025550140"), `${size}: tapping fills in the three details`);
  for (const id of ["#password", "#password-confirm"]) await p.fill(id, typed.password);
  await sleep(3500); // long enough for the team's page to refresh
  ok(!(await t.content()).includes(typed.password) && !leaked.length, `${size}: the password never leaves the guest's screen`);
  ok((await t.locator('input[type="password"]').count()) === 0, `${size}: the team's page has nowhere to type a password`);
  await until(async () => { await next().catch(() => {}); return p.getByRole("button", { name: /sample ID/ }).isVisible(); });
  await p.getByRole("button", { name: /sample ID/ }).click();
  await p.getByRole("button", { name: /Verify my ID/ }).click();
  await p.getByText("ID verified").waitFor();
  await next();
  await p.getByText("Eligible to buy in Arizona").waitFor();
  await next();
  await t.fill("#add-product", name(Y));
  await t.locator("li", { hasText: name(Y) }).getByRole("button", { name: "Add" }).first().click();
  await p.getByRole("button", { name: "Chase" }).click();
  await p.getByRole("button", { name: "Continue to Chase" }).click();
  await p.getByRole("button", { name: "Verify" }).click();
  await p.getByRole("button", { name: /Link checking/ }).click();
  await p.getByText("linked.").waitFor();
  await next();
  await p.getByRole("button", { name: /Start membership/ }).click();
  await p.getByText(/Welcome to Val/).waitFor();
  const full = [`${Y}x1`, `${Z}x2`].sort().join();
  ok(await until(async () => (await bag(p)) === full && !(await p.evaluate(() => localStorage.getItem("club-guest")))), `${size}: the cart, with what the team added during signup, is now the member's`);
  ok(await until(async () => { const m = JSON.parse(await member("scott")); return m.length === 2 && m.some((l) => l.id === Y) && m.some((l) => l.id === Z && l.qty === 2); }), `${size}: and it's saved to their account`);
  await t.getByRole("button", { name: `Remove ${name(Y)}` }).click();
  ok(await until(async () => (await bag(p)) === `${Z}x2`), `${size}: the team can still edit it after they've joined`);

  await fetch(`${A}/cart?member=scott`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: [] }) });
  await soon(Promise.all([p.context().close(), t.context().close(), other.p.context().close()]));
}
await soon(b.close());
process.exit();
