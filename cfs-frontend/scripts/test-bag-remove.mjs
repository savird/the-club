// Removing items from the bag, in the drawer and at checkout: the item goes, the totals follow, it
// stays gone (reload, a second tab, a slow connection), and the order still goes through.
// Run against a throwaway backend with no .env.local (carts in memory, no texting, no store system):
//   cd cfs-backend && VAL_OWNER_PHONES=+16025550105 NORA_SMS_DRY_RUN=1 .venv/bin/uvicorn main:app --port 8203
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8203 npx next dev -p 3203
//   SITE=http://localhost:3203 AGENT=http://127.0.0.1:8203 node scripts/test-bag-remove.mjs
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3203";
const A = process.env.AGENT ?? "http://127.0.0.1:8203";
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; };

// Never against a backend that can text people.
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }

const data = await fetch(`${A}/data`).then((r) => r.json());
const price = (id) => data.catalog.find((p) => p.id === id);
const [X, Y, Z] = ["edb-003", "flw-001", "vap-003"];
const [W, V] = ["edb-004", "top-002"]; // small enough to order together under the $50 limit
const usd = (n) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
/** Items total for a cart under the box size with no brand bundle. */
const memberTotal = (...ids) => usd(ids.reduce((s, id) => s + price(id).member_price, 0));

// one made-up customer for each case, so they can run side by side
const who = Object.fromEntries(await Promise.all(["nova", "idris", "simit", "scott"].map(async (m) => [m, await customer(A, { first: m })])));
const serverCart = (m) => fetch(`${A}/cart`, { headers: who[m].headers }).then((r) => r.json()).then((d) => d.lines.map((l) => l.id).sort().join());
const setCart = (m, ids) => fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...who[m].headers }, body: JSON.stringify({ lines: ids.map((id) => ({ id, qty: 1 })) }) });

const b = await chromium.launch({ channel: "chrome" });
const open = async (m, path, viewport = { width: 1440, height: 1000 }) => {
  const ctx = await b.newContext({ viewport });
  if (who[m]) await signInAs(ctx, U, who[m]);
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}${path}?nogate`, { waitUntil: "domcontentloaded" });
  return { ctx, p };
};
const removeBtn = (p, id) => p.getByRole("button", { name: `Remove ${price(id).name}` });
const summary = (p) => p.getByRole("complementary", { name: "Order summary" });

const cases = {
  async drawer() {
    await setCart("nova", [X, Y]);
    const { ctx, p } = await open("nova", "/shop");
    ok(await until(async () => (await p.locator("#cart-button").getAttribute("aria-label")).includes("2 items")), "drawer: starts with 2 items");
    await p.locator("#cart-button").click();
    await removeBtn(p, X).click();
    ok(await until(async () => (await removeBtn(p, X).count()) === 0), "drawer: the item is removed");
    ok(await p.locator("[data-review-order]").getByText(memberTotal(Y)).isVisible(), "drawer: total updates");
    ok(await until(async () => (await serverCart("nova")) === Y), "drawer: Val's copy of the bag updates");
    await p.reload();
    await sleep(2500);
    ok((await p.locator("#cart-button").getAttribute("aria-label")).includes("1 item"), "drawer: still gone after a reload");
    await ctx.close();
  },
  async checkout() {
    await setCart("idris", [X, W, V]);
    const { ctx, p } = await open("idris", "/checkout");
    await p.getByRole("heading", { name: "Items (3)" }).waitFor();
    const before = await summary(p).innerText();
    ok(await until(async () => (await removeBtn(p, X).count()) === 1, 5000), "checkout: each item has a remove button");
    await removeBtn(p, X).click();
    ok(await until(() => p.getByRole("heading", { name: "Items (2)" }).isVisible()), "checkout: the item is removed");
    ok((await summary(p).innerText()) !== before, "checkout: summary updates");
    ok(await until(async () => (await serverCart("idris")) === [W, V].sort().join()), "checkout: Val's copy updates");
    await p.getByLabel("Promo code").fill("pilot");
    await p.getByRole("button", { name: "Apply" }).click();
    await p.getByText("This order is free").waitFor();
    await p.route("**/api/orders", (q) => q.fulfill({ status: 502, body: "{}" }));
    await p.locator('[data-val="place-order"]').click();
    ok(await until(() => p.getByText("We couldn’t confirm that your order went through").isVisible()), "checkout: an order that couldn't be saved says so");
    ok(p.url().includes("/checkout") && (await removeBtn(p, W).count()) === 1, "checkout: and the bag is kept");
    await p.unroute("**/api/orders");
    await p.route("**/api/orders", (q) => q.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "We're closed until 9 AM.", closed: true }) }));
    await p.locator('[data-val="place-order"]').click();
    ok(await until(() => p.getByText("We're closed until 9 AM. Your order wasn’t placed").isVisible()), "checkout: a refused order shows why");
    ok(p.url().includes("/checkout") && (await removeBtn(p, W).count()) === 1 , "checkout: the bag is kept and no order is recorded");
    await p.unroute("**/api/orders");
    await p.locator('[data-val="place-order"]').click(); // try again
    await p.waitForURL("**/orders/**", { timeout: 45000 });
    const id = new URL(p.url()).pathname.split("/").pop();
    const o = await fetch(`${A}/orders/${id}`, { headers: who.idris.headers }).then((r) => r.json());
    ok(o.lines.map((l) => l.id).sort().join() === [W, V].sort().join(), "checkout: the order holds only what was left");
    ok(await until(async () => (await serverCart("idris")) === "") && await until(async () => (await p.evaluate(() => sessionStorage.getItem("club-cart"))) === "[]"), "checkout: paid items leave the bag");
    await ctx.close();
  },
  async empty() {
    await setCart("simit", [Y]);
    const { ctx, p } = await open("simit", "/checkout", { width: 390, height: 844 });
    await removeBtn(p, Y).click();
    ok(await until(() => p.getByText("Your cart is empty").isVisible()), "phone: removing the last item shows an empty bag");
    ok(await p.locator('[data-val="place-order"]').isDisabled(), "phone: an empty bag can't be ordered");
    // leave at once: the change must not be lost with the page
    await p.reload();
    await sleep(2500);
    ok((await serverCart("simit")) === "" && (await removeBtn(p, Y).count()) === 0, "phone: the last item stays gone after an instant reload");
    await ctx.close();
  },
  async twoTabs() {
    await setCart("scott", [X, Y]);
    const one = await open("scott", "/shop");
    const two = await open("scott", "/shop");
    const label = (p) => p.locator("#cart-button:visible").getAttribute("aria-label");
    await until(async () => (await label(one.p)).includes("2 items") && (await label(two.p)).includes("2 items"));
    await one.p.locator("#cart-button").click();
    await removeBtn(one.p, X).click();
    await until(async () => (await serverCart("scott")) === Y);
    ok(await until(async () => (await label(two.p)).includes("1 item")), "two devices: the other one drops the item too");
    await two.p.reload();
    await sleep(2500);
    ok((await serverCart("scott")) === Y, "two devices: the other one doesn't bring the item back");
    // a text or the team changes the bag while a removal is still being sent
    await one.p.route("**/api/val/cart?member=*", async (r) => { await sleep(1800); await r.continue(); });
    await setCart("scott", [X, Y]);
    await until(async () => (await label(one.p)).includes("2 items"));
    await removeBtn(one.p, X).click();
    await fetch(`${A}/admin/cart`, { method: "POST", headers: { "Content-Type": "application/json", ...(await adminHeader(A)) }, body: JSON.stringify({ member: who.scott.id, op: "add", id: Z, qty: 1 }) });
    // several slow round trips: refused, fetched, combined, sent again
    await until(async () => (await serverCart("scott")) === [Y, Z].sort().join(), 25000);
    await sleep(2500); // and it stays that way
    ok(!(await serverCart("scott")).includes(X) && (await removeBtn(one.p, X).count()) === 0, "slow connection: a change by the team doesn't bring a removed item back");
    ok((await serverCart("scott")).includes(Z), "slow connection: the team's change is kept");
    await one.ctx.close(); await two.ctx.close();
  },
  async guest() {
    const { ctx, p } = await open("guest", `/shop/${X}`);
    const addBtn = p.getByRole("button", { name: "Add to cart" }).first();
    await until(() => addBtn.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))); // page is interactive
    await addBtn.click();
    await p.getByRole("link", { name: "Proceed to checkout" }).click();
    await p.waitForURL("**/checkout");
    ok(await until(async () => (await removeBtn(p, X).count()) === 1, 4000), "guest: items can be removed before joining");
    if (await removeBtn(p, X).count()) {
      await removeBtn(p, X).click();
      ok(await until(() => p.getByText("Your cart is empty").isVisible()), "guest: the bag is empty after removing");
    }
    await ctx.close();
  },
};
const only = process.argv.slice(2);
const queue = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
const worker = async () => { for (let c; (c = queue.shift()); ) await c[1]().catch((e) => ok(false, `${c[0]}: ${e.message.split("\n")[0]}`)); };
await Promise.all([worker(), worker()]); // two at a time: a dev server slows down with more
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
