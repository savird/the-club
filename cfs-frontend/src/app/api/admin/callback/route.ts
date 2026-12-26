// Call someone back: a member, or whoever a call in the queue came from (a guest too). Their phone
// rings and, when they answer, someone from the team is rung, the same as "Speak to someone".
import { adminHeaders } from "@/lib/admin/session";
import { agentProxy, callerHeaders } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export const POST = async (req: Request) =>
  agentProxy("/admin/calls/callback", { method: "POST", headers: { ...callerHeaders(req), ...adminHeaders(req) }, body: await req.text() });
