// The ID step on a computer, with the photos taken on a phone: the code on the screen is read as a camera would,
// and what it says is opened on a phone that never had the site password. Needs tests/browser_server.py (which
// refuses a photo of the front alone), and a site with SITE_PASSWORD set to PASS.
//   SITE=http://localhost:3275 AGENT=http://127.0.0.1:8274 PASS=... node scripts/test-id-by-phone.mjs [screenshot folder]
import { chromium } from "playwright";
import { newPhone, newUsername, PASSWORD } from "./customer-sign-in.mjs";
const U = process.env.SITE, A = process.env.AGENT, PASS = process.env.PASS, OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok  " : "FAIL", m); };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const sees = (l) => l.first().waitFor().then(() => true, () => false);
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const b = await chromium.launch({ channel: "chrome" });
const watch = (p) => { p.setDefaultTimeout(12000); p.on("pageerror", (e) => ok(false, `page error: ${e.message}`)); return p; };
const shot = (p, n) => OUT && p.screenshot({ path: `${OUT}/id-${n}.png`, fullPage: true });
const scan = async (p, l) => p.evaluate(async (png) => {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  return (await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(img))[0]?.rawValue ?? "nothing read";
}, (await l.screenshot()).toString("base64"));
const card = { name: "card.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") };

const desk = async () => {
  const p = watch(await (await b.newContext({ viewport: { width: 1280, height: 900 }, httpCredentials: { username: "club", password: PASS } })).newPage());
  await p.goto(`${U}/join?nogate`, { waitUntil: "load" });
  await until(() => p.locator("#name").evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))));
  await p.fill("#name", "Dana Tester"); await p.fill("#email", "dana@example.com"); await p.fill("#mobile", newPhone());
  await p.fill("#username", newUsername()); await p.fill("#password", PASSWORD); await p.fill("#confirm", PASSWORD);
  await p.getByRole("button", { name: "Continue", exact: true }).click();
  return p;
};
const phone = async () => { // no site password
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = watch(await c.newPage()); p.asked = [];
  p.on("response", (r) => { if (r.url().startsWith(U)) p.asked.push([r.status(), new URL(r.url()).pathname]); });
  return p;
};
const code = (p) => p.locator('[data-val="id-code"]');
const link = async (p) => { await code(p).scrollIntoViewIfNeeded(); return scan(p, code(p)); };
const dob = (p) => p.getByLabel("Date of birth", { exact: true });
const verify = (p) => p.getByRole("button", { name: "Verify my ID" });

async function whole() {
  const d = await desk();
  ok(await sees(d.getByText("Enter your date of birth first")) && !(await code(d).count()), "no code until there's a birth date");
  await dob(d).fill("01/01/1990"); await code(d).waitFor();
  const url = await link(d); await shot(d, "computer");
  ok(/^https?:\/\/[^/]+\/id#[\w-]{32}$/.test(url) && url.startsWith(U), `the code on the screen opens this site's photo page`);
  const p = await phone(); await p.goto(url);
  ok(await sees(p.getByText("For Dana’s sign-up")), "the phone opens it without the site password, and says whose it is");
  ok(await sees(d.getByText("Your phone is connected")), "the computer says the phone is connected");
  ok(await verify(p).isDisabled(), "nothing to check yet");
  ok((await p.locator("#id-front").getAttribute("capture")) === "environment", "it opens the camera");
  await shot(p, "phone");
  await p.setInputFiles("#id-front", card); await verify(p).click();
  ok(await sees(p.getByText("Add a photo of the back")) && !(await p.getByText("ID verified").count()), "a refused photo says what to fix, not that it passed");
  await shot(p, "phone-refused");
  ok(await sees(d.getByText("Your phone says what to fix")) && await d.getByRole("button", { name: "Continue", exact: true }).isDisabled(), "the computer waits");
  await p.setInputFiles("#id-back", card); await verify(p).click();
  ok(await sees(p.getByText("Go back to your computer")), "both sides pass, and the phone says so"); await shot(p, "phone-done");
  ok(await sees(d.getByText("ID verified")) && !(await code(d).count()), "the computer carries on by itself"); await shot(d, "computer-done");
  await p.reload(); ok(await sees(p.getByText("Go back to your computer")), "opening the code again still says done");
  ok(p.asked.every(([s]) => s !== 401), `the phone is never asked for the site password (${p.asked.filter(([s]) => s === 401).map(String)})`);
  const html = await (await fetch(`${U}/id`)).text();
  ok(!/edb-003|in_stock|"products"/i.test(html), "the open page holds none of the shop's data");
  await d.getByRole("button", { name: "Continue", exact: true }).click();
  await d.getByRole("button", { name: /Start membership/ }).click();
  ok(await until(async () => (await d.context().cookies()).some((c) => c.name === "val_member")), "and the account is made");
}
async function changes() {
  const d = await desk(); await dob(d).fill("01/01/1990"); await code(d).waitFor();
  const old = await link(d);
  await dob(d).fill("01/02/1990"); await until(async () => !(await code(d).count())); await code(d).waitFor();
  const p = await phone(); await p.goto(old);
  ok(await sees(p.getByText("This code has stopped working")), "a new birth date makes a new code, and the old one stops"); await shot(p, "phone-ended");
  const now = await link(d);
  await p.goto(now); ok(now !== old && await sees(p.getByText("For Dana’s sign-up")), "the new one works, in the same tab too");
  await p.goto(`${U}/id`); ok(await sees(p.getByText("This code has stopped working")), "the page without a code does nothing");
}
async function phoneAlone() {
  const p = await phone(); await p.context().setHTTPCredentials({ username: "club", password: PASS });
  await p.goto(`${U}/join?nogate`, { waitUntil: "load" });
  await until(() => p.locator("#name").evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))));
  await p.fill("#name", "Dana Tester"); await p.fill("#email", "dana@example.com"); await p.fill("#mobile", newPhone());
  await p.fill("#username", newUsername()); await p.fill("#password", PASSWORD); await p.fill("#confirm", PASSWORD);
  await p.getByRole("button", { name: "Continue", exact: true }).click(); await dob(p).fill("01/01/1990");
  await p.waitForTimeout(1000);
  ok(!(await p.getByText("Take the photos with your phone").count()) && await sees(p.getByRole("button", { name: "Upload a photo" })), "someone joining on a phone isn't shown a code");
}
async function gate() {
  const s = async (path, init) => (await fetch(U + path, init)).status, post = { method: "POST", body: "{}" };
  for (const path of ["/", "/shop", "/join", "/id/", "/id/x", "/idx", "/ID", "/api/account/me", "/api/val/cart", "/api/admin/overview"]) {
    let r = await fetch(U + path, { redirect: "manual", headers: { "x-val-bare": "1" } });
    if (path === "/id/" && r.status === 308) r = { status: 401 }; // only sent to /id
    ok(r.status === 401, `${path} still asks for the site password`);
  }
  for (const path of ["/api/account/id", "/api/account/id/phone", "/api/account/id/phone/state", "/api/account/start", "/api/account/join"]) ok((await s(path, post)) === 401, `${path} still asks for the site password`);
  const made = { method: "POST", body: JSON.stringify({ link: "made-up" }) };
  ok((await s("/api/account/id/phone/open", made)) === 410 && (await s("/api/account/id/phone/photos", made)) === 410, "a made-up code opens nothing");
}
await Promise.all([whole(), changes(), phoneAlone(), gate()].map((t) => t.catch((e) => ok(false, e.message.split("\n")[0]))));
await b.close();
