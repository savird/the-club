// The team's side of a call, on a phone and a computer: going on by text, who the call rings, handing off,
// adding to the caller's cart by text and on the dashboard, a missed caller's number, and signup help.
// Start the backend with tests/browser_server.py, which has made-up settings and a stand-in phone service (nobody is rung or texted):
//   SITE=http://localhost:3210 AGENT=http://127.0.0.1:8210 PHONE=http://127.0.0.1:8899 [SHOTS=dir] [ONLY=phone|computer] node scripts/test-support.mjs
import { chromium } from "playwright";
import { signIn } from "./admin-sign-in.mjs";
import { codeOf } from "./cart-code.mjs";

const U = process.env.SITE ?? "http://localhost:3210";
const A = process.env.AGENT ?? "http://127.0.0.1:8210";
const P = process.env.PHONE ?? "http://127.0.0.1:8899";
const shots = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const soon = (p) => Promise.race([p, sleep(5000)]); // Chrome can hang while closing
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(150); } return false; };
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

const sms = await fetch(`${A}/sms/status`).then((r) => r.json());
if (!sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
if (!sms.active) await post(`${A}/sms/start`, {});
const behave = (b) => fetch(`${P}/behave`, { method: "POST", body: JSON.stringify(b) });
const outbox = async (to) => (await fetch(`${A}/sms/status`).then((r) => r.json())).outbox.filter((m) => m.to === to).map((m) => m.text);
const ALEX = "+16025550111", SAM = "+16025550112", PIN = "407193";
/** A text from a staff member, and what comes back. */
const text = async (from, msg) => {
  const n = (await outbox(from)).length;
  await post(`${A}/sms/inject`, { handle: from, text: msg });
  await until(async () => (await outbox(from)).length > n);
  return (await outbox(from)).slice(n).join("\n");
};
const { catalog } = await fetch(`${A}/data`).then((r) => r.json());
const name = (id) => catalog.find((p) => p.id === id).name;
const [Y, Z] = ["flw-001", "vap-003"];
const cart = (id) => fetch(`${A}/cart?guest=${id}`).then((r) => r.json()).then((d) => d.lines.map((l) => `${l.id}x${l.qty}`).sort().join());

const SIZES = { phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, computer: { viewport: { width: 1440, height: 1000 } } };
const OWNER = { phone: "6025550105", computer: "6025550106" };
const b = await chromium.launch({ channel: "chrome" });
let n = Date.now() % 80;

for (const [size, opts] of Object.entries(SIZES).filter(([s]) => !process.env.ONLY || s === process.env.ONLY)) {
  await behave({});
  const t = await (await b.newContext(opts)).newPage();
  t.setDefaultTimeout(15_000);
  await t.goto(`${U}/admin/calls?nogate`, { waitUntil: "domcontentloaded" });
  await signIn(t, A, OWNER[size]);
  await t.evaluate((people) => Promise.all(people.map(([phone, name]) => fetch("/api/admin/team", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, name, role: "staff" }) }))), [[ALEX, "Alex"]]);
  await t.evaluate((p) => fetch("/api/admin/team", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: p, name: "Sam", role: "staff" }) }), SAM);
  await t.evaluate(() => Promise.all(["6025550111", "6025550112"].map((off) => fetch("/api/admin/shift", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ off }) }))));

  // each sets their own PIN on the dashboard; "admin" by text asks for it
  await Promise.all([ALEX, SAM].map(async (who) => {
    const ctx = await b.newContext(opts), p = await ctx.newPage();
    await p.goto(`${U}/admin/calls?nogate`, { waitUntil: "domcontentloaded" });
    await signIn(p, A, who.slice(2));
    ok(await p.evaluate((pin) => fetch("/api/admin/pin", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) }).then((r) => r.ok), PIN), `${size}: ${who} set a PIN`);
    await soon(ctx.close());
  }));

  const g = await post(`${U}/api/val/guests`, {}), other = await post(`${U}/api/val/guests`, {});
  g.code = await codeOf(A, g.id);
  const ring = async () => {
    const num = `60255502${String(10 + (n++ % 90)).padStart(2, "0")}`;
    const r = await fetch(`${U}/api/call-rep`, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": `10.1.${n}.${size.length}` }, body: JSON.stringify({ phone: num, guest: g.id }) }).then((x) => x.json());
    await until(async () => (await fetch(`${U}/api/call-rep?call=${r.call}`).then((x) => x.json())).done);
    return { num, status: (await fetch(`${U}/api/call-rep?call=${r.call}`).then((x) => x.json())).status, rang: (await fetch(`${P}/calls`).then((x) => x.json())).filter((c) => c.to === `+1${num}`).at(-1)?.rang.slice(1).join() };
  };

  // on by text
  await text(ALEX, "admin");
  await text(ALEX, PIN);
  const said = await text(ALEX, "I’m working");
  ok(/Support calls ring this phone/.test(said), `${size}: the text is confirmed to them`);
  const row = (p) => t.locator(`[data-on-support="${p.slice(2)}"]`);
  ok(await until(() => row(ALEX).isVisible()), `${size}: the dashboard shows Alex on support`);
  let c = await ring();
  ok(c.rang === ALEX && c.status === "connected", `${size}: a call rings Alex (${c.rang}, ${c.status})`);

  // hand off on the dashboard
  await row(ALEX).getByLabel("Who takes over from Alex").selectOption({ label: "Sam" });
  ok(await until(async () => (await row(SAM).isVisible()) && !(await row(ALEX).isVisible())), `${size}: handed off to Sam on the dashboard`);
  ok(/put you on support/.test((await outbox(SAM)).at(-1) ?? ""), `${size}: Sam is told by text`);
  c = await ring();
  ok(c.rang === SAM && c.status === "connected", `${size}: calls ring Sam now, not Alex (${c.rang})`);

  // the caller's cart, by text and on the dashboard
  await text(SAM, "admin");
  await text(SAM, PIN);
  const added = await text(SAM, `add 2 ${name(Y)} to ${g.code}`);
  ok(added.includes(`Added 2 x ${name(Y)}`), `${size}: added by text`);
  await t.fill("#guest-code", g.code);
  await t.getByRole("button", { name: "Open this cart" }).click();
  const open = t.locator(`[data-guest-cart="${g.code}"]`);
  ok(await until(async () => (await open.innerText()).includes(name(Y)) && /2 items/.test(await open.innerText())), `${size}: the dashboard shows what was added by text`);
  await t.fill("#add-product", name(Z));
  await t.locator("li", { hasText: name(Z) }).getByRole("button", { name: "Add" }).first().click();
  ok(await until(async () => (await cart(g.id)) === [`${Y}x2`, `${Z}x1`].sort().join()), `${size}: the guest's own cart has both`);
  ok((await text(SAM, `cart ${g.code}`)).includes(name(Z)), `${size}: and texting shows what was added on the dashboard`);
  ok((await cart(other.id)) === "", `${size}: another guest's cart didn't change`);

  // signup help: three details, and no way to type anything secret
  const labels = await open.locator("form label").allInnerTexts();
  ok(labels.length > 0 && !labels.some((l) => /password|card|bank|account|routing|birth/i.test(l)), `${size}: staff see only ${labels.join(", ")}`);
  await t.fill("#su-name", "Dana Test");
  await t.fill("#su-email", "dana@example.com");
  await t.fill("#su-mobile", "602 555 0140");
  await t.getByRole("button", { name: "Send to their screen" }).click();
  ok(await until(async () => (await post(`${U}/api/val/guests/details`, { guest: g.id })).details?.email === "dana@example.com"), `${size}: their details reach the guest's page`);
  const refused = await t.evaluate((code) => fetch(`/api/admin/guests/${code}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "x" }) }).then((r) => r.status), g.code);
  ok(refused === 422, `${size}: a password sent anyway is refused`);

  // nobody takes it: Sam gets the number
  await behave({ rep: "voicemail" });
  c = await ring();
  ok(c.status === "missed", `${size}: a missed call`);
  const pretty = `(${c.num.slice(0, 3)}) ${c.num.slice(3, 6)}-${c.num.slice(6)}`;
  ok(await until(async () => (await outbox(SAM)).some((m) => m.includes(pretty) && /Call back needed/.test(m))), `${size}: their number is texted to Sam`);
  ok(await until(async () => /texted to Sam/.test(await t.locator("li", { hasText: `+1${c.num}` }).filter({ hasText: "Mark handled" }).first().innerText())), `${size}: and is in the queue on the dashboard`);
  ok((await t.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${size}: nothing runs off the screen`);
  if (shots) { await t.screenshot({ path: `${shots}/support-${size}.png`, fullPage: true }); }

  // off
  await row(SAM).getByRole("button", { name: "Take off" }).click();
  ok(await until(async () => (await row(SAM).count()) === 0), `${size}: Sam is off`);
  await behave({});
  c = await ring();
  ok(c.rang === "+16025550199", `${size}: with nobody on, the usual support number rings (${c.rang})`);

  // the usual number off, and a number that only takes calls
  await t.locator("[data-usual]").getByRole("button", { name: "Take off" }).click();
  ok(await until(() => t.getByText("Nobody is on. Callers are told we’ll call them back.").isVisible()), `${size}: the usual number can be turned off`);
  await t.fill("#ct-name", "Robin");
  await t.fill("#ct-phone", "602 555 0177");
  await t.getByRole("button", { name: "Add number" }).click();
  await t.getByRole("button", { name: "Put Robin on" }).click();
  ok(await until(() => row("+16025550177").isVisible()), `${size}: Robin is added and put on`);
  c = await ring();
  ok(c.rang === "+16025550177" && c.status === "connected", `${size}: calls ring only Robin (${c.rang})`);
  ok((await t.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${size}: the list fits the screen`);
  if (shots) await t.screenshot({ path: `${shots}/support-people-${size}.png` });
  await row("+16025550177").getByRole("button", { name: "Take off" }).click();
  await t.getByRole("button", { name: "Remove Robin" }).click();
  await t.getByRole("button", { name: "Remove Robin" }).click();
  ok(await until(async () => (await t.getByText("Robin").count()) === 0), `${size}: and removed`);
  await t.getByRole("button", { name: "Put Usual support number on" }).click();
  ok(await until(() => row("+16025550199").isVisible()), `${size}: the usual number is back on`);
  await t.evaluate(() => fetch("/api/admin/shift", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ off: "6025550199" }) }));
  await soon(t.context().close());
}
await soon(b.close());
process.exit();
