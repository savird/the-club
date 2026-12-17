// Mark a call handled (or reopen it).
import { denied, isAdmin } from "@/lib/admin/auth";
import { updateCall } from "@/lib/admin/store";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdmin(req)) return denied();
  const { resolved } = (await req.json().catch(() => ({}))) as { resolved?: boolean };
  const c = await updateCall((await params).id, { resolved: !!resolved });
  return c ? Response.json({ ok: true, call: c }) : Response.json({ message: "No such call." }, { status: 404 });
}
