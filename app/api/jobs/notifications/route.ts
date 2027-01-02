import { notificationConfig } from "@/lib/notification-config";
import { createHash, timingSafeEqual } from "node:crypto";
import { monitorJob } from "@/lib/job-monitor";
import { sendDueNotices } from "@/lib/fulfillment-notices";
import { retryPreviewConfirmations } from "@/lib/order-confirmations";

export const dynamic = "force-dynamic";
const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(req: Request) {
  return notificationConfig().credentialsReady &&
    timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest("Bearer " + process.env.NOTIFICATION_JOB_SECRET));
}

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });

// Probes must never claim messages or count as successful worker runs.
export async function GET(req: Request) {
  if (!authorized(req)) return unauthorized();
  return Response.json({ mode: "read-only", ...notificationConfig() }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(req: Request) {
  if (!authorized(req)) return unauthorized();
  if (new URL(req.url).search) return Response.json({ error: "Unexpected query" }, { status: 400 });
  return monitorJob("notifications", async () => {
    if (!notificationConfig().canRun) {
      return Response.json({ error: "Notification delivery disabled" }, { status: 503 });
    }
    const outcomes = await sendDueNotices();
    const confirmations = await retryPreviewConfirmations();
    return Response.json({ outcomes, confirmations });
  });
}
