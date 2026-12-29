// The opener's words, the sign-in menu, the cart's bin and Subscribe & Save in the cart, by hand and by Val.
//   SITE=http://localhost:3203 AGENT=http://127.0.0.1:8203 node scripts/test-demo-copy.mjs [screenshot folder]
import { chromium } from "playwright";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE, A = process.env.AGENT, OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const b = await chromium.launch({ channel: "chrome" });
const line = (o) => JSON.stringify(o) + "\n";
const sizes = { small: [360, 740], phone: [390, 844], tablet: [768, 1024], laptop: [1024, 768], desktop: [1280, 800], computer: [1440, 1000] };
for (const [size, [width, height]] of Object.entries(sizes)) {
  const ctx = await b.newContext({ viewport: { width, height } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  await p.goto(`${U}/?nogate`); await p.waitForTimeout(1500);
  const sun = p.locator("[data-sun-grown]");
  const fit = await sun.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(), box = e.closest("a").getBoundingClientRect(); return { lines: r.getClientRects().length, inside: t.left >= box.left && t.right <= Math.min(box.right, innerWidth), next: e.closest("a").querySelector(".nav-link").getBoundingClientRect().left, right: t.right, bottom: t.bottom, top: e.closest("a").querySelector(".nav-link").getBoundingClientRect().top }; });
  ok((await sun.innerText()) === "Sun Grown in Snowflake, Arizona" && fit.lines === 1 && fit.inside && (fit.right <= fit.next || fit.bottom <= fit.top + 2), `${size}: "Sun Grown in Snowflake, Arizona" is on one line, clear of the link`);
  const name = p.getByText("Copperstate Farms", { exact: true });
  ok(Number(await name.evaluate((e) => getComputedStyle(e).fontWeight)) >= 700, `${size}: Copperstate Farms is bold`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${size}: nothing runs off the side`);
  if (OUT) await p.screenshot({ path: `${OUT}/opener-${size}.png` });
  if (["phone", "computer"].includes(size)) {
    await p.locator("#account-button").click();
    await p.getByText("Sign In or Create Account").waitFor();
    if (OUT) await p.screenshot({ path: `${OUT}/signin-menu-${size}.png` });
    await p.getByRole("link", { name: "Create Account", exact: true }).click(); await p.waitForURL(/\/join/);
    ok(true, `${size}: Create Account in the menu goes straight to joining`);
  }
  await ctx.close();
}
for (const size of ["phone", "computer"]) {
  const who = await customer(A, { first: "Dana" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...who.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 1 }] }) });
  const ctx = await b.newContext({ viewport: { width: sizes[size][0], height: sizes[size][1] } }); await signInAs(ctx, U, who);
  const p = await ctx.newPage(); p.setDefaultTimeout(15000);
  await p.route("**/api/val", (r) => r.fulfill({ contentType: "application/x-ndjson", body: line({ t: "turn" }) + line({ t: "subscribe", weeks: 2 }) + line({ t: "text", d: "Done." }) + line({ t: "done", messages: [] }) }));
  await p.goto(`${U}/shop?nogate`); await p.locator("#cart-button:visible", { hasText: "(1)" }).or(p.locator('#cart-button:visible[aria-label*="1 items"]')).first().waitFor();
  const d = p.getByRole("dialog", { name: "Cart" });
  const openCart = async () => { await p.locator("#cart-button:visible").click(); await d.waitFor(); await p.waitForTimeout(400); };
  await openCart();
  const box = d.locator("[data-cart-subscribe]");
  const text = await d.innerText();
  ok(/Member Discount/.test(text) && /Box Discount/.test(text) && !/Member prices|Box discount/.test(text), `${size}: Member Discount and Box Discount in the cart`);
  ok((await d.locator(".lucide-trash-2, .lucide-trash2").count()) === 1 && (await d.locator("li .lucide-x").count()) === 0, `${size}: a bin, not an X, removes an item`);
  ok(/save \$1\.05 today/.test(await box.innerText()) && (await box.getAttribute("data-cart-subscribe")) === "off", `${size}: the cart offers Subscribe & Save and says what it saves`);
  if (OUT) await p.screenshot({ path: `${OUT}/cart-off-${size}.png` });
  await box.getByRole("switch").check({ force: true });
  await d.locator("[data-subscribe-line]").waitFor();
  ok(/\$19\.95/.test(await d.locator("[data-review-order]").innerText()) && /Subtotal\s*\$19\.95/.test(await d.innerText()), `${size}: on, the cart's price is $19.95`);
  if (OUT) await p.screenshot({ path: `${OUT}/cart-on-${size}.png` });
  await d.locator("[data-review-order]").click(); await p.waitForURL(/checkout/);
  const sw = p.locator("[data-subscribe-save]").getByRole("switch");
  await sw.waitFor({ state: "attached" });
  ok(await sw.isChecked() && /Subscribe & Save \(5% off\)/.test(await p.locator("[data-totals]").innerText()), `${size}: checkout has the same choice`);
  await sw.uncheck({ force: true });
  await p.goto(`${U}/shop?nogate`);
  // Val switches it on
  await p.getByRole("button", { name: /Ask Val/ }).first().click();
  const input = p.locator("textarea:visible, input[placeholder]:visible").last();
  await input.fill("Yes, every two weeks"); await input.press("Enter");
  await p.getByText("Subscribe & Save on · every 2 weeks · 5% off").first().waitFor();
  if (OUT) await p.screenshot({ path: `${OUT}/val-subscribe-${size}.png` });
  await p.keyboard.press("Escape"); await p.waitForTimeout(500);
  await openCart();
  ok((await box.getAttribute("data-cart-subscribe")) === "2" && (await box.getByLabel("Delivery frequency").inputValue()) === "2", `${size}: Val can switch it on, and the cart shows every 2 weeks`);
  await d.getByRole("button", { name: /^Remove Pink/ }).click();
  await d.getByText("Your cart is empty").waitFor();
  ok(true, `${size}: the bin removes it`);
  await ctx.close();
}
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit();
