// Signs a test page in to the dashboard the way a person does: an approved number, then the texted code.
// Only works against a dry-run backend, where texts are kept in a list instead of being sent.
export async function signIn(page, agent, phone) {
  const codes = async () => (await fetch(`${agent}/sms/status`).then((r) => r.json())).outbox.filter((m) => m.to === `+1${phone}` && /sign-in code/.test(m.text));
  const before = (await codes()).length;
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
