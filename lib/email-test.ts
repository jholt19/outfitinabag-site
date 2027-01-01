import { Resend } from "resend";
import { confirmationContent } from "@/lib/emails";
import { orderSender } from "@/lib/preview-isolation";

export function testInbox(env = process.env) {
  const inbox = env.MARKETPLACE_PREVIEW_TEST_INBOX;
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "codex/marketplace-launch-reconciliation" ||
      !env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY?.startsWith("re_") ||
      env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY === env.RESEND_API_KEY ||
      !inbox || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[a-zA-Z]{2,}$/.test(inbox)) return null;
  return inbox;
}

export async function sendSample() {
  const to = testInbox();
  if (!to) return "Test delivery is disabled.";
  const client = new Resend(process.env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY);
  try {
    const result = await client.emails.send({
      from: orderSender, to, ...confirmationContent("OIAB-TEST", "$0.00", true),
    }, { idempotencyKey: "oiab-preview-confirmation-v1" });
    if (!result.error && result.data?.id) return "Resend accepted the test. Check the inbox and spam folder.";
  } catch {
    // An interrupted request can still have been accepted.
  }
  return "Acceptance unconfirmed. Check Resend before retrying.";
}
