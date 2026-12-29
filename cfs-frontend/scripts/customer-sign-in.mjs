// A made-up customer for the browser tests, made the way a person makes an account: a username and password,
// the test site's sample ID, and a plan. Only works against a dry-run backend, where texts are kept in a list.
import { randomInt } from "node:crypto";

/** The last password-reset code "texted" to a 10-digit number. */
export async function lastCode(agent, phone) {
  const { outbox } = await fetch(`${agent}/sms/status`).then((r) => r.json());
  return outbox?.findLast((m) => m.to === `+1${phone}` && /is your Val code/.test(m.text))?.text.slice(0, 6);
}

/** A number nobody has: 602 555 and four digits, new each time so the limits on codes aren't what's tested. */
export const newPhone = () => `602555${randomInt(2000, 10000)}`;

export const PASSWORD = "copper-kettle-47";
/** A username nobody has. */
export const newUsername = (first = "dana") => `${first.toLowerCase()}.${randomInt(1e6, 1e7)}`;

/** Joins, and gives their id, number, username and the header that signs backend requests in as them. */
export async function customer(agent, { first = "Dana", phone = newPhone(), username = newUsername(first), address = "418 Ocotillo Lane, Phoenix, AZ 85018", label = "Home" } = {}) {
  const post = async (path, body, headers = {}) => {
    const r = await fetch(agent + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(d)}. Start the backend with NORA_SMS_DRY_RUN=1.`);
    return d;
  };
  const { ticket } = await post("/account/start", { phone, username, password: PASSWORD, confirm: PASSWORD });
  await post("/account/id", { ticket, name: `${first} Tester`, dob: "1990-01-01", sample: true });
  const { token, account } = await post("/account/join", { ticket, email: `${first.toLowerCase()}@example.com`, plan: "Monthly" });
  const headers = { "x-member-session": token };
  if (address) await post("/account/addresses", { line: address, label }, headers);
  return { id: account.id, first, phone, username, token, headers };
}

/** Signs a browser context in as them. */
export const signInAs = (context, site, c) => context.addCookies([{ name: "val_member", value: c.token, url: site, httpOnly: true, sameSite: "Lax" }]);
