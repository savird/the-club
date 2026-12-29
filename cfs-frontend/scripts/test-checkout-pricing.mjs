// Checkout: the lines add up, no bank is implied, orders need a promo code, and PILOT makes one free.
// Same throwaway setup as test-bag-remove.mjs.
import { chromium } from "playwright";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3203";
const A = process.env.AGENT ?? "http://127.0.0.1:8203";
const SHOTS = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const post = async (path, body, method = "POST", who) => { const r = await fetch(`${A}${path}`, { method, headers: { "Content-Type": "application/json", ...who?.headers }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const CART = [{ id: "edb-003", qty: 1 }, { id: "flw-001", qty: 2 }]; // $57.75 of products: priced, but over the $50 limit
const SMALL = [{ id: "edb-003", qty: 1 }, { id: "flw-001", qty: 1 }];
const bankWords = /\bchase\b|ezepay|western alliance|••••|routing number|linked bank|pay by bank|\bACH\b/i;
const b = await chromium.launch({ channel: "chrome" });

async function server() {
  const me = await customer(A), as = (body) => post("/orders", { lines: SMALL, slot: "11am - 1pm", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", ...body }, "POST", me);
  const saved = async () => (await fetch(`${A}/account/orders`, { headers: me.headers }).then((r) => r.json())).orders.length;
  const no = await as({});
  ok(no.status === 409 && /promo code/.test(no.message), "server: no order without a code");
  ok((await as({ promo: "FREE" })).status === 409, "server: a made-up code is refused");
  ok((await post("/orders", { lines: SMALL, slot: "11am - 1pm", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", promo: "PILOT", member: me.id })).status === 401, "server: PILOT needs a signed-in member, not a name");
  ok((await as({ promo: "PILOT", lines: [{ id: "flw-001", qty: 50 }] })).status === 409, "server: the state purchase limit still applies");
  ok((await as({ promo: "PILOT", lines: CART })).status === 409, "server: over $50 of products is refused");
  ok((await saved()) === 0, "server: refused orders aren't saved");
  const yes = await as({ promo: " pilot ", total: 999, tip: 50, key: "same-checkout" });
  ok(yes.status === 200 && yes.total === 0 && yes.amounts.tip === 0, "server: PILOT is $0, whatever total and tip the page sends");
  ok((await as({ promo: "PILOT", key: "same-checkout" })).id === yes.id && (await saved()) === 1, "server: the same checkout sent twice is one order");
  ok((await as({ promo: "PILOT" })).total === 0 && (await saved()) === 2, "server: the same member can use the code again");
  const all = await fetch(`${A}/data`).then((r) => r.text());
  ok(!/pilot/i.test(all), "server: the code isn't in the data sent to browsers");
}

async function checkout(name, m, viewport) {
  const who = await customer(A, { first: m });
  await post("/cart", { lines: CART }, "PUT", who);
  const ctx = await b.newContext({ viewport });
  await signInAs(ctx, U, who);
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}/checkout?nogate`, { waitUntil: "domcontentloaded" });
  await p.getByRole("heading", { name: "Items (3)" }).waitFor();
  const amount = async (k) => Number((await p.locator(`[data-line="${k}"] dd`).innerText()).replace(/[^\d.]/g, ""));
  const lines = async () => Object.fromEntries(await Promise.all(["items", "fee", "tip", "tax", "total"].map(async (k) => [k, await amount(k)])));
  const adds = (l, off = 0) => Math.round((l.items - off + l.fee + l.tip + l.tax) * 100) === Math.round(l.total * 100);
  // every item at retail, less each discount, comes to the items' price
  const breakdown = async () => (await p.locator("[data-breakdown]").evaluateAll((els) => els.map((e) => [e.dataset.breakdown, e.querySelector("dt").innerText, Number(e.querySelector("dd").innerText.replace(/[^\d.]/g, ""))])));
  const arrives = (rows, items) => Math.round(rows.reduce((n, [kind, , v]) => n + (kind === "item" ? v : -v), 0) * 100) === Math.round(items * 100);
  let l = await lines();
  let rows = await breakdown();
  ok(rows.filter(([k]) => k === "item").length === CART.length && rows.some(([, t]) => /^Member prices/.test(t)) && rows.some(([, t]) => /^Box discount/.test(t)) && arrives(rows, l.items), `${name}: the items and discounts shown add up to the items' price (${rows.map(([, t, v]) => `${t} ${v}`).join("; ")})`);
  ok(l.items === 57.75 && l.fee === 2.89 && l.tip === 10.4 && l.tax === 14.5 && l.total === 85.54, `${name}: shows the approved amounts`);
  ok((await p.getByRole("tablist", { name: "Delivery day" }).getByRole("tab").allInnerTexts()).join() === "Today" && (await p.locator('[data-val^="slot-"]').allInnerTexts()).join() === "11am - 1pm" && (await p.locator('input[name="slot"]').isChecked()), `${name}: the only delivery window is Today, 11am - 1pm, already picked`);
  const text = await p.locator("main").innerText();
  ok(!/estimated tax/i.test(text) && /\bTax\b/.test(text), `${name}: the label is "Tax"`);
  ok(!bankWords.test(text), `${name}: nothing looks like a bank connection`);
  await p.getByRole("switch").check({ force: true });
  l = await lines();
  ok(l.items === 54.86 && l.total === 81.24 && adds(l), `${name}: Subscribe & Save takes 5% off after the box`);
  rows = await breakdown();
  ok(rows.some(([, t]) => /^Subscribe & Save/.test(t)) && arrives(rows, l.items), `${name}: so do they with Subscribe & Save`);
  await p.getByText("Custom", { exact: true }).click();
  await p.getByLabel("Custom tip in dollars").fill("7.25");
  l = await lines();
  ok(l.tip === 7.25 && adds(l), `${name}: a custom tip adds up`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/pricing-${name}.png`, fullPage: true });
  const place = p.locator('[data-val="place-order"]');
  ok(await place.isDisabled(), `${name}: can't be placed without a code`);
  ok(await place.evaluate((el) => !el.nextElementSibling), `${name}: Place order comes last`);
  await p.getByLabel("Promo code").fill("nope");
  await p.getByRole("button", { name: "Apply" }).click();
  ok(await until(() => p.getByText("That code isn't valid.").isVisible()), `${name}: a wrong code says so`);
  await p.getByLabel("Promo code").fill("pilot");
  await p.getByRole("button", { name: "Apply" }).click();
  await p.getByText("This order is free").waitFor();
  l = await lines();
  ok(l.total === 0 && l.fee === 0 && l.tip === 0 && l.tax === 0, `${name}: PILOT makes it $0`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/pilot-${name}.png`, fullPage: true });
  ok(/\$50/.test(await p.locator("[data-limit]").innerText()) && (await place.isDisabled()), `${name}: over $50 of products can't be placed`);
  await post("/cart", { lines: SMALL }, "PUT", who);
  await until(async () => !(await place.isDisabled()));
  ok((await p.locator("[data-limit]").count()) === 0, `${name}: under $50 it can`);
  await place.click();
  await p.waitForURL("**/orders/**", { timeout: 45000 });
  const o = await fetch(`${A}/orders/${new URL(p.url()).pathname.split("/").pop()}`, { headers: who.headers }).then((r) => r.json());
  ok(o.total === 0 && o.promo === "PILOT" && !o.payment && o.status === "confirmed", `${name}: the free order is placed, with no payment pending`);
  ok(await until(async () => (await fetch(`${A}/cart`, { headers: who.headers }).then((r) => r.json())).lines.length === 0), `${name}: the bag empties`);
  await p.waitForTimeout(1500);
  ok(!bankWords.test(await p.locator("body").innerText()), `${name}: tracking doesn't mention a bank`);
}

async function elsewhere() {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  await signInAs(ctx, U, await customer(A));
  const p = await ctx.newPage();
  p.setDefaultTimeout(30000);
  for (const path of ["/account", "/account/subscriptions", "/shop/edb-003", "/pay/ezepay/cs_x"]) {
    await p.goto(`${U}${path}?nogate`, { waitUntil: "load" });
    await p.waitForTimeout(1200);
    const t = await p.locator("body").innerText();
    ok(!bankWords.test(t) && !/10% off|estimated tax/i.test(t), `${path}: no fake bank or old rates`);
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/page${path.replaceAll("/", "-")}.png` });
  }
  await p.goto(`${U}/shop?nogate`, { waitUntil: "load" });
  const card = p.locator("[data-card-price]").first();
  await card.waitFor();
  ok((await card.locator(".line-through").count()) === 1 && /save 30%/.test(await card.innerText()), "shop cards: retail struck through, member price, saving");
  if (SHOTS) { await card.scrollIntoViewIfNeeded(); await p.waitForTimeout(800); await p.screenshot({ path: `${SHOTS}/page-shop.png` }); }
}
const run = (f) => f.catch((e) => ok(false, e.message.split("\n")[0]));
await run(server());
await Promise.all([run(checkout("desktop", "scott", { width: 1440, height: 1000 })), run(checkout("phone", "idris", { width: 390, height: 844 })), run(elsewhere())]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
