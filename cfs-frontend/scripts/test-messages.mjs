// Messages between the driver and the member, in a real browser on a phone and a computer. Needs the same
// dry-run backend and site as test-delivery.mjs:  node scripts/test-messages.mjs [screenshot folder]
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { driver } from "./driver-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3150", A = process.env.AGENT ?? "http://127.0.0.1:8150", OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
let team = {};
const call = async (path, method = "GET", body, as) => (await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...team, ...as?.headers }, body: body && JSON.stringify(body) })).json();
if (!(await call("/sms/status")).dry_run) { console.log("This backend can send real texts."); process.exit(1); }
team = await adminHeader(A);
if ((await call("/admin/overview")).shared !== false) { console.log("This backend is live."); process.exit(1); }
const item = (await call("/data")).catalog.find((p) => p.in_stock).id;
const b = await chromium.launch({ channel: "chrome" });

const run = async (size, viewport, name) => {
  const courier = await driver(A, team, { name });
  const who = await customer(A, { first: "Dana" });
  const o = await call("/orders", "POST", { slot: "7:00–8:00 PM", address_label: "Home", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", lines: [{ id: item, qty: 1 }], promo: "PILOT" }, who);
  const texts = async () => (await call("/sms/status")).outbox.filter((m) => m.to === `+1${who.phone}` && /your Val driver for order/.test(m.text));
  const path = `/driver/${courier.id}/orders/${o.id}`;
  const ctx = await b.newContext({ viewport });
  await signInAs(ctx, U, who);
  const p = await ctx.newPage();
  const sockets = [], polls = [];
  p.on("websocket", (w) => w.url().includes("/api/live/") && sockets.push(w));
  p.on("request", (r) => r.method() === "GET" && r.url().includes("/messages") && polls.push(r.url()));
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => ok(false, `${size}: page error: ${e.message}`));
  const sees = (l) => l.waitFor().then(() => true, () => false);
  const say = (m, t) => ok(m, `${size}: ${t}`);
  await p.goto(`${U}/orders/${o.id}?nogate`);
  await p.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor({ timeout: 45000 });
  say(!(await p.getByText(/^Message /).count()), "no chat before there's a driver");
  await call(path, "POST", { action: "accept" }, courier);
  const first = (await call(`/orders/${o.id}`)).driver.name.split(" ")[0];
  await p.getByRole("button", { name: `Message ${first}` }).click();
  await p.getByLabel(`Message ${first}`).fill("Gate code is 4412");
  await p.getByRole("button", { name: "Send", exact: true }).click();
  say(await sees(p.getByText("Gate code is 4412")), "the member's message shows");
  const mine = (await call(`/driver/${courier.id}/board`, "GET", undefined, courier)).active.find((x) => x.id === o.id);
  say(mine.unread === 1 && mine.last_message === "Gate code is 4412", "the driver's app is told");
  const began = Date.now();
  await call(`${path}/messages`, "POST", { text: "Thanks, 5 minutes away." }, courier);
  const came = await sees(p.getByText("Thanks, 5 minutes away.")), took = Date.now() - began;
  say(came && took < 1500, `the driver's answer appears at once (${took} ms, sending included)`);
  say(sockets.length > 0 && polls.length === 0, `over a WebSocket, without asking again and again (${sockets.length} connection, ${polls.length} requests)`);
  say((await texts()).length === 0, "nothing is texted while the member is looking");
  await p.waitForTimeout(500);
  say(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits the screen");
  if (OUT) await p.screenshot({ path: `${OUT}/chat-${size}.png`, fullPage: true });
  await p.goto("about:blank");
  await p.waitForTimeout(1500);
  await call(`${path}/messages`, "POST", { text: "I'm outside." }, courier);
  const t = (await texts()).at(-1)?.text ?? "";
  say(/I'm outside\./.test(t) && t.includes(`/orders/${o.id}?k=`) && t.includes("#messages"), `texted once they've left: ${t.replace(/k=[^#]+/, "k=…")}`);
  const phone = await (await b.newContext({ viewport })).newPage(); // the texted link, not signed in
  let joined = 0; // its first connection fails: it has to connect again by itself
  await phone.routeWebSocket(/\/api\/live\//, (w) => (joined++ ? w.connectToServer() : w.close({ code: 1011 })));
  await phone.goto(`${U}/orders/${o.id}?nogate&${t.match(/k=[^#]+/)?.[0]}#messages`);
  await phone.getByText("I'm outside.").waitFor({ timeout: 15000 });
  await phone.waitForTimeout(600);
  say(await phone.getByLabel(`Message ${first}`).evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + 20, r.y + r.height / 2)); }), "the texted link opens on the chat, with the reply box in reach");
  if (OUT) await phone.screenshot({ path: `${OUT}/chat-link-${size}.png` });
  for (let i = 0; i < 40 && joined < 2; i++) await phone.waitForTimeout(100);
  await phone.waitForTimeout(500);
  const again = Date.now();
  await call(`${path}/messages`, "POST", { text: "By the blue door." }, courier);
  say(await sees(phone.getByText("By the blue door.")) && Date.now() - again < 1500, `connects again after a dropped connection (${joined} connections)`);
  for (const action of ["at_store", "picked_up", "arrived"]) await call(path, "POST", { action }, courier);
  await call(path, "POST", { action: "delivered", id_check: { valid_id: true, name_match: true, age_21: true, dob: "1990-01-01" } }, courier);
  say(await sees(phone.getByText("messages are closed")) && !(await phone.getByRole("button", { name: "Send", exact: true }).count()), "closed once it's delivered, and still readable");
};
await Promise.all([run("phone", { width: 390, height: 844 }, "Marco Alvarez"), run("computer", { width: 1280, height: 900 }, "Alicia Brennan")]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
