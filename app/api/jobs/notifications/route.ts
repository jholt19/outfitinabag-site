import { notificationConfig } from "@/lib/notification-config";
import { authorized, probeNotifications } from "@/lib/notification-probe";
import { monitorJob } from "@/lib/job-monitor";
import { sendDueNotices } from "@/lib/fulfillment-notices";
import { retryPreviewConfirmations } from "@/lib/order-confirmations";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return probeNotifications(req);
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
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
