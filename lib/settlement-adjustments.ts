import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { allocatePartialRefund } from "@/lib/marketplace-finance";
import { recordVendorTransfer, stripeId } from "@/lib/vendor-settlement";

export async function stageMerchandiseRefund(input: {
  orderId: string;
  orderItemId: string;
  quantity: number;
  requestKey: string;
  actorId: string;
}) {
  if (input.quantity < 1 || !Number.isSafeInteger(input.quantity)) throw new Error("Invalid refund quantity.");
  return prisma.$transaction(async (tx) => {
    // Serialize allocations and idempotency checks for the same order.
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${input.orderId} FOR UPDATE`;
    const key = `marketplace-refund:${input.orderId}:${input.requestKey}`;
    const prior = await tx.orderRefund.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
    if (prior) {
      if (prior.lines[0]?.orderItemId !== input.orderItemId || prior.lines[0]?.quantity !== input.quantity) {
        throw new Error("Refund request already used for different items.");
      }
      return prior;
    }

    const item = await tx.orderItem.findFirst({
      where: { id: input.orderItemId, orderId: input.orderId },
      include: { order: true },
    });
    if (!item || item.order.status !== "paid" || item.order.settlementType !== "PLATFORM" ||
        !item.order.checkoutHoldId || !item.order.stripePaymentId || !item.order.currency ||
        item.merchandiseCents === null || item.commissionCents === null ||
        (item.order.settlementRisk && item.order.settlementRisk !== "REFUND_STAGED")) {
      throw new Error("Order requires financial review before a refund can be staged.");
    }
    const used = await tx.refundLine.aggregate({
      where: { orderItemId: item.id, refund: { status: { not: "CANCELLED" } } },
      _sum: { quantity: true },
    });
    const allocation = allocatePartialRefund({
      quantity: item.quantity, merchandiseCents: item.merchandiseCents, commissionCents: item.commissionCents,
    }, used._sum.quantity ?? 0, input.quantity);
    await tx.order.update({ where: { id: input.orderId }, data: { settlementRisk: "REFUND_STAGED" } });
    return tx.orderRefund.create({
      data: {
        orderId: item.orderId, idempotencyKey: key, status: "APPROVED",
        approvalActorId: input.actorId, approvedAt: new Date(),
        merchandiseCents: allocation.merchandiseCents, commissionCents: allocation.commissionCents,
        shippingCents: 0, taxCents: 0, currency: item.order.currency,
        lines: {
          create: {
            orderItemId: item.id, quantity: input.quantity, merchandiseCents: allocation.merchandiseCents,
            commissionCents: allocation.commissionCents,
          },
        },
      },
    });
  });
}

export async function reconcileCharge(stripe: Stripe, chargeId: string) {
  const charge = await stripe.charges.retrieve(chargeId);
  const paymentId = stripeId(charge.payment_intent);
  if (!paymentId || charge.livemode) return null;
  if (!charge.disputed && !charge.amount_refunded) return null;
  await prisma.order.updateMany({
    where: { stripePaymentId: paymentId, stripeRefundedCents: { lte: charge.amount_refunded } },
    data: {
      stripeRefundedCents: charge.amount_refunded,
      settlementRisk: charge.disputed ? "DISPUTE_REVIEW" : "REFUND_REVIEW",
    },
  });
  return prisma.order.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } });
}

export async function reconcileDispute(stripe: Stripe, disputeId: string) {
  const dispute = await stripe.disputes.retrieve(disputeId);
  if (dispute.livemode) return null;
  const chargeId = stripeId(dispute.charge);
  if (!chargeId) return null;
  const paymentId = stripeId(dispute.payment_intent) ?? stripeId((await stripe.charges.retrieve(chargeId)).payment_intent);
  if (!paymentId) return null;
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } });
    if (!order) return null;
    const data = { amountCents: dispute.amount, currency: dispute.currency, status: dispute.status };
    await tx.paymentDispute.upsert({
      where: { stripeDisputeId: dispute.id },
      create: { ...data, stripeDisputeId: dispute.id, chargeId, orderId: order.id },
      update: data,
    });
    await tx.order.update({ where: { id: order.id }, data: { settlementRisk: "DISPUTE_REVIEW" } });
    return order;
  });
}

export async function reconcileRefund(stripe: Stripe, refundId: string) {
  const refund = await stripe.refunds.retrieve(refundId);
  const chargeId = stripeId(refund.charge);
  if (!chargeId) return null;
  const paymentId = stripeId(refund.payment_intent);
  const order = await reconcileCharge(stripe, chargeId);
  if (!paymentId) return order;
  if (refund.status === "pending" || refund.status === "requires_action") {
    await prisma.order.updateMany({
      where: { stripePaymentId: paymentId, settlementRisk: null },
      data: { settlementRisk: "REFUND_REVIEW" },
    });
  }

  return prisma.$transaction(async (tx) => {
    const staged = await tx.orderRefund.findFirst({
      where: refund.metadata?.marketplaceRefundId
        ? { id: refund.metadata.marketplaceRefundId }
        : { stripeRefundId: refund.id },
      include: { order: true, lines: { include: { orderItem: true } } },
    });
    if (!staged || staged.order.stripePaymentId !== paymentId ||
      staged.currency !== refund.currency || (staged.stripeRefundId && staged.stripeRefundId !== refund.id) ||
      staged.merchandiseCents + staged.shippingCents + staged.taxCents !== refund.amount) return order;

    // Duplicate events serialize against this order. Never reopen a terminal operation.
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${staged.orderId} FOR UPDATE`;
    const state = await tx.orderRefund.findUniqueOrThrow({ where: { id: staged.id } });
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(state.status)) return { id: staged.orderId };
    const status = refund.status === "succeeded" ? "SUCCEEDED"
      : refund.status === "failed" || refund.status === "canceled" ? "FAILED" : "SUBMITTED";
    await tx.orderRefund.update({
      where: { id: staged.id },
      data: { stripeRefundId: refund.id, status },
    });
    if (status === "SUCCEEDED") {
      const vendorShares = new Map<string, number>();
      for (const line of staged.lines) {
        const vendorId = line.orderItem.vendorId;
        vendorShares.set(vendorId, (vendorShares.get(vendorId) ?? 0) + line.merchandiseCents - line.commissionCents);
      }
      for (const [vendorId, amountCents] of vendorShares) {
        const transfer = await tx.vendorTransfer.findUnique({
          where: { orderId_vendorId: { orderId: staged.orderId, vendorId } },
        });
        if (!transfer?.stripeTransferId || !amountCents) continue;
        const alreadyPlanned = await tx.transferReversal.aggregate({
          where: { transferId: transfer.id, status: { notIn: ["CANCELLED", "FAILED"] } },
          _sum: { amountCents: true },
        });
        const matchedReversals = await tx.transferReversal.aggregate({
          where: { transferId: transfer.id, status: "SUCCEEDED" },
          _sum: { amountCents: true },
        });
        // An unmatched manual reversal needs review before assigning another one.
        if (transfer.reversedCents !== (matchedReversals._sum.amountCents ?? 0)) continue;
        if (amountCents + (alreadyPlanned._sum.amountCents ?? 0) >
            (transfer.transferAmountCents ?? transfer.amountCents)) continue;
        await tx.transferReversal.create({
          data: {
            transferId: transfer.id, refundId: staged.id, amountCents, status: "REVIEW",
            idempotencyKey: `marketplace-reversal:${transfer.id}:${staged.id}`,
          },
        });
      }
    }
    return { id: staged.orderId };
  });
}

export async function reconcileTransfer(stripe: Stripe, stripeTransferId: string) {
  const transfer = await stripe.transfers.retrieve(stripeTransferId);
  const payableId = transfer.metadata?.marketplacePayableId;
  if (!payableId) return "unmatched";
  const state = await recordVendorTransfer(payableId, transfer);
  if (state !== "reversed" && state !== "partial_reversal") return state;

  for await (const reversal of stripe.transfers.listReversals(transfer.id, { limit: 100 })) {
    const reversalId = reversal.metadata?.marketplaceReversalId;
    if (!reversalId) continue;
    await prisma.transferReversal.updateMany({
      where: {
        id: reversalId, transferId: payableId, amountCents: reversal.amount,
        transfer: { currency: reversal.currency },
        OR: [{ stripeReversalId: null }, { stripeReversalId: reversal.id }],
        status: { in: ["REVIEW", "SUBMITTED"] },
      },
      data: { status: "SUCCEEDED", stripeReversalId: reversal.id },
    });
  }
  return state;
}

export async function recheckPayable(stripe: Stripe, id: string) {
  const row = await prisma.vendorTransfer.findUnique({ where: { id } });
  if (!row?.transferGroup) return "unmatched";
  if (row.stripeTransferId) return reconcileTransfer(stripe, row.stripeTransferId);

  const matches = [];
  for await (const transfer of stripe.transfers.list({ transfer_group: row.transferGroup, limit: 100 })) {
    if (transfer.metadata?.marketplacePayableId === id) matches.push(transfer.id);
  }
  if (matches.length === 1) return reconcileTransfer(stripe, matches[0]);
  if (matches.length > 1) {
    await prisma.vendorTransfer.update({
      where: { id },
      data: { status: "REVIEW", lastErrorCode: "DUPLICATE_PROVIDER_TRANSFERS" },
    });
    return "review";
  }
  return "unmatched";
}
