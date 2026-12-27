// Signs in as a driver, for scripts that call the backend directly: the header to send with /driver requests.
// Only works against a dry-run backend started with VAL_DRIVER_PHONES=+16025550160.
export async function driverHeader(agent, phone = "6025550160") {
  const post = (path, body) => fetch(agent + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const { request } = await post("/driver/login/code", { phone });
  const { outbox } = await fetch(`${agent}/sms/status`).then((r) => r.json());
  const code = outbox?.findLast((m) => m.to === `+1${phone}` && /Driver sign-in code/.test(m.text))?.text.slice(0, 6);
  const { token } = await post("/driver/login/verify", { phone, request, code: code ?? "none" });
  if (!token) throw new Error(`Couldn't sign the driver in. Start the backend with NORA_SMS_DRY_RUN=1 and VAL_DRIVER_PHONES=+1${phone}; a number gets one code every 30 seconds.`);
  return { "x-driver-session": token };
}
