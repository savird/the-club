// A guest signed up or signed in: their cart moves to their account, and comes back as the member's cart.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export const POST = async (req: Request) => agentProxy("/guests/join", { method: "POST", body: await req.text() });
