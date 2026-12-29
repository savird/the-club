import { agentProxy } from "@/lib/agent/upstream";

// A driver's one-time password link. Without a password it says whose link it is; with one, it sets it.
export const runtime = "nodejs";
export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { token?: unknown; password?: unknown };
  const token = typeof b.token === "string" ? b.token : "";
  if (typeof b.password !== "string") return agentProxy("/driver-password/look", { method: "POST", body: JSON.stringify({ token }) });
  return agentProxy("/driver-password", { method: "POST", body: JSON.stringify({ token, password: b.password }) });
}
