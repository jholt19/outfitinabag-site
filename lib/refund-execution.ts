import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { stripeId } from "@/lib/vendor-settlement";
import { reconcileRefund, reconcileTransfer } from "@/lib/settlement-adjustments";

const WINDOW = 20 * 60 * 60_000;
const DELAY = 10 * 60_000;

export async function executeRefund(stripe: Stripe, id: string, now = new Date()) {
  const row = await prisma.orderRefund.findUnique({ where: { id }, include: { order: true } });
  if (!row?.executionApproved || !row.order.stripePaymentId || row.order.settlementType !== "PLATFORM" ||
      !["APPROVED", "SUBMITTED", "RETRY"].includes(row.status) || (row.nextAttemptAt && row.nextAttemptAt > now) ||
      (row.leaseUntil && row.leaseUntil > now)) return "unchanged";
  const first = row.firstAttemptAt ?? now;
  const lease = new Date(now.getTime() + 5 * 60_000);
  const claimed = await prisma.orderRefund.updateMany({
    where: { id, status: row.status, firstAttemptAt: row.firstAttemptAt, leaseUntil: row.leaseUntil },
    data: { firstAttemptAt: first, leaseUntil: lease },
  });
  if (!claimed.count) return "unchanged";
  const finish = async (failureCode: string | null, review = false) => {
    await prisma.orderRefund.updateMany({
      where: { id, leaseUntil: lease },
      data: { failureCode, leaseUntil: null, nextAttemptAt: new Date(now.getTime() + DELAY),
        ...(review ? { status: "REVIEW" } : {}) },
    });
  };
  try {
    const payment = await stripe.paymentIntents.retrieve(row.order.stripePaymentId, { expand: ["latest_charge"] });
    const charge = payment.latest_charge;
    if (payment.livemode || payment.transfer_data?.destination || payment.status !== "succeeded" ||
      payment.id !== row.order.stripePaymentId || payment.transfer_group !== `hold_${row.order.checkoutHoldId}` ||
      payment.metadata?.holdId !== row.order.checkoutHoldId ||
      !charge || typeof charge === "string" || charge.livemode || charge.disputed || !charge.paid || !charge.captured ||
      charge.transfer || charge.transfer_data?.destination || charge.currency !== row.currency) {
      await finish("SOURCE_PAYMENT_REVIEW", true);
      return "review";
    }
    let refundId = row.stripeRefundId;
    if (!refundId && row.firstAttemptAt) {
      const matches = [];
      for await (const paymentRefund of stripe.refunds.list({ payment_intent: payment.id, limit: 100 })) {
        if (paymentRefund.metadata?.marketplaceRefundId === row.id) matches.push(paymentRefund.id);
      }
      if (matches.length > 1) {
        await finish("DUPLICATE_PROVIDER_REFUNDS", true);
        return "review";
      }
      refundId = matches[0] ?? null;
    }
    if (!refundId) {
      const amount = row.merchandiseCents + row.shippingCents + row.taxCents;
      if (now.getTime() - first.getTime() >= WINDOW || amount <= 0 || amount > charge.amount_captured - charge.amount_refunded) {
        await finish("REFUND_AMOUNT_OR_RETRY_WINDOW", true);
        return "review";
      }
      const refund = await stripe.refunds.create({
        payment_intent: payment.id, amount, metadata: { marketplaceRefundId: row.id },
      }, { idempotencyKey: row.idempotencyKey });
      refundId = refund.id;
    }
    await reconcileRefund(stripe, refundId);
    await finish(null);
    return "observed";
  } catch {
    await finish("PROVIDER_RETRY");
    return "retry";
  }
}

export async function executeReversal(stripe: Stripe, id: string, now = new Date()) {
  const row = await prisma.transferReversal.findUnique({ where: { id }, include: { transfer: true, refund: true } });
  if (!row || row.refund.status !== "SUCCEEDED" || !row.refund.executionApproved || !row.transfer.stripeTransferId ||
      !["REVIEW", "SUBMITTED"].includes(row.status) || (row.nextAttemptAt && row.nextAttemptAt > now) ||
      (row.leaseUntil && row.leaseUntil > now)) return "unchanged";
  const first = row.firstAttemptAt ?? now;
  const lease = new Date(now.getTime() + 5 * 60_000);
  const claim = await prisma.transferReversal.updateMany({
    where: { id, status: row.status, firstAttemptAt: row.firstAttemptAt, leaseUntil: row.leaseUntil },
    data: { firstAttemptAt: first, leaseUntil: lease },
  });
  if (!claim.count) return "unchanged";
  try {
    const reconciled = await reconcileTransfer(stripe, row.transfer.stripeTransferId);
    const current = await prisma.transferReversal.findUniqueOrThrow({ where: { id } });
    if (current.status !== "SUCCEEDED") {
      const external = await stripe.transfers.retrieve(row.transfer.stripeTransferId);
      const transfer = row.transfer;
      if (!["transferred", "partial_reversal", "reversed"].includes(reconciled) ||
        external.livemode || external.metadata?.marketplacePayableId !== transfer.id ||
        stripeId(external.destination) !== transfer.destinationAccountId ||
        stripeId(external.source_transaction) !== transfer.sourceChargeId ||
        external.transfer_group !== transfer.transferGroup || external.amount !== transfer.transferAmountCents ||
        external.currency !== transfer.currency || row.amountCents > external.amount - external.amount_reversed ||
        now.getTime() - first.getTime() >= WINDOW) {
        await prisma.transferReversal.updateMany({ where: { id, leaseUntil: lease },
          data: { status: "RECOVERY_REVIEW", leaseUntil: null, failureCode: "TRANSFER_OR_RETRY_WINDOW_REVIEW" } });
        return "review";
      }
      await stripe.transfers.createReversal(external.id, {
        amount: row.amountCents, metadata: { marketplaceReversalId: row.id },
      }, { idempotencyKey: row.idempotencyKey });
      await reconcileTransfer(stripe, external.id);
    }
    await prisma.transferReversal.updateMany({ where: { id, leaseUntil: lease },
      data: { leaseUntil: null, nextAttemptAt: new Date(now.getTime() + DELAY), failureCode: null } });
    return "observed";
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error && error.code === "balance_insufficient"
      ? "BALANCE_INSUFFICIENT" : "RECOVERY_RETRY";
    await prisma.transferReversal.updateMany({ where: { id, leaseUntil: lease },
      data: { leaseUntil: null, nextAttemptAt: new Date(now.getTime() + DELAY), failureCode: code,
        ...(code === "BALANCE_INSUFFICIENT" ? { status: "RECOVERY_REVIEW" } : {}) } });
    return "retry";
  }
}
