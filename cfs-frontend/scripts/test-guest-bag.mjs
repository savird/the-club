// A guest's bag on the server: the team can change it live, and it goes with them when they sign in.
// Same throwaway setup as test-bag-remove.mjs.
import { chromium } from "playwright";
import { codeOf } from "./cart-code.mjs";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, PASSWORD } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3203";
const A = process.env.AGENT ?? "http://127.0.0.1:8203";
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const members = await Promise.all(["Ana", "Ben", "Cam"].map((first) => customer(A, { first })));
const admin = await adminHeader(A);
const post = (u, b, method = "POST", as) => fetch(`${A}${u}`, { method, headers: { "Content-Type": "application/json", ...as?.headers, ...(u.startsWith("/admin") ? admin : {}) }, body: JSON.stringify(b) });
const cart = async (q) => { const r = await (typeof q === "string" ? fetch(`${A}/cart?${q}`) : fetch(`${A}/cart`, { headers: q.headers })); return r.ok ? (await r.json()).lines.map((l) => `${l.id}x${l.qty}`).sort().join() : r.status; };
const [X, Y, Z] = ["edb-003", "flw-001", "vap-003"];
const line = (...ids) => ids.map((id) => ({ id, qty: 1 }));

const b = await chromium.launch({ channel: "chrome" });
const open = async (init) => {
  const ctx = await b.newContext({ viewport: process.env.SIZE === "computer" ? { width: 1440, height: 1000 } : { width: 390, height: 844 } });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  return p;
};
const guestOf = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("club-guest")));
const hydrated = (l) => until(() => l.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))));
const addTo = async (p) => { const btn = p.getByRole("button", { name: "Add to cart" }).first(); await hydrated(btn); await btn.click(); };

// A guest whose server cart is gone keeps what's on their screen.
async function expired() {
  const p = await open(() => { if (!localStorage.getItem("club-guest")) localStorage.setItem("club-guest", JSON.stringify({ id: "g_" + "0".repeat(32) })); });
  await p.goto(`${U}/shop/${X}?nogate`, { waitUntil: "domcontentloaded" });
  await addTo(p);
  ok(await until(async () => { const n = await guestOf(p); return n && !/^g_0+$/.test(n.id) && (await cart(`guest=${n.id}`)) === `${X}x1`; }), "an expired guest cart is replaced, items kept");
}

async function shopping() {
const p = await open();
const guest = () => guestOf(p);
const addX = () => addTo(p);
const count = async (n) => (await p.locator("#cart-button").getAttribute("aria-label")).includes(`, ${n} item`);
const go = (path) => p.goto(`${U}${path}`, { waitUntil: "domcontentloaded" });
const signIn = async (m) => {
  await p.fill("#username", m.username);
  await p.fill("#password", PASSWORD);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
};
for (const m of members) await post("/cart", { lines: line(Z) }, "PUT", m); // nobody's cart may change by accident
await go(`/shop/${X}?nogate`);
await p.waitForTimeout(1500);
ok(!(await guest()), "no server cart until something is in the bag");
await addX();
ok(await until(async () => !!(await guest())), "adding an item starts one");
let g = await guest();
const code = await codeOf(A, g.id);
ok(await until(async () => (await cart(`guest=${g.id}`)) === `${X}x1`), "the item reaches the server");
await post(`/admin/guests/${code}/cart`, { op: "add", id: Y });
ok(await until(() => count(2)), "an item the team adds shows up");
await p.getByRole("button", { name: /^Remove / }).first().click();
ok(await until(async () => (await cart(`guest=${g.id}`)) === `${Y}x1`), "the guest's removal reaches the server");
await p.reload({ waitUntil: "domcontentloaded" });
ok(await until(() => count(1)), "still gone after a reload");
ok((await Promise.all(members.map((m) => cart(m)))).every((c) => c === `${Z}x1`), "no member's cart was touched");

// signing in: the guest cart comes along, with a team edit the page hasn't seen yet
await go("/signin?next=/shop");
await hydrated(p.locator("#username"));
await p.route("**/api/val/cart**", (r) => (r.request().url().includes("guest=") && r.request().method() === "GET" ? r.abort() : r.continue()));
await post(`/admin/guests/${code}/cart`, { op: "add", id: X, qty: 2 });
await signIn(members[1]);
ok(await until(async () => (await cart(members[1])) .split(",").sort().join() === [`${X}x2`, `${Y}x1`, `${Z}x1`].sort().join()), "signing in adds the guest cart, team edits included, to the saved one");
ok(await until(async () => !(await guest())), "the guest is forgotten");
await p.unroute("**/api/val/cart**");
ok(await until(async () => (await p.locator("#cart-button").count()) && count(4)), "the page shows it");
await post(`/admin/guests/${code}/cart`, { op: "remove", id: Y });
ok(await until(() => count(3)), "the team, still on the call, keeps editing the right cart");

}
await Promise.all([shopping(), expired()].map((r) => r.catch((e) => ok(false, e.message.split("\n")[0]))));
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
