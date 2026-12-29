// "Speak to someone" for a logged-out visitor, on a phone and a computer: both phones really ring, the
// page says "connected" only when someone took the call, and a missed one waits for the team to call back.
// Nobody is rung. Run against the stand-in phone service, with made-up numbers and no .env.local:
//   cd cfs-backend && .venv/bin/python -m tests.fake_phone 8899
//   cd cfs-backend && <made-up settings, see tests/fake_phone.py> .venv/bin/uvicorn main:app --port 8210
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8210 npx next dev -p 3210
//   SITE=http://localhost:3210 PHONE=http://127.0.0.1:8899 [SHOTS=dir] node scripts/test-guest-call.mjs
import { chromium } from "playwright";
import { signIn } from "./admin-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3210";
const A = process.env.AGENT ?? "http://127.0.0.1:8210";
const P = process.env.PHONE ?? "http://127.0.0.1:8899";
const shots = process.env.SHOTS;
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const behave = (b) => fetch(`${P}/behave`, { method: "POST", body: JSON.stringify(b) });
const dialed = () => fetch(`${P}/calls`).then((r) => r.json()); // also proves the stand-in is what's running

const b = await chromium.launch({ channel: "chrome" });
const SIZES = { phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, computer: { viewport: { width: 1440, height: 1000 } } };
let n = Date.now() % 90; // a fresh made-up number each time, so the per-number limit isn't what's tested

async function run([size, opts], i) {
  const visitor = `10.0.${i}.${n}`;
  const guest = await b.newContext({ ...opts, extraHTTPHeaders: { "x-forwarded-for": visitor } });
  const page = await guest.newPage();
  page.setDefaultTimeout(12_000);
  const status = page.locator("[role=dialog] [data-call-status]");
  const is = (s) => page.locator(`[role=dialog] [data-call-status="${s}"]`).waitFor({ timeout: 20000 }).then(() => true, () => false);
  const num = `60255501${String((n + i * 5) % 90 + 10)}`;
  await page.goto(`${U}/shop?nogate`, { waitUntil: "domcontentloaded" });
  const ask = async () => {
    // a cold dev server can show the button before the page is ready for a tap
    for (let t = 0; t < 20 && !(await page.locator("#call-phone").count()); t++) {
      await page.locator("[data-call-rep]").click({ timeout: 2000 }).catch(() => {});
      // the last call is still on the screen: start another
      await page.getByRole("button", { name: /Call me again|Try the call again/ }).click({ timeout: 500 }).catch(() => {});
      await page.waitForTimeout(250);
    }
    await page.fill("#call-phone", num);
    await page.getByRole("button", { name: "Call me" }).click();
    heard.length = 0; // from here on it's this call
  };
  const heard = [];
  await page.exposeFunction("__said", (t) => heard.push(t));
  await page.evaluate(() => new MutationObserver(() => {
    const e = document.querySelector("[role=dialog]");
    if (e) window.__said(e.innerText);
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }));

  await ask();
  ok(await is("answered"), `${size}: shows we're ringing the team once they've picked up`);
  ok(!heard.some((t) => /you.re connected/i.test(t)), `${size}: hasn't said connected before anyone took it`);
  if (!(--holding)) await behave({}); // both are waiting: now the team answers
  ok(await is("connected"), `${size}: says connected once someone took it`);
  const call = (await dialed()).filter((c) => c.to === `+1${num}`).at(-1);
  ok(call?.rang.length === 2 && call.joined, `${size}: both phones rang (${call?.rang.join(", ")})`);
  ok((await page.locator("[role=dialog] [data-cart-code]").count()) === 1, `${size}: shows their cart code`);
  if (shots) await page.screenshot({ path: `${shots}/${size}-connected.png` });
  await page.getByRole("button", { name: "Back to the shop" }).click();
  return { size, page, ask, is, status, heard, num, guest, opts };
}
let holding = Object.keys(SIZES).length;
await behave({ rep: "waits" });
const runs = await Promise.all(Object.entries(SIZES).map(run));

await behave({ rep: "voicemail" });
await Promise.all(runs.map(async ({ size, page, ask, is, status, heard }) => {
  heard.length = 0;
  await ask();
  ok(await is("missed"), `${size}: a voicemail isn't "connected"`);
  ok(/call you back/i.test(await status.innerText()), `${size}: told they'll be called back`);
  ok(!heard.some((t) => /you.re connected/i.test(t)), `${size}: never said connected`);
  if (shots) await page.screenshot({ path: `${shots}/${size}-missed.png` });
}));

// the team follows up, on a phone and a computer
await behave({});
for (const { size, opts, num } of runs) {
  const ctx = await b.newContext(opts);
  const team = await ctx.newPage();
  team.setDefaultTimeout(12_000);
  await team.goto(`${U}/admin/calls?nogate`, { waitUntil: "domcontentloaded" });
  await signIn(team, A, { phone: "6025550101", computer: "6025550102" }[size]);
  const row = team.locator("li", { hasText: `+1${num}` }).filter({ has: team.getByRole("button", { name: "Call back" }) });
  ok(await row.waitFor({ timeout: 15000 }).then(() => true, () => false), `${size} admin: the missed guest is in the queue with their number`);
  if (shots) await team.screenshot({ path: `${shots}/${size}-admin.png`, fullPage: true });
  ok((await team.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${size} admin: nothing runs off the screen`);
  await row.getByRole("button", { name: "Call back" }).click();
  await row.waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
  ok((await row.count()) === 0, `${size} admin: calling back clears it from the queue`);
  for (let t = 0; t < 40 && !(await dialed()).filter((c) => c.to === `+1${num}`).at(-1).joined; t++) await team.waitForTimeout(250);
  ok((await dialed()).filter((c) => c.to === `+1${num}`).at(-1).joined, `${size} admin: the call back connected`);
}
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
