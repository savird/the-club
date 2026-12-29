// Usernames and passwords, in a real browser: a customer signs up, signs out and back in, and gets their own cart
// and profile; then staff add a driver, who can be assigned, and loses access when disabled or given a new password.
// Needs a dry-run backend with VAL_OWNER_PHONES=+16025550107, like test-delivery.mjs. With STORE set to the
// address of the throwaway Postgres behind it (postgresql://...), it also reads the saved rows.  node scripts/test-accounts.mjs [screenshot folder]
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { signIn as teamSignIn } from "./admin-sign-in.mjs";
import { customer, lastCode, newPhone, newUsername, PASSWORD } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3150", A = process.env.AGENT ?? "http://127.0.0.1:8150", OUT = process.argv[2], STORE = process.env.STORE;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const sees = (l) => l.first().waitFor().then(() => true, () => false);
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const row = (sql, ...args) => execFileSync("psql", [STORE, "-qAtX", ...args.flatMap((a, i) => ["-v", `a${i}=${a}`])], { input: sql, encoding: "utf8" }).trimEnd();
const saved = (key) => row("select value from val.kv where key = :'a0'", key);
const b = await chromium.launch({ channel: "chrome" });
const open = async (viewport = { width: 1280, height: 900 }) => {
  const p = await (await b.newContext({ viewport })).newPage();
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  // the test backend has no number to text
  await p.route("**/api/val/sms/info", (r) => r.fulfill({ json: { texting: true, nora_number: "+18085550100" } }));
  return p;
};
const go = async (p, path, field) => { // ready once the page answers to typing
  await p.goto(U + path, { waitUntil: "load" });
  const el = p.locator(field).first(); await el.waitFor();
  await until(() => el.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))));
};
const shot = (p, n) => OUT && p.screenshot({ path: `${OUT}/accounts-${n}.png`, fullPage: true });
const error = (p, id) => p.locator(`#${id}-error`).innerText({ timeout: 5000 }).catch(() => "");
const next = (p) => p.getByRole("button", { name: "Continue", exact: true }).click();

async function join(p, first, username, mobile) {
  await go(p, "/join?nogate", "#name");
  await p.fill("#name", `${first} Tester`); await p.fill("#email", `${first.toLowerCase()}@example.com`); await p.fill("#mobile", mobile);
  await p.fill("#username", username); await p.fill("#password", PASSWORD); await p.fill("#confirm", PASSWORD);
}
async function finish(p) {
  await next(p);
  await p.getByLabel("Date of birth", { exact: true }).fill("01/01/1990");
  await p.getByRole("button", { name: /sample ID/ }).click();
  await p.getByText("ID verified").waitFor();
  await next(p);
  ok((await p.getByRole("link", { name: /^Text Val: opens Messages/ }).getAttribute("href").catch(() => "")) === "sms:+18085550100?&body=Hi%20Val", "the code to text Val has her name, on /join opened directly");
  await p.getByRole("button", { name: /Start membership/ }).click();
  await until(async () => (await p.context().cookies()).some((c) => c.name === "val_member"));
}
const cart = (p) => p.evaluate(() => fetch("/api/val/cart", { cache: "no-store" }).then((r) => r.json())).then((d) => (d.lines ?? []).map((l) => `${l.id}x${l.qty}`).join());
const me = (p) => p.evaluate(() => fetch("/api/account/me", { cache: "no-store" }).then((r) => r.json())).then((d) => d.account);

async function customers() {
  const p = await open(), username = newUsername("Dana"), mobile = newPhone();
  await join(p, "Dana", username, mobile);
  const type = (id) => p.locator(`#${id}`).getAttribute("type");
  ok((await type("password")) === "password" && (await type("confirm")) === "password", "both passwords start hidden");
  await p.getByRole("button", { name: "Show password", exact: true }).click();
  ok((await type("password")) === "text" && (await type("confirm")) === "password", "each eye shows its own box");
  await p.getByRole("button", { name: "Hide password", exact: true }).click();
  ok((await type("password")) === "password", "and hides it again");
  await p.fill("#confirm", "something-else-9"); await next(p);
  ok(/don.t match/.test(await error(p, "confirm")), "passwords that don't match are refused beside the box");
  await p.fill("#password", "password1"); await p.fill("#confirm", "password1"); await next(p);
  ok((await error(p, "password")).length > 5, `a weak password is refused: ${await error(p, "password")}`);
  await shot(p, "join-errors");
  await p.fill("#password", PASSWORD); await p.fill("#confirm", PASSWORD);
  await finish(p);
  const mine = await me(p);
  ok(mine.username === username && mine.first === "Dana", "the account is theirs");
  if (STORE) {
    const login = JSON.parse(saved(`club:account-login:${username}`)), acct = saved(`club:account:${login.id}`);
    ok(login.id === mine.id && login.hash.startsWith("scrypt$") && !(login.hash + acct).includes(PASSWORD) && !acct.includes("scrypt"), `saved in the database, only as a hash: ${login.hash.slice(0, 24)}…`);
  }
  await go(p, "/shop/edb-003?nogate", "button:has-text('Add to cart')");
  await p.getByRole("button", { name: "Add to cart" }).first().click();
  ok(await until(async () => (await cart(p)) === "edb-003x1"), "their cart is saved to the account");
  await go(p, "/shop", "header [aria-haspopup]");
  await p.locator("header [aria-haspopup]").first().click();
  await p.getByRole("button", { name: "Sign out" }).click();
  ok(await until(async () => (await me(p)) === null), "signed out");

  const q = await open({ width: 390, height: 844 });
  await go(q, "/signin?nogate", "#username");
  await q.fill("#username", username); await q.fill("#password", "wrong-guess-1");
  await q.getByRole("button", { name: "Show password", exact: true }).click();
  await q.getByRole("button", { name: "Sign in", exact: true }).click();
  ok(/don.t match/.test(await error(q, "password")), "sign-in: a wrong password is refused, and the eye works");
  await shot(q, "signin-error");
  await q.fill("#username", username.toUpperCase()); await q.fill("#password", PASSWORD);
  await q.getByRole("button", { name: "Sign in", exact: true }).click();
  ok(!!mine.id && await until(async () => (await me(q))?.id === mine.id), "back in on another device, whatever the capitals");
  ok(await until(async () => (await cart(q)) === "edb-003x1"), "with the same cart and profile");

  const r = await open();
  await join(r, "Eli", username.toUpperCase(), newPhone()); await next(r);
  ok(/taken/.test(await error(r, "username")), "someone else can't take the username in capitals");
  await r.fill("#username", newUsername("Eli")); await finish(r);
  const other = await me(r);
  ok(other.first === "Eli" && other.id !== mine.id && (await cart(r)) === "", "the second customer has their own profile and an empty cart");
  return p;
}

async function drivers() {
  const t = await open();
  await go(t, "/admin/drivers?nogate", "#a-phone");
  await teamSignIn(t, A, "6025550107");
  await t.getByRole("heading", { level: 1, name: "Drivers" }).waitFor();
  const username = newUsername("Rosa");
  const add = async (name, user, password) => { await t.fill("#d-new-name", name); await t.fill("#d-new-username", user); await t.fill("#d-new-password", password); await t.fill("#d-new-vehicle", "Blue Honda Fit"); await t.fill("#d-new-plate", "ABC123"); await t.getByRole("button", { name: "Add driver" }).click(); };
  await add("Rosa Lindqvist", username, "weak");
  ok((await error(t, "d-new-password")).length > 5, "admin: a weak driver password is refused beside the box");
  await add("Rosa Lindqvist", username, PASSWORD);
  const line = t.locator(`[data-driver="${username}"]`);
  ok(await sees(line), "admin: the driver is on the list");
  await t.getByText("can sign in to Val Driver now").waitFor();
  await add("Someone Else", username.toUpperCase(), PASSWORD);
  ok(/has that username/.test(await error(t, "d-new-username")), "admin: a taken username is refused");
  await shot(t, "admin-drivers");
  const login = (password) => fetch(`${U}/api/driver/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
  const enter = async (password) => (await login(password)).headers.get("set-cookie")?.split(";")[0];
  const roster = (cookie) => fetch(`${U}/api/driver/roster`, { headers: { cookie } });
  let cookie = await enter(PASSWORD);
  const list = await roster(cookie).then((r) => r.json());
  ok(list.drivers.length === 1 && list.drivers[0].name === "Rosa Lindqvist", "driver: signs in and sees only themselves");
  const id = list.drivers[0].id;
  if (STORE) { const kept = saved("club:drivers"); ok(kept.includes("scrypt$") && !kept.includes(PASSWORD), "driver: saved only as a hash"); }
  const over = () => t.evaluate(() => fetch("/api/admin/overview", { cache: "no-store" }).then((r) => r.json()));
  ok((await over()).drivers.some((d) => d.id === id) && !JSON.stringify(await over()).includes("scrypt"), "admin: they can be assigned, and no hash is sent");
  await line.getByRole("button", { name: /^Edit/ }).click();
  await t.fill(`#d-${id}-vehicle`, "Red Kia Soul"); await t.getByRole("button", { name: "Save", exact: true }).click();
  ok(await sees(line.getByText("Red Kia Soul")), "admin: details can be changed");
  await line.getByRole("button", { name: /^Set password/ }).click();
  await t.fill("#d-password", "amber-harbor-19"); await t.getByRole("button", { name: "Save password" }).click();
  ok(await sees(t.getByText("has a new password")), "admin: a new password is set");
  ok((await roster(cookie)).status === 401 && (await login(PASSWORD)).status === 401, "driver: signed out at once, and the old password is dead");
  cookie = await enter("amber-harbor-19");
  ok((await roster(cookie)).status === 200, "driver: the new one works");
  await line.getByRole("button", { name: /^Disable/ }).click();
  ok(await sees(line.getByText("Disabled", { exact: true })), "admin: disabled");
  ok((await roster(cookie)).status === 401 && (await login("amber-harbor-19")).status === 401, "driver: out at once, and can't sign in");
  ok(!(await over()).drivers.some((d) => d.id === id), "admin: no longer offered for deliveries");
  await line.getByRole("button", { name: /^Delete/ }).click(); await line.getByRole("button", { name: "Delete driver" }).click();
  ok(await until(async () => !(await line.count())), "admin: deleted");
  return cookie;
}

async function strangers(p) {
  const cookie = (await p.context().cookies()).filter((c) => c.name.startsWith("val_")).map((c) => c.value)[0] ?? "none";
  for (const path of ["/admin", "/admin/drivers", "/admin/clients"]) {
    const html = await fetch(U + path, { headers: { cookie: `val_member=${cookie}; val_driver=${cookie}; val_admin=${cookie}` } }).then((r) => r.text());
    ok(html.includes("a-phone") && !/Who can sign in to the Val Driver app/.test(html), `${path}: a customer gets the team sign-in, not the page`);
  }
  for (const [path, method] of [["/api/admin/overview", "GET"], ["/api/admin/drivers", "GET"], ["/api/admin/drivers", "POST"]])
    ok((await fetch(U + path, { method, headers: { cookie: `val_admin=${cookie}`, "Content-Type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) })).status === 401, `${method} ${path}: refused`);
  const tries = [], guess = newUsername("guess");
  for (let i = 0; i < 9; i++) tries.push((await fetch(`${U}/api/account/login`, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": "10.7.7.7" }, body: JSON.stringify({ username: guess, password: `wrong-${i}` }) })).status);
  ok(tries[0] === 401 && tries.at(-1) === 429, `sign-in is limited: ${tries.join(" ")}`);
}
const run = (f, ...a) => f(...a).catch((e) => ok(false, `${f.name}: ${e.message.split("\n").slice(0, 8).join(" ").slice(0, 700)}`));
/** A code texted to the account's number sets a new password; an account from before passwords picks a username there. */
async function forgotten() {
  const c = await customer(A, { first: "Gus", address: null });
  const old = !!STORE; // make them like a customer from before passwords: a number, and no username or password
  if (old) {
    row("delete from val.kv where key = :'a0'", `club:account-login:${c.username}`);
    const acct = JSON.parse(saved(`club:account:${c.id}`));
    delete acct.username; delete acct.login_v;
    row("update val.kv set value = :'a1' where key = :'a0'", `club:account:${c.id}`, JSON.stringify(acct));
  }
  const p = await open({ width: 390, height: 844 });
  await go(p, "/signin?nogate", "#username");
  await p.getByRole("button", { name: /Forgot your password/ }).click();
  await p.fill("#reset-phone", c.phone); await p.getByRole("button", { name: "Text me a code" }).click();
  await p.locator("#reset-code").waitFor();
  await p.fill("#reset-code", "000000"); await p.getByRole("button", { name: "Continue" }).click();
  ok((await error(p, "reset-code")).length > 5, "reset: a wrong code is refused");
  await p.fill("#reset-code", await lastCode(A, c.phone)); await p.getByRole("button", { name: "Continue" }).click();
  await p.locator("#reset-password").waitFor();
  const username = old ? newUsername("Gus") : c.username;
  if (old) await p.fill("#reset-username", username);
  await p.fill("#reset-password", "amber-harbor-19"); await p.fill("#reset-confirm", "amber-harbor-18");
  await p.getByRole("button", { name: "Save and sign in" }).click();
  ok(/don.t match/.test(await error(p, "reset-confirm")), "reset: the two passwords must match");
  await shot(p, "reset");
  await p.fill("#reset-confirm", "amber-harbor-19"); await p.getByRole("button", { name: "Save and sign in" }).click();
  ok(await until(async () => (await me(p))?.id === c.id), old ? "reset: a customer from before passwords gets into the same account" : "reset: they're back in");
  const r = await fetch(`${U}/api/account/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "amber-harbor-19" }) });
  ok(r.status === 200, "reset: and the new password signs them in");
}
const signedIn = async () => { const p = await open(); await join(p, "Fay", newUsername("Fay"), newPhone()); await finish(p); return p; };
await Promise.all([run(customers), run(drivers), run(forgotten), run(async () => strangers(await signedIn()))]);
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
