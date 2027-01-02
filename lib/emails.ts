import { reservedRecipient } from "@/lib/recipient-policy";
import { marketplaceEmailSender } from "@/lib/preview-isolation";
import { Resend } from "resend";

const resendApiKey = process.env.RESEND_API_KEY;
const emailFrom = marketplaceEmailSender("onboarding@resend.dev");

export const resend = resendApiKey ? new Resend(resendApiKey) : null;

export function confirmationContent(orderNumber: string, total: string, sample = false) {
  return {
    subject: `${sample ? "[TEST] " : ""}Your OutfitInABag order ${orderNumber} is confirmed`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6;">
        ${sample ? "<p>Test message only. No order was placed or payment taken.</p>" : ""}
        <h1>Order confirmed</h1>
        <p>Thank you for shopping with OutfitInABag.</p>
        <p><strong>Order:</strong> ${orderNumber}</p>
        <p><strong>Total:</strong> ${total}</p>
        ${sample ? "" : "<p>You can view your order status from your account.</p>"}
      </div>
    `,
  };
}

export async function sendOrderConfirmationEmail({
  to,
  orderNumber,
  total,
  idempotencyKey,
}: {
  to: string;
  orderNumber: string;
  total: string;
  idempotencyKey: string;
}) {
  if (!resend || !to || reservedRecipient(to)) throw new Error("Email delivery is unavailable.");

  const result = await resend.emails.send({
    from: emailFrom,
    to,
    ...confirmationContent(orderNumber, total),
  }, { idempotencyKey });
  if (result.error || !result.data?.id) throw new Error("Email provider declined confirmation.");
}

export async function sendShippingUpdateEmail({
  to,
  orderNumber,
  status,
  carrier,
  trackingNumber,
}: {
  to: string;
  orderNumber: string;
  status: string;
  carrier?: string | null;
  trackingNumber?: string | null;
}) {
  if (!resend || !to || reservedRecipient(to)) return;

  await resend.emails.send({
    from: emailFrom,
    to,
    subject: `Order ${orderNumber} update: ${status}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6;">
        <h1>Shipping update</h1>
        <p>Your OutfitInABag order has been updated.</p>
        <p><strong>Order:</strong> ${orderNumber}</p>
        <p><strong>Status:</strong> ${status}</p>
        ${
          carrier
            ? `<p><strong>Carrier:</strong> ${carrier}</p>`
            : ""
        }
        ${
          trackingNumber
            ? `<p><strong>Tracking #:</strong> ${trackingNumber}</p>`
            : ""
        }
      </div>
    `,
  });
}