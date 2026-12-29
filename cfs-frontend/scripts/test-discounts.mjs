// The Discounts page: an owner changes the percentages and codes, and the shop and checkout use them.
// Against a throwaway backend (see test-bag-remove.mjs), and a site on it:
//   SITE=http://localhost:3203 AGENT=http://127.0.0.1:8203 node scripts/test-discounts.mjs [screenshot folder]
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE, A = process.env.AGENT, OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const team = await adminHeader(A);
const BEFORE = { member: 30, box: 10, subscribe: 5, codes: [{ code: "PILOT", pct: 100, active: true }] };
const put = (d) => fetch(`${A}/admin/discounts`, { method: "PUT", headers: { "Content-Type": "application/json", ...team }, body: JSON.stringify(d) });
const b = await chromium.launch({ channel: "chrome" });
try {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.addCookies([{ name: "val_admin", value: team["x-admin-session"], url: U }]);
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}/admin/discounts`);
  await p.getByLabel("Box Discount").waitFor();
  ok((await p.getByLabel("Member Discount").inputValue()) === "30" && (await p.getByLabel("Box Discount").inputValue()) === "10" && (await p.getByLabel("Subscribe & Save").inputValue()) === "5", "the page starts at 30, 10 and 5");
  ok((await p.getByLabel("Code", { exact: true }).inputValue()) === "PILOT", "and lists PILOT");
  await p.getByLabel("Box Discount").fill("20");
  await p.getByRole("button", { name: "Add a code" }).click();
  await p.getByLabel("Code", { exact: true }).last().fill("friends");
  await p.getByRole("button", { name: "Add a code" }).click();
  await p.getByLabel("Code", { exact: true }).last().fill("TEN");
  await p.getByLabel("Percent off").last().fill("10");
  if (OUT) await p.screenshot({ path: `${OUT}/discounts-computer.png`, fullPage: true });
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await p.getByText("Saved. The website shows it within a minute.").waitFor();
  await p.reload(); await p.getByLabel("Box Discount").waitFor();
  ok((await p.getByLabel("Box Discount").inputValue()) === "20" && (await p.locator("[data-code-row]").count()) === 3, "saved: still there after a reload");
  await p.getByLabel("Box Discount").fill("95"); await p.getByRole("button", { name: "Save", exact: true }).click(); await p.waitForTimeout(500);
  ok((await fetch(`${A}/data`).then((r) => r.json())).settings.box.pct === 20, "95% isn't taken");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.reload(); await p.getByLabel("Box Discount").waitFor();
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone");
  if (OUT) await p.screenshot({ path: `${OUT}/discounts-phone.png`, fullPage: true });

  // a customer, once the site has the new numbers
  const who = await customer(A, { first: "Dana" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...who.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 3 }] }) });
  const mine = await b.newContext({ viewport: { width: 1440, height: 1000 } }); await signInAs(mine, U, who);
  const c = await mine.newPage(); c.setDefaultTimeout(15000);
  const box = () => c.locator('[data-breakdown="discount"]', { hasText: "Box Discount" }).innerText().catch(() => "");
  let line = "";
  for (let i = 0; i < 9 && !/20%/.test(line); i++) { if (i) await c.waitForTimeout(8000); await c.goto(`${U}/checkout?nogate`); await c.locator('[data-breakdown="discount"]').first().waitFor(); line = await box(); }
  ok(/20% off/.test(line), `checkout uses the new box discount (${line.replace(/\s+/g, " ")})`);
  const place = c.locator('[data-val="place-order"]');
  const enter = async (code) => { await c.getByLabel("Promo code").fill(code); await c.getByRole("button", { name: "Apply" }).click(); };
  await enter("TEN");
  await c.getByText("10% off. Bank payment isn’t available yet").waitFor();
  ok(/TEN \(10% off\)/.test(await c.locator('[data-line="promo"]').innerText()) && await place.isDisabled(), "a 10% code comes off, and can't place an order without a bank");
  if (OUT) await c.screenshot({ path: `${OUT}/discounts-checkout.png`, fullPage: true });
  await c.getByRole("button", { name: "Remove code" }).click();
  await enter("friends");
  await c.getByText("This order is free").waitFor();
  if (await c.locator("[data-limit]").count()) await c.getByRole("button", { name: "Decrease quantity" }).first().click();
  ok(await until(() => place.isEnabled()), "a new 100% code can place one");
  await place.click(); await c.waitForURL(/\/orders\/VL-/);
  ok(true, "and it's placed");
  await put({ ...BEFORE, codes: [] });
  await p.reload(); await p.locator("[data-nobody]").waitFor();
  ok(true, "with no 100% code on, the page warns that nobody can order");
} finally { await put(BEFORE); await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); }
process.exit();
