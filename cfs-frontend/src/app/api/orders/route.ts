// A signed-in member places their order. The backend works out who they are (from their sign-in), the
// order's number and its price, and applies every rule; the page only says what, where and when.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";

export const POST = async (req: Request) => memberProxy(req, "/orders", { method: "POST", body: await req.text() });
