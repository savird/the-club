// Signs a test page in to the dashboard the way a person does: an approved number, then the texted code.
// Only works against a dry-run backend, where texts are kept in a list instead of being sent.
export async function signIn(page, agent, phone) {
  const codes = async () => (await fetch(`${agent}/sms/status`).then((r) => r.json())).outbox.filter((m) => m.to === `+1${phone}` && /sign-in code/.test(m.text));
  const before = (await codes()).length;
  await page.locator("#a-phone").waitFor();
  await page.waitForFunction(() => Object.keys(document.querySelector("#a-phone")).some((k) => k.startsWith("__reactProps"))); // the page answers to typing
  await page.fill("#a-phone", phone);
  await page.locator("form", { has: page.locator("#a-phone") }).locator("button[type=submit], button:not([type])").first().click();
  await page.locator("#a-code").waitFor();
  let sent = [];
  for (let t = 0; t < 50 && (sent = await codes()).length === before; t++) await page.waitForTimeout(100);
  if (sent.length === before) throw new Error(`No code was texted to ${phone}. A number gets one code every 30 seconds.`);
  await page.fill("#a-code", sent.at(-1).text.slice(0, 6));
  await page.locator("form", { has: page.locator("#a-code") }).locator("button[type=submit], button:not([type])").first().click();
  await page.locator("#a-code").waitFor({ state: "detached" });
}

/** The same sign-in for scripts that call the backend directly: the header to send with /admin requests. */
export async function adminHeader(agent, phone = process.env.OWNER ?? "6025550105") {
  const post = (path, body) => fetch(agent + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const { request } = await post("/admin/auth/code", { phone });
  const { outbox } = await fetch(`${agent}/sms/status`).then((r) => r.json());
  const code = outbox?.findLast((m) => m.to === `+1${phone}` && /sign-in code/.test(m.text))?.text.slice(0, 6);
  const { token } = await post("/admin/auth/verify", { phone, request, code: code ?? "none" });
  if (!token) throw new Error(`Couldn't sign ${phone} in. Start the backend with NORA_SMS_DRY_RUN=1 and VAL_OWNER_PHONES=+1${phone}; a number gets one code every 30 seconds.`);
  return { "x-admin-session": token };
}
