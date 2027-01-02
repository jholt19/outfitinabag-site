import { handleSchedule } from "@vercel/schedules";
import { checkNotificationAuth } from "../../../lib/notification-probe";
import { notificationConfig } from "../../../lib/notification-config";

// This private Preview rehearsal has no delivery, database or payment imports.
export const POST = handleSchedule(async ({ name, scheduledAt }) => {
  if (process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "codex/marketplace-launch-reconciliation" ||
      name !== "notification-check") throw new Error("Unexpected schedule target");
  const config = notificationConfig();
  if (config.enabled || config.confirmationRetries || !config.providerConfigured) {
    throw new Error("Check Preview notification settings before rehearsal");
  }
  const result = await checkNotificationAuth();
  if (!result.startsWith("Passed.")) throw new Error("Notification authentication check failed");
  console.info(JSON.stringify({
    event: "notification_schedule_check", mode: "read-only",
    scheduledAt: scheduledAt.toISOString(), checkedAt: new Date().toISOString(),
  }));
});
