import { approvalSubject, noticeCopy, noticeText } from "@/lib/notice-content";
import { reservedRecipient } from "@/lib/recipient-policy";
import { Resend } from "resend";
import { confirmationContent } from "@/lib/emails";
import { orderSender } from "@/lib/preview-isolation";

export function previewEmailSetup(env = process.env) {
  if (env.VERCEL_ENV !== "preview") return null;
  if (env.VERCEL_GIT_COMMIT_REF !== "codex/marketplace-launch-reconciliation") {
    return { issue: "The required Preview branch could not be confirmed." };
  }
  const inbox = env.MARKETPLACE_PREVIEW_TEST_INBOX;
  const key = env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY;
  const issues: string[] = [];
  if (!inbox) issues.push("MARKETPLACE_PREVIEW_TEST_INBOX is missing.");
  else if (!/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[a-zA-Z]{2,}$/.test(inbox)) {
    issues.push("Enter one test inbox address without spaces or extra lines.");
  }
  if (inbox && reservedRecipient(inbox)) issues.push("Choose a real test inbox outside reserved example domains.");
  if (!key) issues.push("MARKETPLACE_PREVIEW_TEST_EMAIL_KEY is missing.");
  else if (!key.startsWith("re_") || /\s/.test(key)) {
    issues.push("Check the test key format for missing characters, spaces or extra lines.");
  } else if (key === env.RESEND_API_KEY) {
    issues.push("Use a dedicated test key different from RESEND_API_KEY.");
  }
  if (issues.length || !inbox) return { issue: issues.join(" ") };
  return { inbox };
}

export async function sendSample() {
  const to = previewEmailSetup()?.inbox;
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

export async function sendNoticeSamples(approvalsOnly = false) {
  const to = previewEmailSetup()?.inbox;
  if (!to) return "Test delivery is disabled.";
  const approvals = [
    ["Return approval", noticeCopy.approvedReturn("midnight on January 12 (Central Time, example only)")],
    ["Vendor approval", noticeCopy.vendor],
  ];
  const messages = (approvalsOnly ? approvals : [
    ["Shipping confirmation", noticeCopy.shipping],
    ["Delivery confirmation", noticeCopy.delivery],
    ...approvals,
    ["Refund confirmation", noticeCopy.refund],
  ]).map(([title, message]) => ({
    from: orderSender, to, subject: "[TEST] " + (approvalSubject(message) ?? "OutfitInABag · " + title),
    text: "Sample only. No action required. No account, order or payment has changed.\n\n" + noticeText(message),
  }));
  try {
    const result = await new Resend(process.env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY).batch.send(
      messages, { idempotencyKey: approvalsOnly ? "oiab-preview-approvals-v2" : "oiab-preview-notices-v2", batchValidation: "strict" },
    );
    const ids = result.data?.data.map(row => row.id);
    if (!result.error && ids?.length === messages.length && ids.every(Boolean) && new Set(ids).size === messages.length) {
      return approvalsOnly ? "Resend accepted both samples. Check your inbox and spam folder." : "Resend accepted five samples. Check your inbox and spam folder.";
    }
  } catch {
    // Check provider history before repeating a request with an uncertain outcome.
  }
  return "Acceptance of all samples is unconfirmed. Check Resend before retrying.";
}
