// Pilot day from end to end, in a real browser: who can join and order, the team's routes, both drivers' runs, what
// members see, and the site with the pilot switched off again. See docs/PILOT-DAY.md. Made-up people and 555 numbers;
// it refuses to run unless the backend keeps everything in memory and only rehearses texts:
//   cd cfs-backend  && env -i PATH="$PATH" HOME="$HOME" VAL_OWNER_PHONES=+16025550105,+16025550106 NORA_SMS_DRY_RUN=1 \
//     STOCK_SOURCE=catalog .venv/bin/uvicorn main:app --port 8385
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8385 npm run build && NORA_AGENT_URL=http://127.0.0.1:8385 npx next start -p 3385
//   cd cfs-frontend && node scripts/test-pilot-day.mjs [screenshot folder]
// Use a fresh backend each time. PART=join,plan,ordering,routes,off runs some of it.
// PICKUP=api does the drivers' pickup through the backend, for a site without the one-pickup screen.
// BROWSER=webkit uses Safari's engine; its sign-in cookies need the site on https, so put a local https proxy in front.
import * as browsers from "playwright";
import { adminHeader, signIn } from "./admin-sign-in.mjs";
import { driver } from "./driver-sign-in.mjs";
import { customer, newPhone, newUsername, PASSWORD, signInAs } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3385", A = process.env.AGENT ?? "http://127.0.0.1:8385", OUT = process.argv[2];
const count = { ok: 0, FAIL: 0 };
const ok = (c, m, more) => { count[c ? "ok" : "FAIL"]++; if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m, !c && more !== undefined ? `\n       got: ${JSON.stringify(more)?.slice(0, 400)}` : ""); return !!c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 9000) => { for (const end = Date.now() + ms; ;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(200); } };

let admin = {};
/** A backend request: {status, d}. `as` is a customer or driver; the team's header goes only with /admin. */
const api = async (path, method = "GET", body, as) => {
  const r = await fetch(A + path, { method, headers: { "Content-Type": "application/json", ...(path.startsWith("/admin") ? admin : {}), ...as?.headers }, body: body && JSON.stringify(body) });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
if (!(await api("/sms/status")).d.dry_run) { console.log("This backend can send real texts. Run it as described at the top."); process.exit(1); }
admin = await adminHeader(A);
const over = (await api("/admin/overview")).d;
if (over.shared !== false || over.onfleet !== false) { console.log("This backend is live. Run it as described at the top."); process.exit(1); }

const CLOSED = "Val is invite only during our pilot. Check back soon.", ONE_EACH = "You've already placed your order for today.";
const rules = async (changes) => {
  const r = await api("/admin/pilot/rules", changes ? "PUT" : "GET", changes);
  if (r.status !== 200) throw new Error(`/admin/pilot/rules: ${r.status} ${JSON.stringify(r.d)}`);
  return r.d;
};
const board = async () => (await api("/admin/overview")).d.orders;
const waiting = ["confirmed", "packed", "out"];
const clear = async () => { for (const o of await board()) if (waiting.includes(o.status)) await api(`/admin/orders/${o.id}`, "PATCH", { status: "canceled", notify: false }); };
const catalog = (await api("/data")).d.catalog.filter((p) => p.in_stock);
const cheap = catalog.find((p) => p.member_price <= 20), dear = catalog.find((p) => p.member_price > 25 && p.member_price < 50 && p.category !== "Concentrates");
const LINE = "418 Ocotillo Lane, Phoenix, AZ 85018";
const order = (who, line = LINE, lines = [{ id: cheap.id, qty: 1 }]) => api("/orders", "POST", { slot: "11am - 1pm", address_line: line, address_label: "Home", lines, promo: "PILOT" }, who);

const b = process.env.BROWSER === "webkit" ? await browsers.webkit.launch() : await browsers.chromium.launch({ channel: "chrome" });
/** A page of its own. Maps and roads from other sites are left out, so nothing here asks a public service. */
async function page(name, { who, viewport = { width: 402, height: 860 }, ...more } = {}) {
  const ctx = await b.newContext({ viewport, serviceWorkers: "block", ignoreHTTPSErrors: true, ...more });
  await ctx.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http"), (r) => r.abort());
  await ctx.route("**/api/driver/road?*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    if (q.get("find")) return r.fulfill({ json: { at: [33.42, -112.0] } });
    const [a, z] = [q.get("from"), q.get("to")].map((s) => s.split(",").map(Number));
    return r.fulfill({ json: { road: { path: [a, z], seconds: 540, miles: 5.1 } } });
  });
  if (who) await signInAs(ctx, U, who);
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.on("pageerror", (e) => ok(false, `${name}: page error: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_|40[139]|interactive-widget/.test(m.text()) && ok(false, `${name}: console: ${m.text().slice(0, 300)}`));
  return p;
}
const sees = (p, text, timeout = 9000) => p.getByText(text).first().waitFor({ timeout }).then(() => true, () => false);
const shot = async (p, n) => { if (OUT) { await p.waitForTimeout(600); await p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); } };
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// ---------- 1. who can join ----------

const fillJoin = async (p, phone) => {
  await p.goto(`${U}/join?nogate`);
  await p.route("**/api/account/id", (r) => r.continue({ postData: JSON.stringify({ ...r.request().postDataJSON(), sample: true }) }));
  for (const [id, v] of Object.entries({ name: "Dana Tester", email: "dana@example.com", mobile: phone, username: newUsername(), password: PASSWORD, confirm: PASSWORD })) await p.fill(`#${id}`, v);
  await p.getByRole("button", { name: "Continue" }).click();
};
const toPlan = async (p) => {
  await p.getByRole("heading", { name: "Age and ID" }).waitFor();
  await p.locator("#dob").fill("01/01/1990");
  await p.getByRole("button", { name: /Use a sample ID/ }).click();
  await p.getByText("ID verified").waitFor({ timeout: 20000 });
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByRole("heading", { name: "Choose your plan" }).waitFor();
};
const signedIn = (p) => until(() => p.evaluate(() => fetch("/api/account/me").then((r) => r.json()).then((d) => d.account)).catch(() => null));
/** Everything before the last step, on the backend: a ticket ready to join with, or the refusal. */
const ready = async (phone) => {
  const r = await api("/account/start", "POST", { phone, username: newUsername(), password: PASSWORD, confirm: PASSWORD });
  if (r.d.ticket) await api("/account/id", "POST", { ticket: r.d.ticket, name: "Robin Tester", dob: "1990-01-01", sample: true });
  return r;
};
const finish = (ticket) => api("/account/join", "POST", { ticket, email: "robin@example.com", plan: "Monthly" });

async function join() {
  const before = await customer(A, { first: "Elena" }); // joined before the pilot, and not on its list
  const [first, last1, last2, tooMany] = Array.from({ length: 4 }, newPhone);
  await rules({ on: true, numbers: [first, last1, last2, tooMany], max_members: 1 });
  const had = (await rules()).joined;
  await rules({ max_members: had + 2 });

  const p = await page("not listed");
  await fillJoin(p, newPhone());
  ok(await sees(p, CLOSED), "join: a number not on the list sees the closed message");
  ok(await p.getByRole("heading", { name: "Create your account" }).isVisible(), "join: and stays on the first step");
  await shot(p, "join-closed");
  await rules({ closed_message: "Back in spring." });
  await fillJoin(p, newPhone());
  ok(await sees(p, "Back in spring."), "join: the owner's own words are used");
  await rules({ closed_message: "" });
  const direct = await ready(newPhone());
  ok(direct.status === 403 && direct.d.errors?.phone === CLOSED, "join: the server refuses it too", direct);

  const q = await page("listed", { viewport: { width: 1280, height: 950 } });
  await fillJoin(q, first);
  await toPlan(q);
  await q.getByRole("button", { name: /Start membership/ }).click();
  ok((await signedIn(q))?.phone.replace(/\D/g, "") === first, "join: a listed number makes an account and is signed in");
  ok((await rules()).joined === had + 1, "join: and is counted");

  // one place left, and two people who both got to the last step
  const two = [await ready(last1), await ready(last2)];
  const both = await Promise.all(two.map((r) => finish(r.d.ticket)));
  ok(both.filter((r) => r.status === 200).length === 1, "join: two people finishing together can't both take the last place", both.map((r) => r.status));
  ok(both.some((r) => r.status !== 200 && JSON.stringify(r.d).includes(CLOSED)), "join: the other one is told why");
  ok((await rules()).joined === had + 2, "join: the count is at the maximum");
  await fillJoin(p, tooMany);
  ok(await sees(p, CLOSED), "join: once it's full, a listed number sees the closed message");

  const s = await page("existing member");
  await s.goto(`${U}/signin?nogate`);
  await s.getByLabel("Username").fill(before.username);
  await s.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await s.locator("main form button.btn-primary, form button.btn-primary").first().click();
  ok((await signedIn(s))?.username === before.username, "join: a member from before can still sign in");

  const shown = JSON.stringify((await api("/data")).d);
  ok(![first, last1, last2, tooMany].some((n) => shown.includes(n)), "join: the list isn't in what the website sends out");
  ok((await fetch(`${A}/admin/pilot/rules`)).status === 401 && (await fetch(`${U}/api/admin/pilot/rules`)).status === 401, "join: signed out, nobody can read the pilot settings");
}

// ---------- 2. the plan step ----------

async function plan() {
  const phone = newPhone(), m = (await api("/data")).d.settings.membership;
  await rules({ on: true, numbers: [phone], max_members: 500, free_membership: true });
  const p = await page("plan");
  await fillJoin(p, phone);
  await toPlan(p);
  const cards = () => p.getByRole("radiogroup", { name: "Plan" }).getByRole("radio").evaluateAll((all) => all.map((c) => {
    const struck = [...c.querySelectorAll("*")].filter((e) => e.innerText && getComputedStyle(e).textDecorationLine.includes("line-through")).map((e) => e.innerText);
    return { name: c.innerText.split("\n")[0], struck: struck.join(" "), text: c.innerText.replace(/\s+/g, " ") };
  }));
  const usd = (n) => (n % 1 ? n.toFixed(2) : String(n)), price = { Monthly: usd(m.monthly), Yearly: usd(Math.round((m.yearly / 12) * 100) / 100) };
  const free = await until(async () => { const c = await cards(); return c.every((x) => x.struck) && c; }, 5000) || (await cards());
  for (const c of free) ok(c.struck.includes(`$${price[c.name]}`) && /\$0(?![\d.]*[1-9])/.test(c.text.replaceAll(c.struck, "")), `plan: ${c.name} shows $${price[c.name]} crossed out, with $0`, c);
  ok(free.length === 2, "plan: both plans are there");
  ok(await fits(p), "plan: fits a phone");
  await shot(p, "plan-free");
  await rules({ free_membership: false });
  // the website keeps the shop's data for a minute
  await until(async () => /free\\?":false/.test(await fetch(`${U}/join?nogate`).then((r) => r.text())), 75000);
  const q = await page("plan, not free"), other = newPhone();
  await rules({ numbers: [phone, other] });
  await fillJoin(q, other);
  await toPlan(q);
  await q.locator("[role=radio]", { hasText: `$${price.Monthly}` }).waitFor();
  ok(!(await q.getByRole("radiogroup", { name: "Plan" }).innerText()).match(/\$0(?!\.?\d)/), "plan: with free membership off, the prices are as before");
  await rules({ free_membership: true });
}

// ---------- 3. ordering ----------

const checkout = async (p, who, lines) => {
  await api("/cart", "PUT", { lines }, who);
  await p.goto(`${U}/checkout?nogate`);
  await p.getByLabel(/promo code/i).first().fill("PILOT");
  await p.getByRole("button", { name: "Apply" }).click();
  await p.getByText("This order is free").waitFor();
  return p.getByRole("button", { name: /place order/i }).first();
};

async function ordering() {
  const phone = newPhone();
  await rules({ on: true, numbers: [phone], max_members: 500, one_order: true, hold: true });
  const me = await customer(A, { first: "Priya", phone }), mine = async () => (await api("/account/orders", "GET", undefined, me)).d.orders.filter((o) => o.status !== "canceled").length;
  const one = [{ id: cheap.id, qty: 1 }];

  const p = await page("ordering", { who: me, viewport: { width: 390, height: 844 } });
  const dearCart = [{ id: dear.id, qty: 2 }];
  let place = await checkout(p, me, dearCart);
  ok(/\$50/.test(await p.locator("[data-limit]").innerText()) && (await place.isDisabled()), "ordering: over $50 of products, checkout says so and can't be placed");
  const big = await order(me, LINE, dearCart);
  ok(big.status === 409 && /\$50/.test(big.d.message), "ordering: over $50 of products, the server refuses it", big);

  place = await checkout(p, me, one);
  await place.click();
  await p.waitForURL(/\/orders\//);
  ok((await mine()) === 1, "ordering: a listed member orders with code PILOT");
  place = await checkout(p, me, one);
  await place.click();
  ok(await sees(p, ONE_EACH), "ordering: a second order is refused, and says why");
  ok(p.url().includes("/checkout") && (await mine()) === 1, "ordering: nothing more is placed");
  ok((await api("/cart", "GET", undefined, me)).d.lines.length === 1, "ordering: the cart is kept");
  await shot(p, "order-once");
  const id = (await api("/account/orders", "GET", undefined, me)).d.orders[0].id;
  await api(`/admin/orders/${id}`, "PATCH", { status: "canceled", notify: false });
  const pair = await Promise.all([order(me), order(me)]);
  ok(pair.filter((r) => r.status === 200).length === 1 && (await mine()) === 1, "ordering: a canceled order doesn't count, and two sent together place only one", pair.map((r) => r.status));

  await rules({ on: false });
  const out = await customer(A, { first: "Omar" }); // from before the pilot, not on its list
  await rules({ on: true });
  const q = await page("ordering, not listed", { who: out, viewport: { width: 390, height: 844 } });
  await (await checkout(q, out, one)).click();
  ok(await sees(q, CLOSED), "ordering: a member not on the list is refused, with the closed message");
  const no = await order(out);
  ok(no.status === 409 && no.d.message.includes(CLOSED) && (await api("/account/orders", "GET", undefined, out)).d.orders.length === 0, "ordering: the server refuses it too", no);
}

// ---------- 4 to 6. routes, both drivers and what members see ----------

const HOMES = [ // made-up streets, spread over Phoenix, Tempe and Scottsdale
  ["11 Quail Test Way, Tempe, AZ 85281", [-111.94, 33.43]], ["12 Quail Test Way, Tempe, AZ 85282", [-111.93, 33.39]], ["13 Quail Test Way, Tempe, AZ 85283", [-111.92, 33.37]],
  ["14 Quail Test Way, Scottsdale, AZ 85251", [-111.92, 33.49]], ["15 Quail Test Way, Scottsdale, AZ 85257", [-111.91, 33.46]], ["16 Quail Test Way, Phoenix, AZ 85003", [-112.08, 33.45]],
  ["17 Quail Test Way, Phoenix, AZ 85007", [-112.09, 33.44]], ["18 Quail Test Way, Phoenix, AZ 85013", [-112.08, 33.51]], ["19 Quail Test Way, Phoenix, AZ 85040", [-112.03, 33.4]], ["20 Quail Test Way, Phoenix, AZ 85018", [-111.98, 33.5]],
];
const NAMES = ["Ana", "Ben", "Cleo", "Dev", "Esme", "Finn", "Gwen", "Hugo", "Iris", "Jonas"];
const plain = (s) => s.replace(/[\u202f\u00a0\s]+/g, " ");
const phoenix = (at) => new Date(at * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" }).replace(/\u202f/g, " ");
/** Is this range on the page, in Phoenix time? "11 AM", "11:00 AM" and "11:00 to 11:30 AM" are all fine. */
const hasRange = (text, [from, to]) => {
  const part = (at, last) => { const [, h, m, half] = phoenix(at).match(/(\d+):(\d\d) (AM|PM)/); return `${h}${m === "00" ? "(:00)?" : `:${m}`} ?${last ? half : `(${half})?`}`; };
  return new RegExp(`(^|\\D)${part(from)} ?(–|-|to|and) ?${part(to, true)}`, "i").test(plain(text));
};
const ids = (r) => r.stops.map((s) => s.id);
const boardOf = async (d) => (await api(`/driver/${d.id}/board`, "GET", undefined, d)).d;

async function dash(d, name) {
  const p = await page(name, { deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["geolocation"], geolocation: { latitude: 33.42262, longitude: -111.97495, accuracy: 10 } });
  await p.goto(`${U}/driver`);
  await p.getByLabel("Username").fill(d.username);
  await p.getByLabel("Password", { exact: true }).fill(d.password);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.getByRole("button", { name: /Go online|Try again/ }).click();
  const go = p.getByRole("button", { name: "Continue", exact: true });
  if (await go.waitFor({ timeout: 1500 }).then(() => true, () => false)) await go.click();
  await p.locator("[data-status]", { hasText: "Online" }).waitFor();
  return p;
}
const slide = async (p, title) => {
  const track = p.getByRole("button", { name: title }).last();
  await p.waitForTimeout(600); // the step has slid in
  await track.scrollIntoViewIfNeeded();
  const at = await track.boundingBox(), y = at.y + at.height / 2;
  await p.mouse.move(at.x + 28, y);
  await p.mouse.down();
  await p.mouse.move(at.x + at.width * 0.5, y, { steps: 4 });
  await p.mouse.move(at.x + at.width - 10, y, { steps: 4 });
  await p.mouse.up();
};
const closeNotice = async (p) => { const x = p.getByRole("button", { name: "OK", exact: true }); if (await x.isVisible().catch(() => false)) await x.click(); };
const arrive = async (p, name) => {
  await p.getByRole("button", { name }).first().click();
  const sure = p.getByRole("button", { name: "I’m here" });
  if (await sure.waitFor({ timeout: 1200 }).then(() => true, () => false)) await sure.click();
};

async function routes() {
  await rules({ on: false });
  await clear();
  const phones = NAMES.map(() => newPhone());
  await rules({ on: true, numbers: phones, max_members: 500, one_order: true, hold: true });
  const [kai, mia] = [await driver(A, admin, { name: "Kai Rowan" }), await driver(A, admin, { name: "Mia Sorrel" })];
  const mineOf = { [kai.id]: kai, [mia.id]: mia };
  const [kp, mp] = await Promise.all([dash(kai, "Kai"), dash(mia, "Mia")]);
  const people = {}; // by order
  for (const [i, first] of NAMES.entries()) {
    const who = await customer(A, { first, phone: phones[i], address: "" }), [line, location] = HOMES[i];
    await api("/account/addresses", "POST", { line, label: "Home", location }, who);
    const r = await order(who, line);
    if (r.status !== 200) throw new Error(`${first}'s order: ${r.status} ${r.d.message}`);
    people[r.d.id] = who;
  }
  const all = Object.keys(people);

  // held: nobody is offered them
  await sleep(3500); // the drivers' pages ask every 2.5 seconds
  const boards = await Promise.all([kai, mia].map(boardOf));
  ok(boards.every((x) => x.offers.length === 0 && x.active.length === 0), "held: neither online driver is offered the ten orders");
  ok((await kp.getByRole("dialog", { name: "New order" }).count()) + (await mp.getByRole("dialog", { name: "New order" }).count()) === 0, "held: and no offer is on their pages");
  const grab = await api(`/driver/${kai.id}/orders/${all[0]}`, "POST", { action: "accept" }, kai);
  ok(grab.status === 409 && !(await board()).find((o) => o.id === all[0]).driver, "held: a driver can't take one either", grab);

  // the team's page
  const rp = await page("routes", { viewport: { width: 1440, height: 1100 } });
  rp.on("dialog", (x) => x.accept());
  await rp.goto(`${U}/admin/routes?nogate`);
  await signIn(rp, A, "6025550106");
  await rp.getByRole("button", { name: /^Make routes/ }).waitFor();
  const names2 = [kai.name, mia.name], picks = rp.locator("fieldset button[aria-pressed]");
  for (const on of [true, false]) for (const x of await picks.all()) // the others off first: two at most
    if ((await x.getAttribute("aria-pressed")) === String(on) && names2.includes((await x.innerText()).trim()) !== on) await x.click();
  const answer = (what) => rp.waitForResponse((r) => r.url().includes(`/api/admin/routes/${what}`) && r.request().method() === "POST", { timeout: 20000 }).then(async (r) => ({ status: r.status(), d: await r.json() }));
  const [{ d: made }] = await Promise.all([answer("plan"), rp.getByRole("button", { name: /Make routes/ }).click()]);
  ok(made.routes?.map((r) => r.stops.length).join() === "5,5", "routes: ten orders are split 5 and 5", made.routes?.map((r) => r.stops.length) ?? made);
  ok(new Set(made.routes.flatMap(ids)).size === 10 && made.routes.flatMap(ids).every((i) => all.includes(i)), "routes: each order is on one route, once");
  ok(made.routes.flatMap((r) => r.stops).every((s) => s.between[0] <= s.at && s.at <= s.between[1] && s.between[1] - s.between[0] === 3600), "routes: every stop has a one-hour range around its time");
  ok(made.routes.every((r) => r.stops.every((s, i) => !i || s.at > r.stops[i - 1].at)), "routes: the times go up along each route");
  ok((await Promise.all(NAMES.map((n) => rp.getByText(new RegExp(`${n}\\b`)).first().isVisible()))).every(Boolean), "routes: all ten customers are on the page");
  await shot(rp, "routes-made");

  // one stop each way, so it stays 5 and 5
  let now = made;
  const move = async (id, to) => {
    const [r] = await Promise.all([answer("plan"), rp.getByRole("button", { name: `Move ${people[id].first} Tester to ${to.driver.name}`, exact: true }).click()]);
    now = r.d;
  };
  const routeOf = (did) => now.routes.find((r) => r.driver.id === did);
  const toMia = ids(routeOf(kai.id)).at(-1);
  await move(toMia, routeOf(mia.id));
  ok(ids(routeOf(mia.id)).includes(toMia) && !ids(routeOf(kai.id)).includes(toMia) && routeOf(mia.id).stops.length === 6, "routes: moving a stop puts it on the other driver's route");
  const back = routeOf(mia.id).stops.filter((s) => s.id !== toMia).at(-1).id;
  const swapped = (await api("/admin/routes/plan", "POST", { drivers: [kai.id, mia.id], routes: now.routes.map((r) => ({ driver: r.driver.id, orders: r.driver.id === kai.id ? [...ids(r), back] : ids(r).filter((i) => i !== back) })) })).d;
  ok(swapped.routes?.map((r) => r.stops.length).join() === "5,5", "routes: the server keeps the split it's given", swapped);
  await move(back, routeOf(kai.id));
  ok(now.routes.every((r) => r.stops.length === 5), "routes: and another one back");

  // members, before and after Send
  const kaiFirst = ids(routeOf(kai.id)), watched = kaiFirst[0];
  const op = await page("member", { who: people[watched] });
  await op.goto(`${U}/orders/${watched}?nogate`);
  await op.getByRole("heading", { level: 1, name: "Order confirmed" }).waitFor();
  const words = () => op.locator("main").innerText();
  const noon = Math.floor(new Date(`${new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10)}T11:00:00-07:00`) / 1000);
  ok(hasRange(await words(), [noon, noon + 7200]), "member: before Send, the page shows 11 AM to 1 PM", plain(await words()).slice(0, 300));
  await shot(op, "member-1-window");
  const seen = async () => (await api(`/orders/${watched}`, "GET", undefined, people[watched])).d;
  ok(!(await seen()).between && (await boardOf(kai)).active.length === 0, "routes: nothing reaches drivers or members before Send");

  const sending = answer("send");
  await rp.getByRole("button", { name: /Send routes/ }).first().click();
  const sure = rp.getByRole("dialog").getByRole("button", { name: /send/i }).last();
  if (await sure.waitFor({ timeout: 2500 }).then(() => true, () => false)) await sure.click();
  const sent = await sending;
  ok(sent.status === 200 && sent.d.ok && !sent.d.problems?.length, "send: it goes through, with no problems listed", sent);
  await shot(rp, "routes-sent");
  const { outbox } = (await api("/sms/status")).d, told = outbox.filter((m) => /should arrive between/.test(m.text));
  ok(told.length === sent.d.texted && told.every((m) => phones.includes(m.to.slice(2))) && new Set(told.map((m) => m.to)).size === told.length, `send: ${sent.d.texted} members texted their hour, once each (rehearsed, not sent)`, told.length);
  const want = Object.fromEntries(now.routes.map((r) => [r.driver.id, ids(r)]));
  for (const [did, list] of Object.entries(want)) {
    const x = await boardOf(mineOf[did]), who = mineOf[did].name.split(" ")[0];
    ok(x.active.map((o) => o.id).join() === list.join(), `send: ${who} has exactly their 5 orders, in the route's order`, { want: list, got: x.active.map((o) => o.id) });
    ok(x.active.every((o, i) => o.route?.n === i + 1 && o.route.of === 5) && new Set(x.active.map((o) => o.route?.id)).size === 1, `send: ${who}'s are stops 1 to 5 of one route`, x.active.map((o) => o.route));
  }
  const cross = await api(`/driver/${mia.id}/route`, "POST", { action: "at_store", orders: want[kai.id] }, mia);
  const posing = await api(`/driver/${kai.id}/route`, "POST", { action: "at_store", orders: want[kai.id] }, mia);
  ok(cross.status === 409 && posing.status === 403, "send: a driver can't work the other driver's route", [cross, posing]);
  const hour = await until(async () => (await seen()).between);
  ok(hour && hour[1] - hour[0] === 3600, "member: after Send, a one-hour range", hour);
  ok(hour && (await until(async () => hasRange(await words(), hour))), `member: the page shows it (${hour?.map(phoenix).join(" to ")})`, plain(await words()).slice(0, 300));
  await shot(op, "member-2-hour");

  // Mia: an order canceled before the pickup leaves the pickup
  const byApi = process.env.PICKUP === "api", names = (list) => list.map((i) => people[i].first);
  const gone = want[mia.id][2], left = want[mia.id].filter((i) => i !== gone);
  await api(`/admin/orders/${gone}`, "PATCH", { status: "canceled", notify: false });
  await sleep(3000);
  await closeNotice(mp);
  if (byApi) await api(`/driver/${mia.id}/route`, "POST", { action: "at_store", orders: left }, mia);
  else {
    await arrive(mp, /^Arrived/);
    ok(await mp.getByRole("heading", { name: "Pick up 4 bags" }).waitFor().then(() => true, () => false), "canceled: before the pickup, that bag isn't on the list any more");
  }
  ok(!new RegExp(`${people[gone].first}\\b`).test(await mp.locator("main, body").first().innerText()), "canceled: and its customer isn't named");
  const rest = await api(`/driver/${mia.id}/route`, "POST", { action: "picked_up", orders: left }, mia);
  ok(rest.status === 200 && (await boardOf(mia)).active.map((o) => o.id).join() === left.join(), "canceled: the other four carry on in order", rest);

  // Kai: one pickup, then the stops
  const posts = [];
  kp.on("request", (r) => r.method() === "POST" && /\/api\/driver\/.*(route|orders)/.test(r.url()) && !/messages/.test(r.url()) && posts.push(`${r.url().split("/api/driver/")[1]} ${r.postData()}`));
  await closeNotice(kp);
  await shot(kp, "driver-1-route");
  if (byApi) {
    const steps = [];
    for (const action of ["at_store", "picked_up"]) steps.push((await api(`/driver/${kai.id}/route`, "POST", { action, orders: want[kai.id] }, kai)).status);
    ok(steps.join() === "200,200" && (await board()).filter((o) => want[kai.id].includes(o.id) && o.status === "out").length === 5, "pickup (through the backend): one request puts all five on the road", steps);
  } else {
    await arrive(kp, /^Arrived/);
    ok(await sees(kp, /Bag 1 of 5/) && (await sees(kp, /Bag 5 of 5/)), "pickup: one screen lists five bags");
    const text = plain(await kp.locator("body").innerText()), places = names(want[kai.id]).map((n) => text.search(new RegExp(`${n}\\b`)));
    ok(places.every((x, i) => x >= 0 && (!i || x > places[i - 1])), "pickup: in the order of the stops", places);
    ok((await kp.getByRole("button", { name: /^Slide/ }).getAttribute("aria-disabled")) === "true", "pickup: locked until every bag is checked");
    await shot(kp, "driver-2-bags");
    const boxes = await kp.getByRole("checkbox").all();
    for (const c of boxes.slice(0, -1)) await c.click();
    ok((await kp.getByRole("button", { name: /^Slide/ }).getAttribute("aria-disabled")) === "true", "pickup: one unchecked box still locks it");
    await boxes.at(-1).click();
    await slide(kp, /^Slide/);
    ok(await until(async () => (await board()).filter((o) => want[kai.id].includes(o.id) && o.status === "out").length === 5), "pickup: one slide puts all five on the road");
    ok(posts.filter((x) => x.includes("picked_up")).length === 1, "pickup: in one request", posts);
  }
  const again = await api(`/driver/${kai.id}/route`, "POST", { action: "picked_up", orders: want[kai.id] }, kai);
  ok(again.status === 200, "pickup: sending it again is safe", again);
  const half = await until(async () => { const x = (await seen()).between; return x && x[1] - x[0] === 1800 && x; });
  ok(half, "member: after the pickup, a 30-minute range", (await seen()).between);
  ok(half && (await until(async () => hasRange(await words(), half))), `member: the page shows it (${half && half.map(phoenix).join(" to ")})`, plain(await words()).slice(0, 300));
  await shot(op, "member-3-half-hour");
  const later = (await api("/admin/routes/plan", "POST", { drivers: [kai.id, mia.id] })).d;
  ok(!(later.routes ?? []).flatMap(ids).some((i) => want[kai.id].includes(i)), "routes: orders already picked up aren't planned again", later);

  const dropped = want[kai.id][2], done = [];
  for (const [i, id] of want[kai.id].entries()) {
    if (id === dropped) continue;
    const first = people[id].first;
    if (!(await kp.getByRole("heading", { name: new RegExp(`^Deliver to ${first}\\b`) }).waitFor().then(() => true, () => false))) { ok(false, `stops: ${first} should be next`, plain(await kp.locator("body").innerText()).slice(0, 300)); break; }
    if (i < 2 && !byApi) ok(await sees(kp, new RegExp(`Stop ${i + 1} of 5`), 3000), `stops: "Stop ${i + 1} of 5" is ${first}`);
    if (i === 1) { // the next stop is canceled while they drive to this one
      await api(`/admin/orders/${dropped}`, "PATCH", { status: "canceled", notify: false });
      await sleep(3000);
      await closeNotice(kp);
      ok(!(await boardOf(kai)).active.some((o) => o.id === dropped), "canceled: on the road, it drops off the route");
      ok(await kp.getByRole("heading", { name: new RegExp(`^Deliver to ${first}\\b`) }).isVisible(), "canceled: and the stop they're driving to doesn't change");
    }
    const skip = await api(`/driver/${kai.id}/orders/${id}`, "POST", { action: "delivered" }, kai);
    if (!i) await shot(kp, "driver-3-stop");
    await arrive(kp, /^Arrived/);
    await kp.getByRole("heading", { name: "Check ID" }).waitFor();
    const finishIt = kp.getByRole("button", { name: "Slide to complete delivery" });
    const locked = (await finishIt.getAttribute("aria-disabled")) === "true";
    const noId = await api(`/driver/${kai.id}/orders/${id}`, "POST", { action: "delivered" }, kai);
    ok(skip.status === 409 && noId.status === 400 && locked, `stops: ${first}'s can't be handed over without the ID check`, [skip.status, noId.status, locked]);
    if (!i) {
      await shot(kp, "driver-4-id");
      ok(await until(async () => /at your door/.test(await words())) && !hasRange(await words(), half), "member: at the door, the page says so and the range is gone");
    }
    for (const c of await kp.getByRole("checkbox").all()) await c.click();
    await kp.getByRole("button", { name: /Enter date of birth/ }).click();
    await kp.getByRole("button", { name: "Done", exact: true }).click(); // the wheel starts 30 years ago
    await slide(kp, "Slide to complete delivery");
    if (await until(async () => (await board()).find((o) => o.id === id).status === "delivered")) done.push(id);
    const next = kp.getByRole("button", { name: /Back to dashing|Next stop|Continue/ });
    if (await next.waitFor({ timeout: 2500 }).then(() => true, () => false)) await next.click();
  }
  ok(done.length === 4, "stops: the four that are left are all delivered, in order", done);
  ok((await boardOf(kai)).active.length === 0, "stops: and the route is finished");
  await shot(kp, "driver-5-finished");
}

// ---------- 7. the pilot switched off again ----------

async function off() {
  await rules({ on: true, hold: true, numbers: [] });
  await clear();
  await rules({ on: false }); // the other settings stay as they were
  const phone = newPhone();
  const p = await page("off, joining");
  await fillJoin(p, phone);
  await toPlan(p);
  await p.getByRole("button", { name: /Start membership/ }).click();
  ok((await signedIn(p))?.phone.replace(/\D/g, "") === phone, "off: any number can join");
  const who = await customer(A, { first: "Noor" });
  const [one, two] = [await order(who), await order(who)];
  ok(one.status === 200 && two.status === 200, "off: a member can order more than once a day", [one, two]);
  const lou = await driver(A, admin, { name: "Lou Marsh" });
  ok((await boardOf(lou)).offers.length === 2, "off: drivers are offered the orders");
  const dp = await dash(lou, "Lou"), offer = dp.getByRole("dialog", { name: "New order" });
  ok(await offer.waitFor().then(() => true, () => false), "off: the offer comes up on the driver's page");
  await dp.getByRole("button", { name: "Accept", exact: true }).click();
  ok(await sees(dp, /^Head to /), "off: accepting it starts the usual pickup");
  const x = (await boardOf(lou)).active[0];
  ok(x && !("route" in x && x.route), "off: with no route on it", x?.route);
  await arrive(dp, /^Arrived/);
  ok(await dp.getByRole("heading", { name: /^Pick up for Noor/ }).waitFor().then(() => true, () => false), "off: one bag at a time, as today");
  const seen = (await api(`/orders/${x.id}`, "GET", undefined, who)).d;
  ok(!seen.between, "off: the member's page keeps the usual window", seen.between);
}

const parts = { join, plan, ordering, routes, off };
for (const n of (process.env.PART ?? Object.keys(parts).join()).split(",")) await parts[n]().catch(async (e) => {
  if (OUT) for (const [i, p] of b.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: `${OUT}/stopped-${n}-${i}.png` }).catch(() => null);
  ok(false, `${n}: stopped here, the rest of this part wasn't run: ${e.message.split("\n").slice(0, 4).join(" ")}`);
}).finally(() => Promise.all(b.contexts().map((c) => c.close().catch(() => null))));
console.log(`${count.ok} passed, ${count.FAIL} failed`);
await Promise.race([b.close(), sleep(5000)]); // Chrome can hang while closing
process.exit();
