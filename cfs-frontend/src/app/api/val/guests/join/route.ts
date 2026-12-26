// A guest signed up or signed in: their cart moves to their account, and comes back as the member's cart.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";

export const POST = async (req: Request) => memberProxy(req, "/guests/join", { method: "POST", body: await req.text() });
