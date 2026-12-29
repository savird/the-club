// Joining waits for a text to Val from the number they gave, on a phone and a computer. Throwaway backend with a made-up number:
//   cd cfs-backend  && NORA_SMS_NUMBER=+16025550100 VAL_OWNER_PHONES=+16025550105 NORA_SMS_DRY_RUN=1 .venv/bin/uvicorn main:app --port 8203
//   cd cfs-frontend && SITE=http://localhost:3203 AGENT=http://127.0.0.1:8203 node scripts/test-join-text.mjs [screenshot folder]
import { chromium } from "playwright";
import { newPhone, newUsername, PASSWORD } from "./customer-sign-in.mjs";
const U = process.env.SITE, A = process.env.AGENT, OUT = process.argv[2];
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
if (!(await fetch(`${A}/sms/status`).then((r) => r.json())).dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const text = (from) => fetch(`${A}/sms/inject`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handle: from, text: "Hi Val" }) }); // a stranger's: heard, not answered
const b = await chromium.launch({ channel: "chrome" });
for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, computer: { width: 1440, height: 1000 } })) {
  const p = await (await b.newContext({ viewport })).newPage();
  p.setDefaultTimeout(20000);
  p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
  const phone = newPhone(), shown = `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}`;
  // the backend's own sample ID stands in for photos
  await p.route("**/api/account/id", async (r) => r.continue({ postData: JSON.stringify({ ...r.request().postDataJSON(), sample: true }) }));
  await p.goto(`${U}/join?nogate`);
  for (const [id, v] of Object.entries({ name: "Dana Tester", email: "dana@example.com", mobile: phone, username: newUsername(), password: PASSWORD, confirm: PASSWORD })) await p.fill(`#${id}`, v);
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByRole("heading", { name: "Age and ID" }).waitFor();
  await p.locator("#dob").fill("01/01/1990");
  await p.getByRole("button", { name: /Use a sample ID/ }).click();
  await p.getByText("ID verified").waitFor();
  await p.getByRole("button", { name: "Continue" }).click();
  const start = p.getByRole("button", { name: /Start membership/ });
  await p.getByText(`Send it from ${shown}. She can’t text you until you do.`).waitFor();
  ok(await p.getByText("+1 (602) 555-0100").isVisible(), `${size}: Val's number is shown`);
  ok(await start.isDisabled(), `${size}: can't finish before the text`);
  await text(`+1${newPhone()}`);
  await p.waitForTimeout(2600);
  ok(await start.isDisabled(), `${size}: a text from another number doesn't count`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${size}: fits the screen`);
  if (OUT) await p.screenshot({ path: `${OUT}/join-text-${size}-wait.png`, fullPage: true });
  await text(`+1${phone}`);
  await p.getByText("Got your text").waitFor();
  ok(await start.isEnabled(), `${size}: the page carries on by itself once it comes`);
  if (OUT) await p.screenshot({ path: `${OUT}/join-text-${size}-came.png`, fullPage: true });
  await start.click();
  const me = async () => { for (let i = 0; i < 50; i++) { const a = await p.evaluate(() => fetch("/api/account/me").then((r) => r.ok && r.json())); if (a?.account) return a; await p.waitForTimeout(200); } };
  ok((await me())?.account?.phone === shown, `${size}: the account is made with that number, and signed in`);
}
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
