// Call someone back: a member, or whoever a call in the queue came from (a guest too). Their phone
// rings and, when they answer, someone from the team is rung, the same as "Speak to someone".
import { denied, isAdmin } from "@/lib/admin/auth";
import { agentProxy, callerHeaders } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!isAdmin(req)) return denied();
  return agentProxy("/calls/callback", { method: "POST", headers: callerHeaders(req), body: await req.text() });
}
