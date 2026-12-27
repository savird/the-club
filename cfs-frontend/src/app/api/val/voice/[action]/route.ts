// Val's voice mode, passed on to the backend's /voice/... (see cfs-backend/app/api/voice.py):
//   GET  mode     which voice method is on: "openai" (GPT live, the default) or "deepgram"
//   POST session  a short-lived OpenAI Realtime secret, so the page can open the live voice itself
//   POST tool     runs one of Val's tools for the live voice (cards, cart, checkout)
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { agentProxy } from "@/lib/agent/upstream";
import { memberProxy } from "@/lib/member/session";

const ACTIONS = new Set(["session", "tool"]);

export async function GET(_req: Request, { params }: { params: Promise<{ action: string }> }) {
  if ((await params).action !== "mode") return Response.json({ message: "Unknown action." }, { status: 404 });
  return agentProxy("/voice/mode");
}

export async function POST(req: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!ACTIONS.has(action)) return Response.json({ message: "Unknown action." }, { status: 404 });
  return memberProxy(req, `/voice/${action}`, { method: "POST", body: await req.text() });
}
