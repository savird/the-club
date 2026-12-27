// What someone on the team filled in for a guest who is signing up (name, email, mobile), for the guest's
// own page. The guest's id is in the body, not the address, so it stays out of request logs.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export const POST = async (req: Request) => agentProxy("/guests/details", { method: "POST", body: await req.text() });
