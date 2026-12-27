// The rating popup, in a real browser, on a computer and a phone. Needs the same dry-run backend and site as
// test-delivery.mjs:  SITE=http://localhost:3150 AGENT=http://127.0.0.1:8150 node scripts/test-rating-popup.mjs [screenshot folder]
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3150", A = process.env.AGENT ?? "http://127.0.0.1:8150", OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
let admin = {};
const call = async (path, method = "GET", body, as) => (await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...admin, ...as?.headers }, body: body && JSON.stringify(body) })).json();
if (!(await call("/sms/status")).dry_run) { console.log("This backend can send real texts."); process.exit(1); }
admin = await adminHeader(A);
if ((await call("/admin/overview")).shared !== false) { console.log("This backend is live."); process.exit(1); }
const item = process.env.ITEM ?? "edb-003";
const b = await chromium.launch({ channel: "chrome" });

const run = async (size, viewport) => {
  const who = await customer(A, { first: "Dana" });
  const o = await call("/orders", "POST", { slot: "7:00–8:00 PM", address_label: "Home", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", lines: [{ id: item, qty: 1 }], promo: "PILOT" }, who);
  if (!o.id) return ok(false, `${size}: no order: ${JSON.stringify(o)}`);
  const ctx = await b.newContext({ viewport });
  await signInAs(ctx, U, who);
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => ok(false, `${size}: page error: ${e.message}`));
  const url = `${U}/orders/${o.id}?nogate`;
  await p.goto(url);
  const popup = p.getByRole("dialog", { name: /How was your delivery/ }), thanks = p.getByRole("heading", { name: /Thanks for rating/ });
  const shows = (l) => l.waitFor().then(() => true, () => false);
  await p.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor();
  const driver = (await call("/admin/overview")).drivers[0].id;
  await call(`/admin/orders/${o.id}`, "PATCH", { driver, status: "out" });
  await p.getByRole("heading", { level: 1, name: "Out for delivery" }).waitFor();
  ok(!(await popup.count()), `${size}: no popup before it's delivered`);
  await call(`/admin/orders/${o.id}`, "PATCH", { status: "delivered" });
  ok(await shows(popup), `${size}: the popup opens by itself once it's delivered`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${size}: fits the screen`);
  if (OUT) { await p.waitForTimeout(500); await p.screenshot({ path: `${OUT}/rating-${size}.png` }); }
  let inside = true;
  for (let i = 0; i < 12; i++) { await p.keyboard.press("Tab"); inside &&= await p.evaluate(() => !!document.activeElement?.closest("[role=dialog]")); }
  ok(inside, `${size}: Tab stays in the popup`);
  await p.keyboard.press("Escape");
  const again = p.getByRole("button", { name: "Rate your delivery" });
  ok(await shows(again) && !(await popup.count()), `${size}: Escape closes it and leaves a button`);
  await p.reload();
  await again.waitFor();
  await p.waitForTimeout(2500);
  ok(!(await popup.count()), `${size}: it doesn't open by itself again after a reload`);
  await again.click();
  ok(await shows(popup), `${size}: the button opens it`);
  ok(await popup.getByRole("button", { name: "Send rating" }).isDisabled(), `${size}: needs a star first`);
  await p.getByLabel("4 of 5, Very good").check({ force: true });
  await p.getByLabel("Comment (optional)").fill("Right on time");
  await popup.getByRole("button", { name: "Send rating" }).click();
  ok(await shows(thanks), `${size}: thanks them`);
  if (OUT) await p.screenshot({ path: `${OUT}/rating-${size}-thanks.png` });
  await p.getByRole("button", { name: "Done" }).click();
  const r = (await call(`/orders/${o.id}`)).rating;
  ok(r?.stars === 4 && r.comment === "Right on time", `${size}: saved on the order`);
  await p.reload();
  ok(await shows(thanks) && !(await p.getByRole("dialog").count()), `${size}: rated already, so it doesn't ask again`);
  const { outbox } = await call("/sms/status");
  const asked = outbox.filter((m) => m.to === `+1${who.phone}` && /1 to 5 stars/.test(m.text));
  ok(asked.length === 1, `${size}: one text asks for the rating: "${asked[0]?.text}"`);
};
await Promise.all([run("computer", { width: 1280, height: 900 }), run("phone", { width: 390, height: 664 })]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
