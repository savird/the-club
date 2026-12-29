// Placing an order for a member in /admin/clients: the confirmation, and whether they were texted, stays
// until staff dismiss it or open another client, and Recent activity says the items were ordered, not reset.
// Run against a fresh throwaway backend. Only the two numbers listed can be "texted", so other members' texts fail:
//   cd cfs-backend && env -i PATH="$PATH" HOME="$HOME" VAL_OWNER_PHONES=+16025550105 NORA_SMS_DRY_RUN=1 STOCK_SOURCE=catalog \
//     NORA_SMS_SEND_ONLY=+16025550105,+16025551777 .venv/bin/uvicorn main:app --port 8204
//   cd cfs-frontend && NORA_AGENT_URL=http://127.0.0.1:8204 npx next dev -p 3204
//   SITE=http://localhost:3204 AGENT=http://127.0.0.1:8204 node scripts/test-admin-order.mjs
import { chromium } from "playwright";
import { signIn } from "./admin-sign-in.mjs";
import { customer } from "./customer-sign-in.mjs";

const U = process.env.SITE ?? "http://localhost:3204";
const A = process.env.AGENT ?? "http://127.0.0.1:8204";
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };

// Never against a backend that can text people.
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (!sms.dry_run) { console.log("Use a throwaway backend, started with NORA_SMS_DRY_RUN=1."); process.exit(1); }

const texted = await customer(A, { first: "Nova", phone: "6025551777" });
const failed = await customer(A, { first: "Idris" });
const quiet = await customer(A, { first: "Simit" });
const fill = (c) => fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...c.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 1 }] }) });
await Promise.all([texted, failed, quiet].map(fill));

const b = await chromium.launch({ channel: "chrome" });
const p = await (await b.newContext({ viewport: { width: 1440, height: 1200 } })).newPage();
p.setDefaultTimeout(20000);
p.on("pageerror", (e) => ok(false, `page error: ${e.message}`));
p.on("dialog", (d) => d.accept());
// A real reset, as an older cart would hold it, added to one member's history on its way to the page.
await p.route("**/api/admin/overview", async (route) => {
  const r = await route.fetch();
  const d = await r.json();
  d.members?.find((m) => m.id === quiet.id)?.cart.events.unshift({ v: -1, at: Date.now() / 1000 - 60, source: "system", kind: "reset" });
  await route.fulfill({ response: r, json: d });
});
await p.goto(`${U}/admin/clients?c=${texted.id}&nogate`);
await signIn(p, A, "6025550105");

const show = (c) => p.locator("aside button", { hasText: `${c.first} Tester` }).click();
const heading = (c) => p.getByRole("heading", { level: 2, name: `${c.first} Tester` }).waitFor();
const box = (c) => p.getByRole("heading", { name: `Check out for ${c.first}` });
const notice = p.getByRole("status").filter({ hasText: /Order VL-\S+ placed/ });
const activity = p.locator("section", { has: p.getByRole("heading", { name: "Recent activity" }) }).last();
const order = async (c, code = "PILOT", text = true) => {
  await box(c).waitFor();
  await p.getByLabel("Promo code").fill(code);
  await p.getByLabel(`Text ${c.first} the order`).setChecked(text);
  await p.getByRole("button", { name: "Place order" }).click();
};

await heading(texted);
await box(texted).waitFor();
ok((await p.locator("label", { hasText: /^Day/ }).locator("option").allInnerTexts()).join() === "Today" && (await p.locator("label", { hasText: /^Window/ }).locator("option").allInnerTexts()).join() === "11am - 1pm", "the only delivery window is Today, 11am - 1pm");
await order(texted, "WRONG");
await p.getByText("That promo code isn't valid.").waitFor();
ok((await notice.count()) === 0 && (await box(texted).isVisible()), "a refused order says why, in the checkout box");
await order(texted);
await box(texted).waitFor({ state: "detached" });
await p.waitForTimeout(5000); // the page has asked for fresh numbers at least twice
ok((await notice.count()) === 1 && /Nova was texted\./.test(await notice.innerText()), "the confirmation stays once the cart is empty, and says they were texted");
const seen = await activity.innerText();
ok(/ordered items left the cart\s+ordered/i.test(seen) && /placed order VL-/i.test(seen), "Recent activity says the items were ordered");
ok(!/reset|replaced/i.test(seen), "and doesn't mention a reset");
if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/admin-order.png` });
await fill(texted);
await box(texted).waitFor();
ok((await notice.count()) === 1, "it's still there when they start another cart");
await p.getByRole("button", { name: "Dismiss" }).click();
ok((await notice.count()) === 0 && (await box(texted).isVisible()), "Dismiss removes it, and only it");

await show(failed); await heading(failed);
await order(failed);
await notice.waitFor();
await p.waitForTimeout(2500);
ok(/The text didn’t go out: Not sent/.test(await notice.innerText()), "when the text fails, the reason stays too");
await show(quiet); await heading(quiet);
ok((await notice.count()) === 0, "opening another client clears it");
ok(/cart cleared\s+reset during testing/i.test(await activity.innerText()), "a real reset keeps its label");
await order(quiet, "PILOT", false);
await notice.waitFor();
ok(/No text sent\./.test(await notice.innerText()), "with texting off it says no text was sent");
ok(/cart cleared\s+reset during testing/i.test(await activity.innerText()) && /ordered items left the cart/i.test(await activity.innerText()), "an order and a real reset are told apart");

// Nobody picked: someone joining now must not take the place of the person staff are looking at.
await p.goto(`${U}/admin/clients?nogate`);
const who = p.locator("aside button[aria-current=true]");
const before = (await who.innerText()).split("\n").find((t) => /Tester/.test(t));
const late = await customer(A, { first: "Zelda" });
await p.locator("aside button", { hasText: `${late.first} Tester` }).waitFor();
ok((await who.innerText()).includes(before), `someone new joining doesn't change who is open (${before})`);

const { outbox } = await fetch(`${A}/sms/status`).then((r) => r.json());
const about = outbox.filter((m) => /team placed order/.test(m.text));
ok(about.length === 1 && about[0].to === "+16025551777", "only the member the page named was texted (dry run)");
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]); // Chrome can hang while closing
process.exit();
