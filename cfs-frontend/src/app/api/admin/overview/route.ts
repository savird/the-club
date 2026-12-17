// Everything the admin dashboard shows: each member with their live cart and recent activity,
// and the call log. Polled every couple of seconds.
import { MEMBERS } from "@/lib/data";
import { loadData } from "@/lib/data-server";
import { denied, isAdmin } from "@/lib/admin/auth";
import { kvReady } from "@/lib/admin/kv";
import { calls, carts, orders } from "@/lib/admin/store";
import { drivers } from "@/lib/admin/drivers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const withoutPassword = (m: (typeof MEMBERS)[number]) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== "password"));

export async function GET(req: Request) {
  await loadData();
  if (!isAdmin(req)) return denied();
  if (!kvReady()) return Response.json({ message: "The shared store isn't set up (KV_REST_API_URL / KV_REST_API_TOKEN)." }, { status: 503 });
  try {
    const [byMember, log, placed] = await Promise.all([carts(MEMBERS.map((m) => m.id)), calls(), orders()]);
    return Response.json(
      {
        at: Date.now(),
        members: MEMBERS.map((m) => ({ ...withoutPassword(m), cart: byMember[m.id] })),
        calls: log,
        orders: placed,
        drivers: drivers(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return Response.json({ message: (e as Error).message }, { status: 502 });
  }
}
