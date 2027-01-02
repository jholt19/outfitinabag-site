import { noticeCopy } from "@/lib/notice-content";
import { queueNotice } from "@/lib/fulfillment-notices";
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
  returnRequestId?: string;
  shippingCents?: number;
  taxCents?: number;
}) {
  if (input.quantity < 1 || !Number.isSafeInteger(input.quantity)) throw new Error("Invalid refund quantity.");
  const shippingCents = input.shippingCents ?? 0;
  const taxCents = input.taxCents ?? 0;
  if (![shippingCents, taxCents].every((amount) => Number.isSafeInteger(amount) && amount >= 0) ||
      (shippingCents && process.env.MARKETPLACE_REFUND_SHIPPING !== "admin") ||
      (taxCents && process.env.MARKETPLACE_REFUND_TAX !== "admin")) {
    throw new Error("Shipping or tax refund policy is disabled.");
  }
  return prisma.$transaction(async (tx) => {
    // Serialize allocations and idempotency checks for the same order.
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${input.orderId} FOR UPDATE`;
    const key = `marketplace-refund:${input.orderId}:${input.requestKey}`;
    const prior = await tx.orderRefund.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
    if (prior) {
      if (prior.lines[0]?.orderItemId !== input.orderItemId || prior.lines[0]?.quantity !== input.quantity || prior.shippingCents !== shippingCents || prior.taxCents !== taxCents) {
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
    if (input.returnRequestId) {
      const inspected = await tx.returnRequest.findFirst({
        where: { id: input.returnRequestId, orderId: item.orderId, status: "INSPECTED",
          lines: { some: { orderItemId: item.id, quantity: { gte: input.quantity } } } },
      });
      if (!inspected) throw new Error("Inspection and an eligible quantity are required.");
      await tx.returnRequest.update({ where: { id: inspected.id }, data: { status: "REFUND_APPROVED" } });
    }
    if (shippingCents || taxCents) {
      const allocated = await tx.orderRefund.aggregate({
        where: { orderId: item.orderId, status: { not: "CANCELLED" } },
        _sum: { shippingCents: true, taxCents: true },
      });
      if ((allocated._sum.shippingCents ?? 0) + shippingCents > (item.order.shippingCents ?? 0) ||
          (allocated._sum.taxCents ?? 0) + taxCents > (item.order.taxCents ?? 0)) {
        throw new Error("Shipping or tax refund exceeds the original charge.");
      }
    }
    const used = await tx.refundLine.aggregate({
      where: { orderItemId: item.id, refund: { status: { not: "CANCELLED" } } },
      _sum: { quantity: true },
    });
    const allocation = allocatePartialRefund({
      quantity: item.quantity, merchandiseCents: item.merchandiseCents, commissionCents: item.commissionCents,
    }, used._sum.quantity ?? 0, input.quantity);
    await tx.order.update({ where: { id: input.orderId }, data: { settlementRisk: "REFUND_STAGED" } });
    const staged = await tx.orderRefund.create({
      data: {
        orderId: item.orderId, idempotencyKey: key, status: "APPROVED",
        returnRequestId: input.returnRequestId, executionApproved: Boolean(input.returnRequestId),
        approvalActorId: input.actorId, approvedAt: new Date(),
        merchandiseCents: allocation.merchandiseCents, commissionCents: allocation.commissionCents,
        shippingCents, taxCents, currency: item.order.currency,
        lines: {
          create: {
            orderItemId: item.id, quantity: input.quantity, merchandiseCents: allocation.merchandiseCents,
            commissionCents: allocation.commissionCents,
          },
        },
      },
    });
    if (input.returnRequestId) await tx.financialAudit.create({ data: {
      actorId: input.actorId, kind: "REFUND_APPROVED", subjectId: input.returnRequestId,
      detail: { refundId: staged.id, quantity: input.quantity, merchandiseCents: staged.merchandiseCents },
    } });
    return staged;
  });
}

export async function reconcileCharge(stripe: Stripe, chargeId: string) {
  const charge = await stripe.charges.retrieve(chargeId);
  const paymentId = stripeId(charge.payment_intent);
  if (!paymentId || charge.livemode) return null;
  if (!charge.disputed && !charge.amount_refunded) return null;
  await prisma.order.updateMany({
    where: { stripePaymentId: paymentId, stripeRefundedCents: charge.disputed ? { lte: charge.amount_refunded } : { lt: charge.amount_refunded } },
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
      data: {
        stripeRefundId: refund.id, status,
        // Release the claim atomically so a late worker cannot schedule a retry.
        ...(status === "SUCCEEDED" ? { leaseUntil: null, nextAttemptAt: null, failureCode: null } : {}),
      },
    });
    if (status === "SUCCEEDED") {
      for (const [kind, amountCents] of [
        ["CUSTOMER_REFUND", refund.amount], ["COMMISSION_REVERSED", staged.commissionCents],
        ["VENDOR_MERCHANDISE_REVERSED", staged.merchandiseCents - staged.commissionCents],
      ] as const) {
        await tx.returnLedgerEntry.upsert({
          where: { key: `${refund.id}-${kind}` }, update: {},
          create: { key: `${refund.id}-${kind}`, orderId: staged.orderId, kind, amountCents, currency: refund.currency },
        });
      }
      if (staged.returnRequestId) {
        await tx.returnRequest.update({ where: { id: staged.returnRequestId }, data: { status: "REFUNDED" } });
        await tx.financialAudit.create({ data: {
          actorId: "stripe-reconciliation", kind: "CUSTOMER_REFUND_RECONCILED", subjectId: staged.returnRequestId,
          detail: { refundId: refund.id, amountCents: refund.amount },
        } });
      }
      await queueNotice(tx, `refund-${staged.id}-completed`, staged.order.email, noticeCopy.refund);
      const vendorShares = new Map<string, number>();
      for (const line of staged.lines) {
        const vendorId = line.orderItem.vendorId;
        vendorShares.set(vendorId, (vendorShares.get(vendorId) ?? 0) + line.merchandiseCents - line.commissionCents);
      }
      for (const [vendorId, amountCents] of vendorShares) {
        const transfer = await tx.vendorTransfer.findUnique({
          where: { orderId_vendorId: { orderId: staged.orderId, vendorId } },
        });
        if (!transfer || !amountCents) continue;
        const adjusted = await tx.vendorTransfer.updateMany({
          where: { id: transfer.id, stripeTransferId: null, firstSentAt: null,
            attempts: 0, leaseUntil: null, amountCents: { gte: amountCents } },
          data: { amountCents: { decrement: amountCents } },
        });
        if (adjusted.count) continue;
        await tx.vendorRecovery.upsert({
          where: { refundId_vendorId: { refundId: staged.id, vendorId } }, update: {},
          create: { refundId: staged.id, vendorId, amountCents, currency: staged.currency },
        });
        if (!transfer.stripeTransferId) continue;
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
    if (status === "SUCCEEDED") {
      const totals = await tx.orderRefund.aggregate({
        where: { orderId: staged.orderId, status: "SUCCEEDED" },
        _sum: { merchandiseCents: true, shippingCents: true, taxCents: true },
      });
      const successful = (totals._sum.merchandiseCents ?? 0) + (totals._sum.shippingCents ?? 0) + (totals._sum.taxCents ?? 0);
      const remaining = await tx.orderRefund.count({
        where: { orderId: staged.orderId, status: { notIn: ["SUCCEEDED", "CANCELLED"] } },
      });
      if (!remaining) {
      const released = await tx.order.updateMany({
        where: { id: staged.orderId, stripeRefundedCents: successful, settlementRisk: { in: ["REFUND_REVIEW", "REFUND_STAGED"] } },
        data: { settlementRisk: null },
      });
      if (released.count) await tx.vendorTransfer.updateMany({
        where: { orderId: staged.orderId, stripeTransferId: null, attempts: 0, status: "REVIEW",
          lastErrorCode: { in: ["ORDER_HAS_FINANCIAL_RISK", "SOURCE_CHARGE_HAS_FINANCIAL_RISK", "ORDER_CHANGED_BEFORE_TRANSFER"] } },
        data: { status: "PENDING", nextAttemptAt: null, lastErrorCode: null },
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
    await prisma.$transaction(async (tx) => {
    const changed = await tx.transferReversal.updateMany({
      where: {
        id: reversalId, transferId: payableId, amountCents: reversal.amount,
        transfer: { currency: reversal.currency },
        OR: [{ stripeReversalId: null }, { stripeReversalId: reversal.id }],
        status: { in: ["REVIEW", "SUBMITTED", "RECOVERY_REVIEW"] },
      },
      data: { status: "SUCCEEDED", stripeReversalId: reversal.id,
        leaseUntil: null, nextAttemptAt: null, failureCode: null },
    });
    if (changed.count) {
      const row = await tx.transferReversal.findUniqueOrThrow({ where: { id: reversalId }, include: { transfer: true } });
      await tx.vendorRecovery.updateMany({
        where: { refundId: row.refundId, vendorId: row.transfer.vendorId, amountCents: row.amountCents },
        data: { status: "RECOVERED" },
      });
      await tx.returnLedgerEntry.upsert({
        where: { key: `reversal-${reversal.id}` }, update: {},
        create: { key: `reversal-${reversal.id}`, orderId: row.transfer.orderId,
          kind: "VENDOR_RECOVERED", amountCents: row.amountCents, currency: reversal.currency },
      });
    }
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
