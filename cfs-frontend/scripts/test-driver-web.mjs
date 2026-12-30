// The web driver page (/driver) from sign-in to sign-out, in a real browser the size of a phone. Needs a dry-run
// backend and the site (see test-delivery.mjs):  SITE=... AGENT=... node scripts/test-driver-web.mjs [screenshot folder]
// Orders and people are made up; the map's roads are stood in for, so nothing is asked of the public router.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { chromium } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { driver } from "./driver-sign-in.mjs";
import { customer } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3150", A = process.env.AGENT ?? "http://127.0.0.1:8150", OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
let team = {};
const call = async (path, method = "GET", body, as) => (await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...team, ...as?.headers }, body: body && JSON.stringify(body) })).json();
if (!(await call("/sms/status")).dry_run) { console.log("This backend can send real texts."); process.exit(1); }
team = await adminHeader(A);
if ((await call("/admin/overview")).shared !== false) { console.log("This backend is live."); process.exit(1); }
/** Orders left by an earlier run or part. */
const clear = async () => { for (const o of (await call("/admin/overview")).orders) if (["confirmed", "packed", "out"].includes(o.status)) await call(`/admin/orders/${o.id}`, "PATCH", { status: "canceled", notify: false }); };
await clear();
const item = (await call("/data")).catalog.find((p) => p.in_stock).id;
const b = await chromium.launch({ channel: "chrome" });
const [longitude, latitude] = (await call("/admin/pilot/rules")).settings.pickup.location;
const VAL = { latitude, longitude }; // where drivers pick up now

async function open(name, { theme = "light", permissions = ["geolocation"], height = 780, unasked = false } = {}) {
  const who = await driver(A, team, { name });
  const ctx = await b.newContext({ viewport: { width: 402, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions, geolocation: { latitude: latitude + 0.01, longitude: longitude - 0.006, accuracy: 10 }, colorScheme: theme, serviceWorkers: "block" });
  // a phone whose browser hasn't asked about the location yet: the test browser only knows yes and no
  if (unasked) await ctx.addInitScript(() => (navigator.permissions.query = async () => ({ state: "prompt", addEventListener() {} })));
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => ok(false, `${name}: page error: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && !/401|Failed to load resource|ERR_/.test(m.text()) && ok(false, `${name}: console: ${m.text()}`));
  await ctx.route("**/api/driver/road?*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    if (q.get("find")) return r.fulfill({ json: { at: [33.458, -112.09] } });
    const [a, z] = [q.get("from"), q.get("to")].map((s) => s.split(",").map(Number));
    return r.fulfill({ json: { road: { path: [a, [a[0], z[1]], z], seconds: 540, miles: 5.1 } } });
  });
  const t = {
    who, ctx, p,
    say: (c, m) => ok(c, `${name.split(" ")[0]}: ${m}`),
    sees: (text) => p.getByText(text).first().waitFor().then(() => true, () => false),
    tap: (n, exact = true) => p.getByRole("button", { name: n, exact }).click(),
    shot: async (f) => OUT && (await p.waitForTimeout(700), await p.screenshot({ path: `${OUT}/${f}.png` })),
    async slide(title) {
      const track = p.getByRole("button", { name: title });
      await p.waitForTimeout(600); // the step has slid in
      await track.scrollIntoViewIfNeeded();
      const at = await track.boundingBox(), y = at.y + at.height / 2;
      await p.mouse.move(at.x + 28, y);
      await p.mouse.down();
      await p.mouse.move(at.x + at.width * 0.5, y, { steps: 4 });
      await p.mouse.move(at.x + at.width - 10, y, { steps: 4 });
      await p.mouse.up();
    },
    async signIn() {
      await p.goto(`${U}/driver`);
      await p.getByLabel("Username").fill(who.username);
      await p.getByLabel("Password", { exact: true }).fill(who.password);
      await t.tap("Sign in");
      await p.getByRole("button", { name: /Go online|Try again/ }).waitFor();
    },
    async online() {
      await t.tap("Go online");
      if (await p.getByRole("button", { name: "Continue" }).isVisible()) await t.tap("Continue");
      await p.locator("[data-status]", { hasText: "Online" }).waitFor();
    },
  };
  return t;
}
const order = async () => {
  const who = await customer(A, { first: "Dana" });
  return { ...(await call("/orders", "POST", { slot: "11am - 1pm", address_label: "Home", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", lines: [{ id: item, qty: 2 }], promo: "PILOT" }, who)), who };
};
const state = async (oid) => (await call("/admin/overview")).orders.find((o) => o.id === oid);

/** Sign in, take an order all the way, then return a second one. */
async function whole() {
  const t = await open("Marco Alvarez", { unasked: true }), { p, who, say, sees, tap } = t;
  await p.goto(`${U}/driver`);
  say(await sees("Ready to drive?"), "opens on the sign-in, with no age question or shop around it");
  say((await p.getByRole("dialog").count()) === 0 && (await p.getByText("Ask Val").count()) === 0, "none of the shop is on the page");
  await t.shot("signin");
  await p.getByLabel("Username").fill(who.username);
  await p.getByLabel("Password", { exact: true }).fill("not-the-password-1");
  await tap("Sign in");
  say(await sees("don't match"), "a wrong password is refused");
  await p.getByLabel("Password", { exact: true }).fill(who.password);
  await tap("Sign in");
  say(await sees("Hi Marco."), "signs in with the username and password from the team");
  const o = await order();
  say(await sees("1 order is waiting now"), "offline: says an order is waiting");
  await t.shot("offline");
  await tap("Go online");
  say(await sees("Your location, while you drive"), "explains the location before the browser asks");
  await t.shot("intro");
  await tap("Continue");
  const offer = p.getByRole("dialog", { name: "New order" });
  await offer.waitFor();
  const said = await offer.innerText();
  say(/Guaranteed/.test(said) && /Phoenix/.test(said) && !/Ocotillo/.test(said), "the offer shows the pay and the area, not the street");
  await p.waitForTimeout(2200);
  say(Number(await offer.getByRole("timer").innerText()) < 45, "the 45 seconds count down");
  await t.shot("offer");
  await tap("Accept");
  say(await sees("Head to Val"), "accepted: head to Val");
  say((await state(o.id)).driver?.id === who.id, "the team's board shows who has it");
  await p.waitForTimeout(1200);
  say(/Heading to Val · 9 min · 5.1 mi/.test(await p.locator("[data-map-label]").innerText()), "the map says how far");
  await t.shot("to_store");

  // messages
  await call(`/orders/${o.id}/messages`, "POST", { text: "Gate code is 4412" }, o.who);
  await p.getByRole("button", { name: "Message Dana, 1 new" }).click();
  say(await p.getByRole("log").getByText("Gate code is 4412").waitFor().then(() => true, () => false), "the member's message opens");
  await p.getByRole("button", { name: "I’m on my way." }).click();
  say(await p.getByRole("log").getByText("I’m on my way.").waitFor().then(() => true, () => false), "a quick reply is sent");
  await p.waitForTimeout(300);
  await call(`/orders/${o.id}/messages`, "POST", { text: "Thank you!" }, o.who);
  say(await p.getByRole("log").getByText("Thank you!").waitFor({ timeout: 2000 }).then(() => true, () => false), "their answer appears at once");
  await t.shot("chat");
  await p.goBack();
  await p.getByRole("log").waitFor({ state: "detached" });
  say(/\/driver$/.test(p.url()) && (await sees("Head to Val")), "the phone's Back closes the messages, not the page");

  // the steps
  await tap("Arrived at Val");
  say(await sees("Not there yet?"), "asks first when the driver is somewhere else");
  await t.shot("not_there");
  await tap("Not yet");
  await t.ctx.setGeolocation({ ...VAL, accuracy: 10 });
  say(await sees("You’re at Val. Tap Arrived."), "notices when they get there");
  await tap("Arrived at Val");
  await p.getByRole("heading", { name: /^Pick up for/ }).waitFor();
  const slide = p.getByRole("button", { name: "Slide to confirm pickup" });
  say((await slide.getAttribute("aria-disabled")) === "true", "pickup is locked until everything is checked");
  await t.shot("at_store");
  for (const c of await p.getByRole("checkbox").all()) await c.click();
  await slide.click();
  await p.waitForTimeout(500);
  say((await state(o.id)).status === "confirmed", "a tap on the slider does nothing");
  await t.slide("Slide to confirm pickup");
  say(await p.getByRole("heading", { name: /^Deliver to/ }).waitFor().then(() => true, () => false), "sliding it does");
  say((await state(o.id)).status === "out", "the order is on its way");
  say(/google\.com\/maps\/dir/.test(await p.getByRole("link", { name: "Directions" }).getAttribute("href")), "Directions opens a maps app");
  await p.waitForTimeout(1200);
  await t.shot("to_customer");
  await tap("Arrived at Home");
  if (await p.getByText("Not there yet?").isVisible().catch(() => false)) await tap("I’m here");
  await p.getByRole("heading", { name: "Check ID" }).waitFor();
  await t.shot("at_door");
  for (const c of await p.getByRole("checkbox").all()) await c.click();
  const done = p.getByRole("button", { name: "Slide to complete delivery" });
  const year = new Date().getFullYear();
  const born = async (y) => {
    await p.getByRole("button", { name: /Enter date of birth|, \d{4}$/ }).click();
    const wheel = p.getByRole("spinbutton", { name: "Year" });
    await p.waitForTimeout(450);
    await wheel.evaluate((e, i) => e.scrollTo({ top: i * 36 }), 120 - (year - y));
    await p.waitForFunction((v) => document.querySelector('[aria-label="Year"]')?.getAttribute("aria-valuetext") === v, String(y));
    if (y < 2000) await t.shot("dob");
    await tap("Done");
  };
  await born(year - 20);
  say((await sees("under 21. Don’t hand it over.")) && (await done.getAttribute("aria-disabled")) === "true", "someone under 21 can't be handed the order");
  await born(year - 34);
  say((await sees("years old: OK")) && (await done.getAttribute("aria-disabled")) === "false", "21 or older, valid and the name matches: it can");
  await t.slide("Slide to complete delivery");
  say(await sees("Delivery complete"), "delivered");
  await p.waitForTimeout(900);
  await t.shot("finished");
  say((await state(o.id)).status === "delivered", "the team's board says delivered");
  await tap("Back to dashing");
  say(await sees("Looking for orders"), "back to looking for orders");
}

/** An order that can't be handed over, then earnings, settings, going offline and signing out. */
async function returned() {
  const t = await open("Marco Alvarez"), { p, say, sees, tap } = t;
  const offer = p.getByRole("dialog", { name: "New order" });
  await t.ctx.setGeolocation({ ...VAL, accuracy: 10 });
  await t.signIn();
  await t.online();
  const o2 = await order();
  await offer.waitFor();
  await tap("Accept");
  await tap("Arrived at Val");
  await p.getByRole("heading", { name: /^Pick up for/ }).waitFor();
  for (const c of await p.getByRole("checkbox").all()) await c.click();
  await t.slide("Slide to confirm pickup");
  await tap("Arrived at Home");
  if (await p.getByText("Not there yet?").isVisible().catch(() => false)) await tap("I’m here");
  await tap("Problem with this delivery");
  await p.getByRole("radio", { name: "No valid ID" }).click();
  await t.shot("problem");
  await t.slide("Slide to return to Val");
  say((await sees("Order returned")) && (await state(o2.id)).status === "canceled", "no valid ID: it goes back to Val, and the board says so");
  await tap("Back to dashing");

  await tap("Earnings");
  say((await sees("0 deliveries · 1 not delivered")) && (await sees("Last 7 days")), "earnings leave it out");
  await t.shot("earnings");
  await tap("Account");
  await p.getByLabel("Directions open in").selectOption("Waze");
  await t.shot("account");
  await p.getByRole("radio", { name: "Dark" }).last().click();
  say((await p.evaluate(() => document.documentElement.dataset.theme)) === "dark", "dark mode");
  await t.shot("account_dark");
  await tap("Dash");
  await t.shot("looking_dark");
  await tap("Go offline");
  say(await sees("Shift ended"), "the shift's total shows when they go offline");
  await t.shot("shift");
  await tap("Done");
  await p.reload();
  say((await sees("Hi Marco.")) && (await p.evaluate(() => document.documentElement.dataset.theme)) === "dark", "still signed in, and dark, after a reload");
  await tap("Account");
  await tap("Sign out");
  say(await sees("Ready to drive?"), "signs out");
  const r = await t.ctx.request.get(`${U}/api/driver/roster`);
  say(r.status() === 401, "and the old sign-in no longer works");
}

/** What the team does while a driver has an order, a lost signal, and location turned off. */
async function changes() {
  const t = await open("Alicia Brennan", { theme: "dark" }), { p, who, say, sees } = t;
  await t.signIn();
  await t.online();
  const o = await order();
  const mine = () => call(`/admin/orders/${o.id}`, "PATCH", { driver: who.id });
  await mine();
  say(await sees(`The team gave you order ${o.id}.`), "told when the team gives them an order");
  await call(`/admin/orders/${o.id}`, "PATCH", { driver: null });
  say(await sees("was taken off you by the team"), "and when it's taken back");
  await t.tap("OK");
  await p.getByRole("dialog", { name: "New order" }).waitFor();
  await t.shot("offer_dark");
  await t.tap("Decline");
  await p.waitForTimeout(3000);
  say((await p.getByRole("dialog", { name: "New order" }).getByText(o.id).count()) === 0, "a declined order isn't offered again");
  await p.reload();
  say(await p.locator("[data-status]", { hasText: "Online" }).waitFor().then(() => true, () => false), "still online after a reload");
  await mine();
  await sees("Head to Val");
  await t.ctx.setOffline(true);
  say(await p.getByText("No connection.").first().waitFor({ timeout: 12000 }).then(() => true, () => false), "says so when the signal is lost");
  await t.ctx.setOffline(false);
  await p.getByText("No connection.").first().waitFor({ state: "detached", timeout: 12000 });
  say(await sees("Head to Val"), "and carries on when it's back");
  await call(`/admin/orders/${o.id}`, "PATCH", { status: "canceled" });
  say(await sees("was canceled"), "told when it's canceled");
  await t.tap("OK");
  await call(`/admin/drivers/${who.id}/active`, "POST", { active: false });
  say(await sees("You were signed out."), "a disabled driver is signed out");
}

async function noLocation() {
  const t = await open("Nico Farrow", { permissions: [], height: 600 }), { say, sees, tap, p } = t;
  await t.signIn();
  await tap(/Go online|Try again/);
  if (await p.getByRole("button", { name: "Continue" }).isVisible()) await tap("Continue");
  say(await sees("Going online needs your location."), "without the location they can't go online, and it says how to allow it");
  await t.shot("denied");
  say(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a small screen");
}

/** A route of five: one pickup, then the stops one by one. The team's side is stood in for, so the board can be set by hand. */
async function route() {
  const t = await open("Rosa Delgado"), { p, who, say, sees, tap } = t;
  const PICKUP = { name: "Sol Flower", address: "100 E Test St, Tempe, AZ 85281", location: [VAL.longitude, VAL.latitude] };
  const names = ["Dana T.", "Priya S.", "Owen K.", "Marisol V.", "Theo B."];
  const make = (n, over = {}) => ({ id: `VL-9000${n}`, status: "confirmed", steps: { accepted: 1 }, customer: names[n - 1], customer_full: `${names[n - 1]} Tester`, address_label: "Home", address_line: `${n}18 Ocotillo Lane, Phoenix, AZ 85018`,
    location: [-112.09, 33.458], pickup: PICKUP, slot: "11am - 1pm", units: 3, miles: 4.2, minutes: 17, pay: { base: 5.5, distance: 2.73, tip: 0, total: 8.23 }, unread: 0, last_message: null,
    items: [{ id: `a${n}`, qty: 1, name: "LA Baker Limited Harvest Flower", brand: "Copperstate Farms", category: "Flower" }, { id: `b${n}`, qty: 2, name: "Pink Lemonade Live Rosin Gummies", brand: "Copperstate Farms", category: "Edibles" }], route: { id: "rt-1", n, of: 5 }, ...over });
  let active = [], done = [], sent = [], refuse = "", polls = 0;
  await t.ctx.route(`**/api/driver/${who.id}/board`, (r) => (polls++, r.fulfill({ json: { at: Date.now() / 1000, driver: { id: who.id, name: who.name ?? "Rosa Delgado" }, offers: [], active, done } })));
  await t.ctx.route(`**/api/driver/${who.id}/route`, async (r) => {
    const { action, orders } = r.request().postDataJSON();
    sent.push(`${action} ${orders.map((o) => o.slice(-1)).join("")}`);
    if (refuse) return r.fulfill({ status: 409, json: { message: refuse } });
    if (action === "picked_up" && active.some((o) => orders.includes(o.id) && !o.steps.at_store)) return r.fulfill({ status: 409, json: { message: "Not at the pickup." } });
    active = active.map((o) => (orders.includes(o.id) ? { ...o, status: action === "picked_up" ? "out" : o.status, steps: { ...o.steps, [action]: Date.now() / 1000 } } : o));
    await r.fulfill({ json: { ok: true } });
  });
  await t.ctx.route(`**/api/driver/${who.id}/orders/*`, async (r) => {
    const { action } = r.request().postDataJSON(), id = r.request().url().split("/").pop(), o = active.find((x) => x.id === id);
    if (action === "arrived") o.steps = { ...o.steps, arrived: 1 };
    if (action === "delivered") {
      active = active.filter((x) => x !== o);
      done.push(Object.assign(o, { status: "delivered", finished_at: Date.now() / 1000 }));
    }
    await r.fulfill({ json: { order: o } });
  });
  const refreshed = async () => { const n = polls; while (polls < n + 2) await p.waitForTimeout(100); await p.waitForTimeout(200); };
  const boxes = p.getByRole("checkbox"), bag = (n) => p.getByRole("region", { name: `Bag ${n} of` }), slide = p.getByRole("button", { name: "Slide to confirm pickup" });
  const locked = async () => (await slide.getAttribute("aria-disabled")) === "true";
  const ticks = () => p.getByRole("checkbox", { checked: true }).count();

  await t.signIn();
  await t.online();
  await p.evaluate(() => {
    window.toasts = [];
    const e = document.querySelector("[data-toast]");
    new MutationObserver(() => e.textContent && window.toasts.at(-1) !== e.textContent && window.toasts.push(e.textContent)).observe(e, { childList: true, characterData: true, subtree: true });
  });
  active = [3, 1, 5, 2, 4].map((n) => make(n)); // in no order: the screen sorts the bags
  say(await sees("Your route is ready: 5 stops."), "a new route: told how many stops");
  await refreshed();
  await refreshed();
  say((await p.evaluate(() => window.toasts.join("|"))) === "Your route is ready: 5 stops.", "and told once, not five times");
  say((await sees("Head to Sol Flower")) && (await sees(PICKUP.address)) && (await p.getByRole("link", { name: "Directions" }).getAttribute("href")).includes(encodeURIComponent(`${VAL.latitude},${VAL.longitude}`)), "where to go, with Directions there");
  await t.shot("route_to_store");
  await tap("Arrived at Sol Flower");
  say((await sees("Not there yet?")) && sent.length === 0, "asks first when the driver is somewhere else");
  await tap("Not yet");
  await t.ctx.setGeolocation({ ...VAL, accuracy: 10 });
  say(await sees("You’re at Sol Flower. Tap Arrived."), "notices when they get there");
  await tap("Arrived at Sol Flower");
  await p.getByRole("heading", { name: "Pick up 5 bags" }).waitFor();
  active.sort((x, y) => x.route.n - y.route.n);
  say(sent.join() === "at_store 12345", "one Arrived for all five");
  const heads = await p.getByRole("heading", { level: 3 }).allInnerTexts();
  say(heads.join() === names.join() && (await boxes.count()) === 15, "every bag is there, in stop order, with its items and its seal");
  await t.shot("route_at_store");
  for (const n of [1, 2]) for (const c of await bag(n).getByRole("checkbox").all()) await c.click();
  await bag(3).getByRole("checkbox").first().click();
  await refreshed();
  say((await ticks()) === 7, "the ticks stay through the refreshes");
  await p.reload();
  await p.getByRole("heading", { name: "Pick up 5 bags" }).waitFor();
  say((await ticks()) === 7 && (await sees("2 of 5 bags ready")), "and through a reload");
  await t.shot("route_half");

  // canceled mid-pickup: the first bag, the one the screen hangs on, and then one nobody has touched
  done = [{ ...active[0], status: "canceled", finished_at: Date.now() / 1000 }];
  active = active.slice(1);
  say(await sees("Order VL-90001 for Dana T. was canceled. Leave its bag behind."), "a canceled bag: says so");
  await t.shot("route_canceled");
  await tap("OK");
  say((await p.getByRole("heading", { name: "Pick up 4 bags" }).isVisible()) && (await bag(1).count()) === 0 && (await ticks()) === 4, "and it's gone, with the other ticks kept");
  for (let c; (c = bag(3).getByRole("checkbox", { checked: false }).or(bag(4).getByRole("checkbox", { checked: false })).first()), await c.count(); ) await c.click();
  for (const c of (await bag(5).getByRole("checkbox").all()).slice(0, 2)) await c.click();
  say((await ticks()) === 11 && (await locked()), "one seal still open: the slide is locked");
  await bag(5).getByRole("checkbox").last().click();
  say(!(await locked()), "everything ticked: it opens");
  active = active.map((o) => (o.route.n === 2 ? { ...o, items: [o.items[0], { ...o.items[1], qty: 3 }] } : o));
  await refreshed();
  say((await locked()) && (await ticks()) === 11, "a changed quantity has to be counted again");
  await bag(2).getByRole("checkbox", { checked: false }).click();
  refuse = "Order VL-90005 isn't yours any more.";
  await t.slide("Slide to confirm pickup");
  say(await sees(refuse), "a pickup that's refused says why");
  refuse = "";
  await refreshed();
  say((await ticks()) === 12 && !(await locked()), "and can be tried again, ticks and all");
  active = [...active, make(5, { id: "VL-90006", customer: "Lena P.", route: { id: "rt-1", n: 6, of: 6 } })];
  await refreshed();
  say((await locked()) && (await p.getByRole("heading", { name: "Pick up 5 bags" }).isVisible()), "a bag added at the pickup joins the list and locks the slide");
  for (const c of await bag(6).getByRole("checkbox").all()) await c.click();
  sent = [];
  await t.shot("route_ready");
  await t.slide("Slide to confirm pickup");
  say(await p.getByRole("heading", { name: "Deliver to Priya S." }).waitFor().then(() => true, () => false), "one slide, and it's off to the first stop");
  say(sent.join() === "at_store 6,picked_up 23456", "one pickup for all of them");
  say(await sees("Stop 2 of 5"), "says which stop it is");
  say((await p.evaluate(() => localStorage.getItem("club-driver-ticks"))) === null, "the ticks are cleared away");
  await t.shot("route_stop");

  // a later stop canceled with its bag in the car, then the door
  done = [...done, { ...active[2], status: "canceled", finished_at: Date.now() / 1000 }];
  active = active.filter((o) => o.route.n !== 4);
  say(await sees("Order VL-90004 for Marisol V. was canceled. Bring the bag back to Val, sealed."), "a later stop canceled: bring that bag back");
  await tap("OK");
  for (const [n, next] of [[2, "Owen K."], [3, "Theo B."]]) {
    await tap("Arrived at Home");
    if (await p.getByText("Not there yet?").isVisible().catch(() => false)) await tap("I’m here");
    await p.getByRole("heading", { name: "Check ID" }).waitFor();
    const complete = p.getByRole("button", { name: "Slide to complete delivery" });
    say((await complete.getAttribute("aria-disabled")) === "true", `stop ${n}: locked until the ID is checked`);
    for (const c of await boxes.all()) await c.click();
    await p.getByRole("button", { name: /Enter date of birth/ }).click();
    await p.waitForTimeout(450);
    await tap("Done");
    await t.slide("Slide to complete delivery");
    await sees("Delivery complete");
    await tap("Back to dashing");
    say((await sees(`Deliver to ${next}`)) && (await sees(`Stop ${n + 1 === 4 ? 5 : n + 1} of 5`)), `then on to ${next}`);
  }
}

/** The same with the real backend: the team plans and sends a route of five, and one driver picks it all up. */
async function sent() {
  const t = await open("Imani Brooks"), { p, who, say, sees, tap } = t;
  await clear();
  const made = [];
  for (let i = 0; i < 5; i++) made.push((await order()).id);
  const rules = (c) => call("/admin/pilot/rules", "PUT", c);
  const { settings } = await rules({ on: true });
  try {
    ok(settings?.on === true, "sent: the pilot is on");
    await t.signIn();
    await t.online();
    await p.evaluate(() => {
      window.toasts = [];
      const e = document.querySelector("[data-toast]");
      new MutationObserver(() => e.textContent && window.toasts.push(e.textContent)).observe(e, { childList: true, characterData: true, subtree: true });
    });
    const ready = () => p.evaluate(() => window.toasts.filter((x) => x === "Your route is ready: 5 stops.").length);
    const { routes } = await call("/admin/routes/plan", "POST", { drivers: [who.id] });
    const ids = routes[0].stops.map((s) => s.id), send = (orders) => call("/admin/routes/send", "POST", { routes: [{ driver: who.id, orders }], text: false });
    ok(ids.length === 5 && made.every((id) => ids.includes(id)), "sent: the team's plan has the five orders");
    await send(ids);
    await p.getByRole("heading", { name: /^Head to/ }).waitFor();
    await sees("Your route is ready: 5 stops.");
    await send(ids);
    await p.waitForTimeout(5500);
    say((await ready()) === 1, "told once, also when the team sends the same route again");
    const { pickup } = (await (await t.ctx.request.get(`${U}/api/driver/${who.id}/board`)).json()).active[0];
    await t.ctx.setGeolocation({ latitude: pickup.location[1], longitude: pickup.location[0], accuracy: 10 });
    await sees(`You’re at ${pickup.name}. Tap Arrived.`);
    await tap(`Arrived at ${pickup.name}`);
    await p.getByRole("heading", { name: "Pick up 5 bags" }).waitFor();
    for (const c of (await p.getByRole("checkbox").all()).slice(0, 4)) await c.click();
    await call(`/admin/orders/${ids[4]}`, "PATCH", { status: "canceled", notify: false });
    say(await sees("was canceled. Leave its bag behind."), "the team cancels a bag mid-pickup: told so");
    await tap("OK");
    say((await p.getByRole("heading", { name: "Pick up 4 bags" }).isVisible()) && (await p.getByRole("checkbox", { checked: true }).count()) === 4, "it's off the screen, the ticks stay");
    for (const c of (await p.getByRole("checkbox").all()).slice(4)) await c.click();
    await t.slide("Slide to confirm pickup");
    say(await p.getByRole("heading", { name: /^Deliver to/ }).waitFor().then(() => true, () => false), "one slide picks them all up");
    const now = (await call("/admin/overview")).orders;
    say(ids.slice(0, 4).every((id) => now.find((o) => o.id === id).status === "out"), "all four are on their way on the team's board");
    say(await sees("Stop 1 of 5"), "says which stop it is");
    const again = await p.evaluate(([id, orders]) => fetch(`/api/driver/${id}/route`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "picked_up", orders }) }).then((r) => r.status), [who.id, ids.slice(0, 4)]);
    say(again === 200, "sending the pickup again is safe");
    await t.shot("sent_stop");
  } finally {
    await rules({ on: false });
    for (const id of made) await call(`/admin/orders/${id}`, "PATCH", { status: "canceled", notify: false });
  }
}

/** The alert worker, run here with stand-ins: a real push needs Google's servers. */
async function worker() {
  const run = async ({ alerts, status = 200, visible = false, endpoint = "https://fcm.googleapis.com/x" }) => {
    const on = {}, shown = [];
    const self = { addEventListener: (k, f) => (on[k] = f), clients: { matchAll: async () => (visible ? [{ url: "https://val.club/driver", visibilityState: "visible" }] : []), claim() {} }, skipWaiting() {},
      registration: { pushManager: { getSubscription: async () => ({ endpoint }) }, showNotification: async (title, o) => void shown.push(`${title}|${o.body}`) } };
    vm.runInNewContext(readFileSync(new URL("../public/driver/sw.js", import.meta.url), "utf8"), { self, URL, JSON, Promise, fetch: async () => ({ ok: status === 200, json: async () => ({ alerts }) }) });
    let wait;
    on.push({ waitUntil: (x) => (wait = x) });
    await wait;
    return shown;
  };
  const one = [{ id: "offer-1", title: "New order · $12.00", body: "3 mi" }];
  ok((await run({ alerts: one }))[0] === "New order · $12.00|3 mi", "alerts: a push shows what Val says happened");
  ok((await run({ alerts: one, visible: true })).length === 0, "alerts: nothing extra while the page is on screen");
  ok((await run({ status: 401 }))[0]?.startsWith("Val Driver|"), "alerts: a plain one when Val can't be asked");
  ok((await run({ alerts: [], endpoint: "https://web.push.apple.com/x" })).length === 1, "alerts: Safari always gets one, as Apple requires");
}

const parts = { whole, returned, route, sent, changes, noLocation, worker };
for (const n of (process.env.PART ?? "worker,noLocation,whole,returned,changes,route,sent").split(",")) await parts[n]().catch(async (e) => {
  if (OUT) for (const c of b.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/failed-${n}.png` }).catch(() => null);
  ok(false, `${n}: ${e.message.split("\n").slice(0, 3).join(" ")}`);
});
await b.close();
