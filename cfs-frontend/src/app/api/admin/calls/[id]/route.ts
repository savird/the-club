// Mark a call handled (or reopen it). The call log lives in the backend.
import { adminProxy } from "@/lib/admin/session";

export const runtime = "nodejs";

export const PATCH = async (req: Request, { params }: { params: Promise<{ id: string }> }) =>
  adminProxy(req, `/admin/calls/${encodeURIComponent((await params).id)}`, { method: "PATCH", body: await req.text() });
