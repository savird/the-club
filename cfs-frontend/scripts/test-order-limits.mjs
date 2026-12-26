// The owner's order limits, seen from checkout: a refused order says why and keeps the bag, and the same
// page can place it once ordering is open again. Same throwaway setup as test-bag-remove.mjs.
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3203";
const A = process.env.AGENT ?? "http://127.0.0.1:8203";
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const admin = await adminHeader(A);
const me = await customer(A);
const put = (path, body) => fetch(A + path, { method: "PUT", headers: { "Content-Type": "application/json", ...admin, ...me.headers }, body: JSON.stringify(body) });
const orders = async () => (await fetch(`${A}/admin/overview`, { headers: admin }).then((r) => r.json())).orders.length;
const cart = async () => (await fetch(`${A}/cart`, { headers: me.headers }).then((r) => r.json())).lines.length;

await put("/cart", { lines: [{ id: "edb-003", qty: 1 }] });
const today = (new Date(Date.now() - 7 * 3600e3).getUTCDay() + 6) % 7; // Phoenix; 0 is Monday
await put("/admin/pilot", { days: [(today + 2) % 7] }); // closed today
const before = await orders();

const b = await chromium.launch({ channel: "chrome" });
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
p.setDefaultTimeout(20_000);
await signInAs(p.context(), U, me);
await p.goto(`${U}/checkout?nogate`, { waitUntil: "load" });
await p.getByLabel(/promo code/i).first().fill("PILOT");
await p.getByRole("button", { name: "Apply" }).click();
await p.getByText("$0.00").first().waitFor();
const place = p.getByRole("button", { name: /place order/i }).first();
await place.click();
ok(await p.getByText(/Val takes orders on .*Your order wasn.t placed/).first().waitFor().then(() => true, () => false), "the page says why, and that nothing was placed");
ok(p.url().includes("/checkout"), "it stays on checkout");
ok((await orders()) === before && (await cart()) === 1, "no order is saved and the bag is kept");
if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/refused.png` });
await put("/admin/pilot", {});
await place.click();
await p.waitForURL(/\/orders\//).catch(() => {});
ok(p.url().includes("/orders/") && (await orders()) === before + 1, "once ordering is open, trying again places it");

// $50 of products an order: the page says so before they try, and the server refuses it anyway
await put("/cart", { lines: [{ id: "flw-001", qty: 2 }] });
await p.goto(`${U}/checkout?nogate`, { waitUntil: "load" });
await p.getByLabel(/promo code/i).first().fill("PILOT");
await p.getByRole("button", { name: "Apply" }).click();
await p.getByText("This order is free").waitFor();
ok(/\$50/.test(await p.locator("[data-limit]").innerText()) && (await place.isDisabled()), "over $50 of products: checkout says so and can't be placed");
const over = await fetch(`${A}/orders`, { method: "POST", headers: { "Content-Type": "application/json", ...me.headers }, body: JSON.stringify({ lines: [{ id: "flw-001", qty: 2 }], slot: "7:00–8:00 PM", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", promo: "PILOT" }) });
ok(over.status === 409 && /\$50/.test((await over.json()).message), "over $50 of products: the server refuses it");
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
