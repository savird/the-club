// A saved cart is never lost, doubled or handed to someone else because a tab started without it: slow first answers,
// outages, reloads, two tabs, changes by the team or by text meanwhile, signing in and out. For members and guests.
// Same throwaway setup as test-bag-remove.mjs. AGENT2=<another copy of the backend> makes the team's changes there.
// BROWSER=webkit needs SITE to be https (a front for it will do): Safari keeps the sign-in only there.
//   SITE=http://localhost:3203 AGENT=http://127.0.0.1:8203 [ONLY=<part of a case's name>] node scripts/test-saved-cart.mjs
import { chromium, webkit } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer as join, PASSWORD, signInAs } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3203", A = process.env.AGENT ?? "http://127.0.0.1:8203", B = process.env.AGENT2 ?? A;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(100); } return false; };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (!sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }

const [X, Y, Z] = ["edb-003", "flw-001", "vap-003"];
/** Many accounts are made here, and a made-up number can already be taken. */
const customer = async (...a) => { for (let i = 0; ; i++) try { return await join(...a); } catch (e) { if (i > 5 || !/409/.test(e.message)) throw e; } };
const json = { "Content-Type": "application/json" };
const team = { ...json, ...(await adminHeader(B)) };
for (const id of [X, Y, Z]) await fetch(`${B}/admin/stock/${id}/manual`, { method: "POST", headers: team, body: JSON.stringify({ status: "in_stock" }) });
const { catalog } = await fetch(`${A}/data`).then((r) => r.json());
const name = (id) => catalog.find((p) => p.id === id).name;
const text = (lines) => lines.map((l) => `${l.id}x${l.qty}`).sort().join() || "nothing";
const want = (o) => text(Object.entries(o).map(([id, qty]) => ({ id, qty })));
const b = await (process.env.BROWSER === "webkit" ? webkit.launch() : chromium.launch({ channel: "chrome" }));

/** Someone with a saved cart, and a browser of theirs whose connection can be held, cut or restored. */
async function shopper(as, saved) {
  const who = as === "member" ? await customer(A) : await fetch(`${A}/guests`, { method: "POST" }).then((r) => r.json());
  const q = as === "member" ? "" : `?guest=${who.id}`, headers = { ...json, ...(who.headers ?? {}) };
  const server = () => fetch(`${A}/cart${q}`, { headers }).then((r) => r.json()).then((d) => text(d.lines));
  const save = (o) => fetch(`${A}/cart${q}`, { method: "PUT", headers, body: JSON.stringify({ lines: Object.entries(o).map(([id, qty]) => ({ id, qty })) }) });
  if (saved) await save(saved);
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
  await ctx.addInitScript((id) => {
    if (location.protocol === "about:") return;
    localStorage.setItem("club-age-ok", "1");
    if (id && !localStorage.getItem("test-seeded")) { localStorage.setItem("club-guest", JSON.stringify({ id })); localStorage.setItem("test-seeded", "1"); }
  }, as === "guest" ? who.id : null);
  if (as === "member") await signInAs(ctx, U, who);
  const net = { mode: "ok", loseReplies: 0, held: [] };
  const set = (mode) => { net.mode = mode; if (mode === "ok") net.held.splice(0).forEach((go) => go()); };
  const guard = async (route) => {
    const r = route.request();
    if (net.mode === "down") return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    if (net.mode === "slow" && r.method() === "GET" && r.url().includes("/api/val/cart")) await new Promise((go) => net.held.push(go));
    if (r.method() === "PUT" && net.loseReplies > 0) { net.loseReplies--; await route.fetch().catch(() => {}); return route.fulfill({ status: 502, contentType: "application/json", body: "{}" }).catch(() => {}); }
    return route.continue().catch(() => {});
  };
  await ctx.route("**/api/val/cart?*", guard);
  await ctx.route("**/api/val/guests**", guard);
  await ctx.route("**/api/account/**", guard);
  const tab = async (path = "/shop") => {
    const p = await ctx.newPage();
    p.setDefaultTimeout(15000);
    // (what WebKit says of a request that a new page cut short isn't an error of ours)
    p.on("pageerror", (e) => /due to access control checks|^Load failed$/.test(e.message) || ok(false, `page error: ${e.message}`));
    await p.goto(U + path, { waitUntil: "load" });
    await sleep(800);
    return p;
  };
  const byTeam = async (op, id, qty = 1) => {
    if (as === "member") return fetch(`${B}/admin/cart`, { method: "POST", headers: team, body: JSON.stringify({ member: who.id, op, id, qty }) }).then((r) => ok(r.ok, `(the team: ${op} ${id})`));
    const { code } = await fetch(`${A}/cart/code${q}`, { method: "POST", headers }).then((r) => r.json());
    return fetch(`${B}/admin/guests/${code}/cart`, { method: "POST", headers: team, body: JSON.stringify({ op, id, qty }) }).then((r) => ok(r.ok, `(the team: ${op} ${id})`));
  };
  return { who, ctx, tab, set, net, server, save, byTeam, close: () => Promise.race([ctx.close(), sleep(4000)]) };
}
/** Sends a held request on to the site and gives its answer. The test tool leaves a Secure cookie off on http://localhost. */
const relay = async (ctx, route) => route.fetch({ headers: { ...route.request().headers(), cookie: (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ") } });
const bag = (p) => p.evaluate(() => JSON.parse(sessionStorage.getItem("club-cart") ?? "[]")).then(text);
/** Adds the product whose page this is. */
const add = async (p) => {
  const was = await bag(p), open = p.getByRole("dialog", { name: "Cart" });
  if (await open.isVisible()) { await p.keyboard.press("Escape"); await open.waitFor({ state: "detached" }); }
  await p.getByRole("button", { name: "Add to cart" }).first().click();
  ok(await until(async () => (await bag(p)) !== was), `(added on the page: ${await bag(p)})`);
};
/** The page and the saved cart both end up like this, and stay so. */
const ends = async (n, p, s, o) => {
  const w = want(o), both = async () => (await s.server()) === w && (await bag(p)) === w;
  await until(both);
  await sleep(3000);
  ok(await both(), `${n}: ${w}${(await both()) ? "" : ` (saved ${await s.server()}; page ${await bag(p)})`}`);
};
const signIn = async (p, who) => {
  await p.goto(`${U}/signin?next=/shop`, { waitUntil: "load" });
  await sleep(800);
  await p.fill("#username", who.username);
  await p.fill("#password", PASSWORD);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForURL((u) => u.pathname === "/shop");
};

const cases = [];
for (const as of ["member", "guest"]) {
  const saved = { [X]: 1, [Y]: 2 };
  const on = (n, fn) => cases.push([`${as}, ${n}`, fn]);
  on("slow first answer", async (n) => {
    const s = await shopper(as, saved); s.set("slow");
    const p = await s.tab(`/shop/${Y}`);
    await add(p);
    s.set("ok");
    await ends(`${n}: one more is one more`, p, s, { [X]: 1, [Y]: 3 });
    await p.reload({ waitUntil: "load" });
    await ends(`${n}: and after a reload`, p, s, { [X]: 1, [Y]: 3 });
    await s.close();
  });
  on("outage", async (n) => {
    const s = await shopper(as, saved); s.set("down");
    const p = await s.tab(`/shop/${Z}`);
    await add(p);
    await sleep(2500);
    s.set("ok");
    await ends(`${n}: the saved items are kept, the new one added`, p, s, { ...saved, [Z]: 1 });
    await s.close();
  });
  on("set and removed here", async (n) => {
    const s = await shopper(as, { [X]: 1, [Y]: 5 }); s.set("down");
    const p = await s.tab(`/shop/${Y}`);
    await add(p);
    const line = p.getByRole("dialog", { name: "Cart" });
    await line.getByRole("button", { name: "Increase quantity" }).first().click();
    ok((await until(async () => (await bag(p)) === want({ [Y]: 2 }))), `(set to 2 on the page)`);
    s.set("ok");
    await ends(`${n}: the quantity set here`, p, s, { [X]: 1, [Y]: 2 });
    s.set("down");
    const q = await s.tab(`/shop/${Y}`);
    await add(q);
    await q.getByRole("dialog", { name: "Cart" }).getByRole("button", { name: `Remove ${name(Y)}` }).click();
    s.set("ok");
    await ends(`${n}: removed here is removed, and nothing else`, q, s, { [X]: 1 });
    await s.close();
  });
  on("the team changes it during the outage", async (n) => {
    const s = await shopper(as, saved); s.set("down");
    const p = await s.tab(`/shop/${Z}`);
    await add(p);
    await s.byTeam("remove", X); await s.byTeam("set", Y, 5);
    s.set("ok");
    await ends(n, p, s, { [Y]: 5, [Z]: 1 });
    await s.close();
  });
  on("removed elsewhere", async (n) => {
    const s = await shopper(as, saved);
    const p = await s.tab(`/shop/${Z}`);
    ok(await until(async () => (await bag(p)) === want(saved)), `(the page has the saved cart)`);
    s.set("down");
    await s.byTeam("remove", X);
    await p.reload({ waitUntil: "load" });
    await sleep(800);
    await add(p);
    s.set("ok");
    await ends(`${n}: doesn't come back from this tab's old copy`, p, s, { [Y]: 2, [Z]: 1 });
    await s.close();
  });
  on("reloads and lost replies", async (n) => {
    const s = await shopper(as, saved); s.set("down");
    const p = await s.tab(`/shop/${Y}`);
    await add(p);
    for (let i = 0; i < 2; i++) { await p.reload({ waitUntil: "load" }); await sleep(600); }
    s.net.loseReplies = 2;
    s.set("ok");
    await until(async () => (await s.server()) === want({ [X]: 1, [Y]: 3 }));
    await p.reload({ waitUntil: "load" });
    await ends(`${n}: added once`, p, s, { [X]: 1, [Y]: 3 });
    await s.close();
  });
  on("reload as the answer arrives", async (n) => {
    const s = await shopper(as, saved); s.set("slow");
    const p = await s.tab(`/shop/${Y}`);
    await add(p);
    const got = p.waitForResponse((r) => r.url().includes("/api/val/cart?") && r.request().method() === "GET");
    s.set("ok");
    await got;
    await p.reload({ waitUntil: "load" });
    await ends(n, p, s, { [X]: 1, [Y]: 3 });
    await s.close();
  });
  on("two tabs", async (n) => {
    const s = await shopper(as, saved);
    const one = await s.tab(`/shop/${Z}`);
    ok(await until(async () => (await bag(one)) === want(saved)), `(the first tab has the saved cart)`);
    await one.getByRole("button", { name: "Open cart" }).first().click();
    s.set("slow"); // the second tab's first answer; the first tab's own changes still go out
    const two = await s.tab(`/shop/${Y}`);
    await add(two);
    await one.bringToFront();
    await one.getByRole("dialog", { name: "Cart" }).getByRole("button", { name: `Remove ${name(X)}` }).click();
    s.set("ok");
    await ends(`${n}: both tabs' changes are kept, and removed stays removed`, two, s, { [Y]: 3 });
    ok(await until(async () => (await bag(one)) === want({ [Y]: 3 })), `${n}: the first tab agrees (${await bag(one)})`);
    await s.close();
  });
}
cases.push(["joining, a guest's slow new tab", async (n) => {
  const s = await shopper("guest", { [X]: 1, [Y]: 2 }), m = await customer(A);
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...m.headers }, body: JSON.stringify({ lines: [{ id: Z, qty: 4 }] }) });
  const theirs = () => fetch(`${A}/cart`, { headers: m.headers }).then((r) => r.json()).then((d) => text(d.lines));
  s.set("slow");
  const p = await s.tab(`/shop/${Y}`);
  await add(p);
  s.net.loseReplies = 1;
  await signIn(p, m);
  s.set("ok");
  await ends(`${n}: the guest's cart, with what was added, joins the member's`, p, { server: theirs }, { [X]: 1, [Y]: 3, [Z]: 4 });
  await s.close();
}]);
cases.push(["joining, one more of what's saved", async (n) => {
  const s = await shopper("guest", { [Y]: 1 }), m = await customer(A);
  s.set("slow");
  const p = await s.tab(`/shop/${Y}`);
  await add(p); // the tab shows 1, the same as what's saved
  await signIn(p, m);
  s.set("ok");
  await ends(n, p, { server: () => fetch(`${A}/cart`, { headers: m.headers }).then((r) => r.json()).then((d) => text(d.lines)) }, { [Y]: 2 });
  await s.close();
}]);
for (const lost of [false, true]) cases.push([`signing in to an account with a saved cart${lost ? ", the first answer lost" : ""}`, async (n) => {
  const s = await shopper("guest", { [Z]: 1, [Y]: 1 }), m = await customer(A);
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...m.headers }, body: JSON.stringify({ lines: [{ id: X, qty: 2 }, { id: Y, qty: 1 }] }) });
  const theirs = () => fetch(`${A}/cart`, { headers: m.headers }).then((r) => r.json()).then((d) => text(d.lines));
  let losing = lost;
  await s.ctx.route("**/api/val/guests/join", async (r) => {
    if (!losing) return r.continue();
    losing = false;
    ok((await relay(s.ctx, r)).ok(), "(joined, and the tab doesn't know)");
    return r.fulfill({ status: 502, contentType: "application/json", body: "{}" });
  });
  const p = await s.tab("/shop");
  await until(async () => (await bag(p)) === want({ [Z]: 1, [Y]: 1 }));
  await signIn(p, m);
  await ends(`${n}: both carts, once`, p, { server: theirs }, { [X]: 2, [Y]: 2, [Z]: 1 });
  await p.reload({ waitUntil: "load" });
  await ends(`${n}: and after a reload`, p, { server: theirs }, { [X]: 2, [Y]: 2, [Z]: 1 });
  await s.close();
}]);
const cartOf = (m) => () => fetch(`${A}/cart`, { headers: m.headers }).then((r) => r.json()).then((d) => text(d.lines));
const withCart = async (o) => {
  const m = await customer(A);
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...m.headers }, body: JSON.stringify({ lines: Object.entries(o).map(([id, qty]) => ({ id, qty })) }) });
  return m;
};
cases.push(["a member's tab meets another tab's new, empty guest cart", async (n) => {
  const s = await shopper("member", { [Y]: 2 });
  const p = await s.tab("/shop");
  await until(async () => (await bag(p)) === want({ [Y]: 2 }));
  const other = await s.ctx.newPage();
  await s.ctx.route("**/nothing-here", (r) => r.fulfill({ contentType: "text/html", body: "<p>another tab" }));
  await other.goto(`${U}/nothing-here`);
  for (let i = 0; i < 3; i++) { // it doubled every time
    const { id } = await fetch(`${A}/guests`, { method: "POST" }).then((r) => r.json());
    await other.evaluate((g) => localStorage.setItem("club-guest", JSON.stringify({ id: g })), id);
    ok(await until(() => p.evaluate(() => !localStorage.getItem("club-guest"))), "(the tab took it in)");
  }
  await ends(`${n}: nothing is added`, p, s, { [Y]: 2 });
  await s.close();
}]);
cases.push(["adding while the join is on its way", async (n) => {
  for (const as of ["guest", "member"]) {
    const s = await shopper("guest", { [Y]: 1 }), m = await withCart({ [Y]: 2 });
    let go;
    const held = new Promise((r) => (go = r));
    await s.ctx.route("**/api/val/guests/join", async (r) => { const a = await relay(s.ctx, r); await held; await r.fulfill({ response: a }).catch(() => {}); });
    if (as === "member") await signInAs(s.ctx, U, m); // signed in already, with a guest cart still in the browser
    const p = await s.tab(`/shop/${Y}`);
    if (as === "guest") { await until(async () => (await bag(p)) === want({ [Y]: 1 })); await signIn(p, m); await p.goto(`${U}/shop/${Y}`, { waitUntil: "load" }); }
    await sleep(1500);
    await add(p);
    go();
    await ends(`${n} (${as === "guest" ? "a guest signing in" : "a new tab"}): 1 + 2 + 1`, p, { server: cartOf(m) }, { [Y]: 4 });
    await s.close();
  }
}]);
for (const late of [300, 800, 2000]) for (const had of [false, true]) cases.push([`one tab signs in, the other hears ${late} ms later, ${had ? "with a guest cart" : "with nothing yet"}`, async (n) => {
  const s = await shopper("guest", had ? { [Z]: 1 } : null), m = await withCart({ [Y]: 2 });
  if (!had) await s.ctx.addInitScript(() => { if (!sessionStorage.getItem("test-new")) { sessionStorage.setItem("test-new", "1"); localStorage.removeItem("club-guest"); } });
  const p = await s.tab(`/shop/${Z}`), q = await s.tab("/shop");
  if (had) await until(async () => (await bag(p)) === want({ [Z]: 1 }) && (await bag(q)) === want({ [Z]: 1 }));
  await p.route("**/api/account/me", async (r) => { await sleep(late); await r.fallback().catch(() => {}); });
  await q.goto(`${U}/signin?next=/shop`, { waitUntil: "load" });
  await sleep(800);
  await q.fill("#username", m.username);
  await q.fill("#password", PASSWORD);
  await q.getByRole("button", { name: "Sign in", exact: true }).click();
  await q.waitForURL((u) => u.pathname === "/shop");
  await p.getByRole("button", { name: "Add to cart" }).first().click();
  await sleep(late + 2500);
  await ends(`${n}: added once`, p, { server: cartOf(m) }, { [Y]: 2, [Z]: had ? 2 : 1 });
  ok(await until(async () => (await bag(q)) === want({ [Y]: 2, [Z]: had ? 2 : 1 })), `${n}: the other tab agrees (${await bag(q)})`);
  await s.close();
}]);
cases.push(["a guest's last change, its reply lost, joined by another tab", async (n) => {
  const s = await shopper("guest", { [X]: 1 }), m = await withCart({ [Y]: 2 });
  const p = await s.tab(`/shop/${Z}`), q = await s.tab("/shop");
  await until(async () => (await bag(p)) === want({ [X]: 1 }));
  await p.route("**/api/val/cart?*", async (r) => { if (r.request().method() === "PUT") await r.fetch().catch(() => {}); await r.fulfill({ status: 502, contentType: "application/json", body: "{}" }).catch(() => {}); });
  await add(p);
  ok(await until(async () => (await s.server()) === want({ [X]: 1, [Z]: 1 })), "(it arrived, and the tab doesn't know)");
  await signIn(q, m);
  await sleep(2000);
  await p.unroute("**/api/val/cart?*");
  await ends(`${n}: once`, p, { server: cartOf(m) }, { [X]: 1, [Y]: 2, [Z]: 1 });
  await s.close();
}]);
cases.push(["a guest tab reopened after joining and signing out in another", async (n) => {
  const s = await shopper("guest", { [X]: 1 }), m = await customer(A);
  const old = await s.tab("/shop");
  ok(await until(async () => (await bag(old)) === want({ [X]: 1 })), `(the guest's cart)`);
  await old.goto("about:blank");
  const p = await s.tab("/shop");
  await signIn(p, m);
  await ends(`${n}: joined`, p, { server: () => fetch(`${A}/cart`, { headers: m.headers }).then((r) => r.json()).then((d) => text(d.lines)) }, { [X]: 1 });
  await p.locator("#account-button").click();
  await p.getByRole("button", { name: "Sign out" }).click();
  await until(async () => (await bag(p)) === "nothing");
  await old.goBack({ waitUntil: "load" });
  await sleep(3000);
  ok((await bag(old)) === "nothing" && !(await old.evaluate(() => localStorage.getItem("club-guest"))), `${n}: it's empty (${await bag(old)})`);
  await s.close();
}]);
cases.push(["signed out, then adding before the next person signs in", async (n) => {
  const s = await shopper("member", { [X]: 1 }), riley = await customer(A, { first: "Riley" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...riley.headers }, body: JSON.stringify({ lines: [{ id: Z, qty: 2 }] }) });
  const p = await s.tab(`/shop/${Y}`);
  await until(async () => (await bag(p)) === want({ [X]: 1 }));
  await p.locator("#account-button").click();
  await p.getByRole("button", { name: "Sign out" }).click();
  await until(async () => (await bag(p)) === "nothing");
  await s.ctx.route("**/api/val/guests", (r) => r.abort()); // no guest cart can be made
  await p.goto(`${U}/shop/${Y}`, { waitUntil: "load" });
  await sleep(800);
  await add(p);
  await signIn(p, riley);
  await ends(n, p, { server: () => fetch(`${A}/cart`, { headers: riley.headers }).then((r) => r.json()).then((d) => text(d.lines)) }, { [Y]: 1, [Z]: 2 });
  await s.close();
}]);
cases.push(["someone else, live", async (n) => {
  const s = await shopper("member", { [X]: 1 }), riley = await customer(A, { first: "Riley" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...riley.headers }, body: JSON.stringify({ lines: [{ id: Z, qty: 2 }] }) });
  const theirs = () => fetch(`${A}/cart`, { headers: riley.headers }).then((r) => r.json()).then((d) => text(d.lines));
  const p = await s.tab("/shop");
  ok(await until(async () => (await bag(p)) === want({ [X]: 1 })), `(their own cart)`);
  await p.locator("#account-button").click();
  await p.getByRole("button", { name: "Sign out" }).click();
  ok(await until(async () => (await bag(p)) === "nothing"), `${n}: signed out, the bag is empty`);
  await signIn(p, riley);
  await ends(`${n}: the next person sees only their own`, p, { server: theirs }, { [Z]: 2 });
  const { token } = await fetch(`${A}/account/login`, { method: "POST", headers: json, body: JSON.stringify({ username: s.who.username, password: PASSWORD }) }).then((r) => r.json());
  const first = await fetch(`${A}/cart`, { headers: { "x-member-session": token } }).then((r) => r.json());
  ok(text(first.lines) === want({ [X]: 1 }), `${n}: and the first person's is as they left it`);
  await s.close();
}]);
for (const met of [true, false]) cases.push([`someone else after a reload, ${met ? "the cart was loaded" : "it never was"}`, async (n) => {
  const s = await shopper("member", { [X]: 1 }), riley = await customer(A, { first: "Riley" });
  await fetch(`${A}/cart`, { method: "PUT", headers: { ...json, ...riley.headers }, body: JSON.stringify({ lines: [{ id: Z, qty: 2 }] }) });
  const theirs = () => fetch(`${A}/cart`, { headers: riley.headers }).then((r) => r.json()).then((d) => text(d.lines));
  if (!met) s.set("slow"); // who they are is known; what's in their cart isn't
  const p = await s.tab(`/shop/${Y}`);
  if (met) await until(async () => (await bag(p)) === want({ [X]: 1 }));
  s.net.mode = met ? "down" : "slow";
  await add(p);
  await p.goto("about:blank");
  await s.ctx.clearCookies();
  await signInAs(s.ctx, U, riley);
  s.set("ok");
  await p.goBack({ waitUntil: "load" });
  await ends(`${n}: only their own`, p, { server: theirs }, { [Z]: 2 });
  // their own last change may still have been saved as they left
  const left = await s.server();
  ok([want({ [X]: 1 }), met && want({ [X]: 1, [Y]: 1 })].includes(left), `${n}: the first person's has nothing of the other's (${left})`);
  await p.goto("about:blank");
  await s.ctx.clearCookies();
  await p.goto(`${U}/shop`, { waitUntil: "load" });
  await sleep(2500);
  ok((await bag(p)) === "nothing" && !(await p.evaluate(() => localStorage.getItem("club-guest"))), `${n}: then nobody signed in, nothing in the bag, no guest cart made (${await bag(p)})`);
  await s.close();
}]);

const jobs = cases.filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY));
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift()); ) await j[1](j[0]).catch((e) => ok(false, `${j[0]}: ${e.message.split("\n")[0]}`)); }));
await Promise.race([b.close(), sleep(5000)]);
process.exit();
