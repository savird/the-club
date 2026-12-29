// A customer from start to finish, in a real browser: a guest joins at checkout, orders, sees the order in their
// account and reorders it, signs out and back in on a phone, and only they can open the order. Then the team
// checks out a cart for them. Same throwaway setup as test-bag-remove.mjs.
import { chromium } from "playwright";
import { signIn as teamSignIn } from "./admin-sign-in.mjs";
import { customer, lastCode, newPhone } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3203", A = process.env.AGENT ?? "http://127.0.0.1:8203", SHOTS = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json());
if (!sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const shot = (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/customer-${n}.png`, fullPage: true });
const PHONE = { width: 390, height: 844 }, COMPUTER = { width: 1440, height: 1000 };
const b = await chromium.launch({ channel: "chrome" });
const page = async (viewport) => {
  const p = await (await b.newContext({ viewport })).newPage();
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  // no real address lookups
  await p.route("**/api/address?*", (r) => r.fulfill({ json: { results: [{ label: "77 Test Street", line: "77 Test Street, Phoenix, AZ 85004" }] } }));
  return p;
};
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function whole() {
  const p = await page(COMPUTER), mobile = newPhone();
  await p.goto(`${U}/shop/edb-003?nogate`, { waitUntil: "load" });
  await until(async () => { await p.getByRole("button", { name: "Add to cart" }).first().click().catch(() => {}); return p.getByRole("link", { name: "Proceed to checkout" }).isVisible(); });
  await p.getByRole("link", { name: "Proceed to checkout" }).click();
  await p.locator("#name").waitFor();
  ok((await p.inputValue("#name")) === "" && (await p.inputValue("#email")) === "", "join: nothing is filled in for them");
  await p.fill("#name", "Dana Tester"); await p.fill("#email", "dana@example.com"); await p.fill("#mobile", mobile);
  const next = () => p.getByRole("button", { name: "Continue", exact: true }).click();
  await next();
  await p.locator("#code").waitFor();
  await p.fill("#code", "000000"); await p.getByRole("button", { name: "Confirm" }).click();
  ok(await p.locator("#code-error").waitFor().then(() => true, () => false), "join: a wrong code is refused");
  await p.fill("#code", await lastCode(A, mobile)); await p.getByRole("button", { name: "Confirm" }).click();
  await p.getByLabel("Date of birth", { exact: true }).fill("01/01/2012");
  ok(await p.getByRole("button", { name: /sample ID/ }).isDisabled(), "join: under 21 can't go on");
  await p.getByLabel("Date of birth", { exact: true }).fill("01/01/1990");
  await p.getByRole("button", { name: /sample ID/ }).click();
  await p.getByText("ID verified").waitFor();
  await shot(p, "id"); await next();
  await p.getByRole("button", { name: /Start membership/ }).waitFor();
  ok(/nothing is charged/i.test(await p.locator("main").innerText()), "join: says nothing is charged today");
  await shot(p, "plan");
  await p.getByRole("button", { name: /Start membership/ }).click();
  await p.getByRole("button", { name: "Continue to delivery" }).click();
  await p.getByLabel("Promo code").fill("PILOT"); await p.getByRole("button", { name: "Apply" }).click();
  await p.getByText("This order is free").waitFor();
  const place = p.locator('[data-val="place-order"]');
  ok(await place.isDisabled(), "checkout: needs an address first");
  await shot(p, "no-address");
  const field = p.getByRole("combobox").first();
  await field.fill("77 Test Street");
  await p.getByRole("option").first().click();
  ok(await until(async () => !(await place.isDisabled())), "checkout: a new address is saved and picked");
  // the answer to the first try is lost on the way back: asking again must not order twice
  let lost = false;
  await p.route("**/api/orders", async (r) => { if (lost) return r.continue(); lost = true; await r.fetch(); await r.fulfill({ status: 502, body: "{}" }); });
  await place.click();
  await p.waitForURL("**/orders/**");
  ok(lost, "checkout: a lost answer is asked for again, without another click");
  await p.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor();
  const url = p.url(), id = new URL(url).pathname.split("/").pop();
  await shot(p, "order");
  await p.goto(`${U}/account`, { waitUntil: "load" });
  ok(await until(async () => (await p.locator("main").innerText()).includes(id)), "account: the order is in their history");
  ok((await p.locator("main").innerText()).split(id).length === 2, "account: once, though it was sent twice");
  await shot(p, "account");
  await p.goto(`${U}/`, { waitUntil: "load" });
  await p.locator("[data-reorder]").click();
  ok(await until(async () => (await p.locator("#cart-button").getAttribute("aria-label")).includes("1 item")), "first page: their usual is their real last order, and reorders");
  await shot(p, "shop");

  // on their phone: not signed in, then in
  const q = await page(PHONE);
  await q.goto(url, { waitUntil: "load" });
  await q.getByRole("dialog").getByRole("button", { name: "Yes" }).click(); // a new phone is asked their age first
  await q.getByRole("heading", { name: /can.t show this order/ }).waitFor();
  ok(true, "someone not signed in can't open the order");
  await q.locator('a[href^="/signin?next=%2Forders"]').click();
  await q.locator("#phone").waitFor(); await shot(q, "signin");
  // codes to one number are 30 seconds apart from one place; this phone is another place
  await q.context().setExtraHTTPHeaders({ "x-forwarded-for": `10.9.0.${Math.floor(Math.random() * 250)}` });
  await q.fill("#phone", mobile);
  const before = await lastCode(A, mobile);
  await q.getByRole("button", { name: "Text me a code" }).click();
  await q.locator("#code").waitFor();
  await until(async () => (await lastCode(A, mobile)) !== before, 3000);
  await q.fill("#code", await lastCode(A, mobile)); await q.getByRole("button", { name: "Confirm" }).click();
  ok(await q.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor().then(() => true, () => false), "signed in with a code, they see it");
  ok(await fits(q), "the order fits a phone"); await shot(q, "order-phone");
  for (const path of ["/account", "/checkout", "/shop"]) { await q.goto(U + path, { waitUntil: "load" }); await q.waitForTimeout(1000); ok(await fits(q), `${path} fits a phone`); await shot(q, `phone${path.replace("/", "-")}`); }
}

async function stranger() {
  const p = await page(PHONE), mobile = newPhone();
  await p.goto(`${U}/signin?nogate`, { waitUntil: "load" });
  await p.fill("#phone", mobile); await p.getByRole("button", { name: "Text me a code" }).click();
  await p.locator("#code").waitFor();
  await p.fill("#code", await lastCode(A, mobile)); await p.getByRole("button", { name: "Confirm" }).click();
  await p.getByRole("link", { name: "Join Val" }).click();
  await p.locator("#name").waitFor();
  ok((await p.inputValue("#mobile")).replace(/\D/g, "") === mobile, "a number with no account goes on to join, already confirmed");
  await p.fill("#name", "Eli Tester"); await p.fill("#email", "eli@example.com");
  await p.getByRole("button", { name: "Continue", exact: true }).click();
  ok(await p.getByLabel("Date of birth", { exact: true }).waitFor().then(() => true, () => false), "and isn't texted a second code");
}

async function team() {
  const c = await customer(A, { first: "Fern" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...c.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 1 }] }) });
  const t = await page(COMPUTER);
  await t.goto(`${U}/admin/clients?nogate`, { waitUntil: "load" });
  await teamSignIn(t, A, "6025550106");
  await t.getByRole("button", { name: /Fern Tester/ }).first().click();
  const say = []; t.on("dialog", (d) => { say.push(d.message()); void d.accept(); });
  await t.getByRole("button", { name: /Check out for/ }).first().click().catch(() => {});
  const place = t.getByRole("button", { name: "Place order" });
  await place.waitFor(); await shot(t, "team-checkout");
  await place.click();
  ok(await until(async () => /promo code/i.test(await t.locator("main").innerText()) && (await t.locator("main p[role=status]").innerText().catch(() => "")).includes("promo code")), "team: no order without the promo code");
  await t.getByLabel("Promo code").fill("PILOT"); await place.click();
  const mine = () => fetch(`${A}/account/orders`, { headers: c.headers }).then((r) => r.json());
  ok(await until(async () => (await mine()).orders.length === 1), "team: the order is placed for the customer");
  ok((await mine()).orders[0]?.total === 0, "team: and it's free with the code");
}
const run = (f) => f().catch((e) => ok(false, `${f.name}: ${e.message.split("\n").slice(0, 14).join(" ").slice(0, 1500)}`));
await Promise.all([run(whole), run(stranger), run(team)]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
