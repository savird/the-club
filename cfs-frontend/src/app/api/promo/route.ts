// Checks a promo code the member typed at checkout. The codes themselves stay on the backend.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export const POST = async (req: Request) => agentProxy("/promo", { method: "POST", body: await req.text() });
