// A product page says how many are left when it's ten or fewer, and nobody can take more than there are: product page,
// drawer, shop card and checkout. Needs tests/browser_server.py, and a site just started on it:
//   SITE=http://localhost:3232 AGENT=http://127.0.0.1:8232 node scripts/test-stock-left.mjs [screenshot folder]
import { chromium } from "playwright";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE, A = process.env.AGENT, OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const [FEW, MANY, NONE] = ["edb-003", "flw-001", "vap-003"]; // 3 left, 12 left, no count
await fetch(`${A}/test/left/${FEW}/3`, { method: "POST" });
await fetch(`${A}/test/left/${MANY}/12`, { method: "POST" });
const b = await chromium.launch({ channel: "chrome" });
const bag = (p, id) => p.evaluate((i) => JSON.parse(sessionStorage.getItem("club-cart") ?? "[]").find((l) => l.id === i)?.qty ?? 0, id);
const open = async (ctx, path) => { const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => ok(false, `page error: ${e.message}`)); await p.goto(U + path, { waitUntil: "domcontentloaded" }); return p; };
for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, computer: { width: 1440, height: 1000 } })) {
  const ctx = await b.newContext({ viewport });
  let p = await open(ctx, `/shop/${FEW}?nogate`);
  const buy = () => p.getByRole("complementary", { name: "Buy" });
  const choices = () => buy().locator("#qty option").allInnerTexts();
  const drawer = () => p.getByRole("dialog", { name: "Cart" });
  const close = () => until(async () => { if (!(await drawer().isVisible())) return true; await p.keyboard.press("Escape"); await p.waitForTimeout(300); return false; });
  await buy().getByText("In stock · 3 left").waitFor();
  ok((await choices()).join() === "1,2,3", `${size}: the page says 3 left, and offers up to 3 (${await choices()})`);
  if (OUT) await p.screenshot({ path: `${OUT}/left-${size}.png` });
  await buy().locator("#qty").selectOption("2");
  await buy().getByRole("button", { name: "Add to cart" }).click();
  await until(async () => (await bag(p, FEW)) === 2); await close();
  ok(await until(async () => (await choices()).join() === "1"), `${size}: with 2 in the cart, 1 more is offered`);
  await buy().getByRole("button", { name: "Add to cart" }).click();
  await until(async () => (await bag(p, FEW)) === 3);
  await drawer().waitFor();
  const step = drawer().getByRole("group", { name: /Quantity for Pink/ });
  ok(await step.getByRole("button", { name: "Increase quantity" }).isDisabled(), `${size}: the cart's + stops at 3`);
  await close();
  ok(await buy().getByRole("button", { name: "Add to cart" }).isDisabled() && await buy().getByText("3 already in your cart, and that’s all there is").isVisible(), `${size}: nothing more can be added, and the page says why`);
  await buy().getByRole("button", { name: "Buy now" }).click();
  await p.waitForURL(/checkout/);
  ok((await bag(p, FEW)) === 3, `${size}: Buy now adds no more either`);
  await p.close();
  p = await open(ctx, `/shop/${MANY}?nogate`);
  await buy().locator("#qty").waitFor();
  ok(!(await buy().innerText()).match(/\d+ left/) && (await choices()).length === 10, `${size}: 12 left isn't shown`);
  await buy().locator("#qty").selectOption("10"); await buy().getByRole("button", { name: "Add to cart" }).click();
  await until(async () => (await bag(p, MANY)) === 10); await close();
  ok(await until(async () => (await choices()).join() === "1,2"), `${size}: but 12 is still the most`);
  await p.close();
  p = await open(ctx, `/shop/${NONE}?nogate`);
  await buy().locator("#qty").waitFor();
  ok(!(await buy().innerText()).match(/\d+ left/), `${size}: no count, nothing said`);
  await ctx.close();
  // a cart from before the store sold some
  const who = await customer(A, { first: "Dana" }), call = (path, method, body) => fetch(A + path, { method, headers: { "Content-Type": "application/json", ...who.headers }, body: JSON.stringify(body) });
  await call("/cart", "PUT", { lines: [{ id: FEW, qty: 4 }] });
  const mine = await b.newContext({ viewport });
  await signInAs(mine, U, who);
  p = await open(mine, "/checkout?nogate");
  await p.getByLabel("Promo code").fill("PILOT"); await p.getByRole("button", { name: "Apply" }).click(); await p.getByText("This order is free").waitFor();
  const place = p.locator('[data-val="place-order"]');
  ok(/^Only 3 of Pink Lemonade.* left\. Lower the quantity to order\.$/.test(await p.locator("[data-short]").innerText()) && await place.isDisabled(), `${size}: 4 in the cart can't be ordered, and checkout says why`);
  if (OUT) await p.screenshot({ path: `${OUT}/short-${size}.png`, fullPage: true });
  const r = await call("/orders", "POST", { slot: "11am - 1pm", day: "Today", address_label: "Home", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", lines: [{ id: FEW, qty: 4 }], promo: "PILOT" });
  ok(r.status >= 400 && /Only 3 of/.test(await r.text()), `${size}: the server refuses it too (${r.status})`);
  await p.getByRole("button", { name: "Decrease quantity" }).first().click();
  ok(await until(async () => !(await p.locator("[data-short]").count()) && await place.isEnabled()), `${size}: 3 can be ordered`);
  await mine.close();
}
await b.close();
