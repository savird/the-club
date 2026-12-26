// A guest starts a cart on the server: { id, code }. See cfs-backend/app/api/guests.py.
import { agentProxy } from "@/lib/agent/upstream";

export const runtime = "nodejs";

export const POST = () => agentProxy("/guests", { method: "POST" });
