// What a "Speak to someone" call says, as TwiML / Telnyx TeXML (the same XML for both).
// Shared by /api/call-rep (Twilio, via its echo twimlet) and /api/call-rep/texml (Telnyx fetches it).

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A US number in E.164 (+1XXXXXXXXXX), or "" if it isn't one. */
export const e164 = (phone: string) => {
  const d = phone.replace(/\D/g, "");
  return d.length === 10 ? `+1${d}` : d.length === 11 && d.startsWith("1") ? `+${d}` : "";
};

/** Member's call: a short hello, then the bridge to the representative, caller ID the club's number. */
/** `action`: where the phone service reports whether the representative picked up (DialCallStatus);
 *  its reply (missedXml) is what the member hears next. Without it the sorry line follows the Dial. */
export const bridgeXml = (rep: string, callerId: string, action?: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>` +
  `<Say voice="Polly.Joanna">Hi, this is The Club. Connecting you to a representative now.</Say>` +
  `<Dial callerId="${esc(callerId)}" timeout="25"${action ? ` action="${esc(action)}" method="POST"` : ""}><Number>${esc(rep)}</Number></Dial>` +
  (action ? "" : SORRY) +
  `</Response>`;

const SORRY = `<Say voice="Polly.Joanna">Sorry, no one could pick up just now. We'll call you back shortly.</Say>`;
/** After the Dial: the sorry line if the representative didn't answer, else just hang up. */
export const afterDialXml = (answered: boolean) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${answered ? "" : SORRY}<Hangup/></Response>`;

/** Guest's call: the representative's phone rings and hears one line after a 2-second pause. */
export const announceXml = () =>
  `<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="2"/>` +
  `<Say voice="Polly.Joanna">${esc(process.env.REP_CALL_LINE || "This is a demo recording. In a real scenario, you would be talking to a representative.")}</Say></Response>`;
