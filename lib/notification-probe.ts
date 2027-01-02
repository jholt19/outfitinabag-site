import { notificationConfig } from "@/lib/notification-config";
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function authorized(req: Request) {
  return notificationConfig().credentialsReady &&
    timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest("Bearer " + process.env.NOTIFICATION_JOB_SECRET));
}

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });

// Probes must never claim messages or count as successful worker runs.
export async function probeNotifications(req: Request) {
  if (!authorized(req)) return unauthorized();
  return Response.json({ mode: "read-only", ...notificationConfig() }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

// Exercise the read-only handler in memory. Never forward credentials to a URL.
export async function checkNotificationAuth() {
  const secret = process.env.NOTIFICATION_JOB_SECRET;
  if (!notificationConfig().credentialsReady || !secret) return "Unavailable. Check the separate job secret.";
  if (!/^[a-f0-9]{64}$/i.test(secret)) return "Check key format. Expected 64 hexadecimal characters.";
  const probe = (key?: string) => probeNotifications(new Request("https://internal.invalid/api/jobs/notifications", {
    headers: key ? { authorization: "Bearer " + key } : {},
  }));
  try {
    const [missing, invalid, valid] = await Promise.all([probe(), probe("invalid"), probe(secret)]);
    if (missing.status === 401 && invalid.status === 401 && valid.status === 200 &&
        (await valid.json()).mode === "read-only") {
      return "Passed. Saved key accepted. Missing and incorrect keys rejected.";
    }
  } catch {
    // Never return request details to the browser.
  }
  return "Failed. Leave delivery off and review authentication.";
}
