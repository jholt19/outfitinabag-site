import { reservedRecipient, excludedRecipients } from "@/lib/recipient-policy";
import type { Order } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { confirmationWindowMs } from "@/lib/notification-review";
import { sendOrderConfirmationEmail } from "@/lib/emails";

export async function confirmOrderOnce(order: Order, retryAt?: Date) {
  if (order.status !== "paid" || !order.email || reservedRecipient(order.email) || order.confirmationSentAt ||
      (!retryAt && order.confirmationClaimedAt)) return "skipped";
  const claim = await prisma.order.updateMany({
    where: { id: order.id, status: "paid", email: order.email, confirmationSentAt: null,
      confirmationClaimedAt: order.confirmationClaimedAt },
    data: { confirmationClaimedAt: retryAt ?? new Date() },
  });
  if (!claim.count) return "skipped";
  try {
    await sendOrderConfirmationEmail({
      to: order.email,
      orderNumber: `OIAB-${order.orderNumber}`,
      total: new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: order.currency ?? "USD",
      }).format((order.amountTotal ?? 0) / 100),
      idempotencyKey: `order-confirmation/${order.id}`,
    });
    await prisma.order.update({ where: { id: order.id }, data: { confirmationSentAt: new Date() } });
    return "sent";
  } catch {
    console.error("Order confirmation needs review", order.id);
    return "review";
  }
}

// Keep the retry horizon anchored to order creation, even when a response is lost.
export async function retryPreviewConfirmations(now = new Date()) {
  const outcomes = { sent: 0, review: 0, skipped: 0 };
  if (process.env.VERCEL_ENV !== "preview" || process.env.MARKETPLACE_CONFIRMATION_RETRIES !== "enabled" ||
      !process.env.RESEND_API_KEY) return outcomes;
  const cutoff = new Date(now.getTime() - confirmationWindowMs);
  const rows = await prisma.order.findMany({
    where: { status: "paid", checkoutHoldId: { not: null }, stripeSessionId: { startsWith: "cs_test_" },
      NOT: excludedRecipients, email: { not: null }, confirmationSentAt: null, createdAt: { gt: cutoff },
      confirmationClaimedAt: { lte: new Date(now.getTime() - 15 * 60_000) } },
    orderBy: { confirmationClaimedAt: "asc" }, take: 5,
  });
  for (const row of rows) {
    outcomes[await confirmOrderOnce(row, now)]++;
  }
  return outcomes;
}
