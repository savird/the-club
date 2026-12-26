// The shared cart lives on the agent, so a text to Val shows up here in real time: the signed-in member's
// (from their sign-in; ?member= only says who the page thinks that is), or a guest's (?guest=<id>) before they join.
import { memberProxy } from "@/lib/member/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const path = (req: Request) => {
  const q = new URL(req.url).searchParams;
  return `/cart?${new URLSearchParams({ since: q.get("since") ?? "0", guest: q.get("guest") ?? "", member: q.get("member") ?? "" })}`;
};

export const GET = async (req: Request) => memberProxy(req, path(req));
export const PUT = async (req: Request) => memberProxy(req, path(req), { method: "PUT", body: await req.text() });
