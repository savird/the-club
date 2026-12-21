// The old address Twilio and Sendblue still post texts to (/api/nora/sms/twilio, /sendblue).
// Kept so their webhooks keep working; everything else lives at /api/val/sms.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export { GET, POST } from "@/app/api/val/sms/[action]/route";
