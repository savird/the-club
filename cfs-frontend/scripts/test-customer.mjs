// A customer from start to finish, in a real browser: a guest joins at checkout, orders, sees the order in their
// account and reorders it, signs out and back in on a phone, and only they can open the order. Then the team
// checks out a cart for them. Same throwaway setup as test-bag-remove.mjs.
import { chromium } from "playwright";
import { signIn as teamSignIn } from "./admin-sign-in.mjs";
import { customer, newPhone, newUsername, PASSWORD } from "./customer-sign-in.mjs";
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
  // the test backend has no number to text
  await p.route("**/api/val/sms/info", (r) => r.fulfill({ json: { texting: true, nora_number: "+18085550100" } }));
  return p;
};
/** What a camera reads from a code, from a picture of the screen. */
const scan = async (p, l) => p.evaluate(async (png) => {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  return (await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(img))[0]?.rawValue ?? "nothing read";
}, (await l.screenshot()).toString("base64"));
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function whole() {
  const p = await page(COMPUTER), mobile = newPhone(), username = newUsername();
  await p.goto(`${U}/shop/edb-003?nogate`, { waitUntil: "load" });
  await until(async () => { await p.getByRole("button", { name: "Add to cart" }).first().click().catch(() => {}); return p.getByRole("link", { name: "Proceed to checkout" }).isVisible(); });
  await p.getByRole("link", { name: "Proceed to checkout" }).click();
  await p.locator("#name").waitFor();
  ok((await p.inputValue("#name")) === "" && (await p.inputValue("#email")) === "", "join: nothing is filled in for them");
  await p.fill("#name", "Dana Tester"); await p.fill("#email", "dana@example.com"); await p.fill("#mobile", mobile);
  const next = () => p.getByRole("button", { name: "Continue", exact: true }).click();
  await p.fill("#username", username); await p.fill("#password", PASSWORD); await p.fill("#confirm", `${PASSWORD}x`);
  await next();
  ok(await p.locator("#confirm-error").waitFor().then(() => true, () => false), "join: passwords that don't match are refused");
  await p.fill("#confirm", PASSWORD); await next();
  await p.getByLabel("Date of birth", { exact: true }).fill("01/01/2012");
  ok(await p.getByRole("button", { name: /sample ID/ }).isDisabled(), "join: under 21 can't go on");
  await p.getByLabel("Date of birth", { exact: true }).fill("01/01/1990");
  await p.getByRole("button", { name: /sample ID/ }).click();
  await p.getByText("ID verified").waitFor();
  await shot(p, "id"); await next();
  await p.getByRole("button", { name: /Start membership/ }).waitFor();
  const plans = await p.getByRole("radiogroup", { name: "Plan" }).innerText();
  ok((plans.match(/\$0(?![.\d])/g) ?? []).length === 2 && !/billed/i.test(plans), "join: both plans are $0 during the pilot");
  const code = p.getByRole("link", { name: /^Text Val: opens Messages/ });
  await code.locator("svg").first().scrollIntoViewIfNeeded();
  ok((await scan(p, code.locator("> svg"))) === "SMSTO:+18085550100:Hi Val", "join: the code on the page scans, to Val's number with Hi Val typed in");
  ok((await code.getAttribute("href")) === "sms:+18085550100?&body=Hi%20Val", "join: tapping it does the same");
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
  await q.locator("#username").waitFor(); await shot(q, "signin");
  await q.fill("#username", username.toUpperCase()); await q.fill("#password", PASSWORD);
  await q.getByRole("button", { name: "Sign in", exact: true }).click();
  ok(await q.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor().then(() => true, () => false), "signed in with their password, they see it");
  ok(await fits(q), "the order fits a phone"); await shot(q, "order-phone");
  for (const path of ["/account", "/checkout", "/shop"]) { await q.goto(U + path, { waitUntil: "load" }); await q.waitForTimeout(1000); ok(await fits(q), `${path} fits a phone`); await shot(q, `phone${path.replace("/", "-")}`); }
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
await Promise.all([run(whole), run(team)]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
