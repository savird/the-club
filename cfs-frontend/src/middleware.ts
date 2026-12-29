import { NextResponse, type NextRequest } from "next/server";

/** The page a phone opens to take ID photos, and the two requests it makes. The code in its link is checked by the
 *  backend; the phone never had the site password. Exactly these, and the page comes without the shop around it. */
const PHONE_PAGE = "/id";
const FOR_PHONES = [PHONE_PAGE, "/api/account/id/phone/open", "/api/account/id/phone/photos"];

/** The driver page (src/app/driver) has its own sign-in, like the iPhone app, so it doesn't ask for the site password
 *  and comes without the shop. Its worker, icons and manifest are under /driver/. */
const isDriver = (path: string) => path === "/driver" || path.startsWith("/driver/");

/**
 * Optional password for the hosted demo. Set SITE_PASSWORD (and optionally SITE_USER, default
 * "club") on the host and the browser asks for them once. Unset locally, so nothing changes here.
 */
export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (FOR_PHONES.includes(path) || isDriver(path)) {
    const headers = new Headers(req.headers);
    if (path === PHONE_PAGE || isDriver(path)) headers.set("x-val-bare", "1"); // the root layout looks for it
    return NextResponse.next({ request: { headers } });
  }
  const password = process.env.SITE_PASSWORD;
  if (!password) return NextResponse.next();
  const user = process.env.SITE_USER || "club";
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Basic ")) {
    try {
      const [u, ...rest] = atob(auth.slice(6)).split(":");
      if (u === user && rest.join(":") === password) return NextResponse.next();
    } catch {}
  }
  return new NextResponse("This demo is private.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Val demo", charset="UTF-8"' },
  });
}

export const config = {
  // Node.js, not Edge: Vercel services don't support Edge functions
  runtime: "nodejs",
  // everything except Next's own static files, the favicon, and Twilio's webhook for texts to Val
  // and Telnyx's call instructions (neither can log in; the agent checks Twilio's signature on texts)
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/nora/sms/twilio|api/nora/sms/sendblue|api/call-rep/texml|api/call-rep/status|api/val/sms/poll|api/val/stock/refresh|api/ezepay/postback|api/onfleet/webhook|api/driver/).*)"],
};
