import { handleSchedule } from "@vercel/schedules";
import { createHash } from "node:crypto";
import { Resend } from "resend";
import { previewEmailSetup } from "@/lib/email-test";
import { notificationConfig } from "@/lib/notification-config";
import { checkNotificationAuth } from "@/lib/notification-probe";
import { orderSender } from "@/lib/preview-isolation";
import { noticeCopy } from "@/lib/notice-content";

// One approved rehearsal. Never extend this window or vary the key per run.
// Both clocks must fall within the same window, shorter than Resend's 24h deduplication.
const inWindow = (time: number) => time >= Date.parse("2027-01-02T16:20:00Z") &&
  time < Date.parse("2027-01-03T00:00:00Z");
const approved = "aff940acf98f0931509e1dd255f1853aeca838cf2aca4db8b6cc9956f95bf4e5";

export const POST = handleSchedule(async ({name, scheduledAt}) => {
  const to = previewEmailSetup()?.inbox;
  const config = notificationConfig();
  if (name !== "shipping-sample" || !to || !inWindow(scheduledAt.getTime()) ||
      !inWindow(Date.now()) || config.enabled || config.confirmationRetries ||
      !config.providerConfigured || createHash("sha256").update(to).digest("hex") !== approved ||
      !(await checkNotificationAuth()).startsWith("Passed.")) {
    throw new Error("Shipping sample disabled");
  }
  try {
    const result = await new Resend(process.env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY).emails.send({
      from: orderSender, to, subject: "[TEST] OutfitInABag shipping notification",
      text: "Scheduled Preview test only. No order was placed and no package was shipped.\n\nSample message: " + noticeCopy.shipping,
    }, { idempotencyKey: "oiab-scheduled-shipping-20270102" });
    if (!result.error && result.data?.id) {
      const receipt = createHash("sha256").update(result.data.id).digest("hex").slice(0,16);
      console.info(JSON.stringify({event:"shipping_sample_accepted", receipt}));
      return;
    }
  } catch {
    // Provider errors may contain private request details.
  }
  throw new Error("Shipping sample acceptance unknown. Check Resend.");
});
