import { createHash, timingSafeEqual } from "node:crypto";
import { monitorJob } from "@/lib/job-monitor";
import { sendDueNotices } from "@/lib/fulfillment-notices";
import { retryPreviewConfirmations } from "@/lib/order-confirmations";

export const dynamic = "force-dynamic";
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function GET(req: Request) {
  return monitorJob("notifications", async () => {
    const secret = process.env.NOTIFICATION_JOB_SECRET;
    if (!secret || secret === process.env.CRON_SECRET ||
        !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest("Bearer " + secret))) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (process.env.MARKETPLACE_NOTIFICATION_JOB !== "enabled" || !process.env.RESEND_API_KEY) {
      return Response.json({ error: "Notification delivery disabled" }, { status: 503 });
    }
    const outcomes = await sendDueNotices();
    const confirmations = await retryPreviewConfirmations();
    return Response.json({ outcomes, confirmations });
  });
}
