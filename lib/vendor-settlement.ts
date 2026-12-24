import { approvedVendorStatus } from "@/lib/authorization";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { hasOpenReturn, marketDayStart, recordedPolicy, transfersSuspended, type MarketTimeZone } from "@/lib/financial-policy";
import { refreshConnectCapabilities } from "@/lib/connect-capabilities";

const SAFE_RETRY_MS = 20 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;
const RELEASE_STATES = ["PENDING", "RETRY", "PROCESSING", "BLOCKED"];

export type SettlementPolicy = { anchor: "payment" | "delivery"; delayHours: number };

export function settlementPolicy(): SettlementPolicy | null {
  const anchor = process.env.MARKETPLACE_SETTLEMENT_ANCHOR;
  const delay = process.env.MARKETPLACE_SETTLEMENT_DELAY_HOURS;
  if (
    (anchor !== "payment" && anchor !== "delivery") ||
    !delay || !/^\d{1,4}$/.test(delay) ||
    process.env.MARKETPLACE_SETTLEMENT_PROCESSING_FEES !== "platform" ||
    process.env.MARKETPLACE_SETTLEMENT_SHIPPING_PROCEEDS !== "hold" ||
    process.env.MARKETPLACE_NEGATIVE_BALANCE_RECOVERY !== "manual"
  ) return null;

  return { anchor, delayHours: Number(delay) };
}

export function stripeId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

function failedCode(error: unknown) {
  if (typeof error !== "object" || !error) return "STRIPE_UNCERTAIN";
  const code = "code" in error ? error.code : null;
  return typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : "STRIPE_UNCERTAIN";
}

async function eligibility(
  orderId: string,
  vendorId: string,
  paidAt: Date,
  policy: SettlementPolicy,
  requireVerified = false,
  marketTimeZone?: MarketTimeZone,
) {
  let anchor = paidAt;
  if (policy.anchor === "delivery") {
    const items = await prisma.orderItem.findMany({
      where: { orderId, vendorId },
      select: {
        quantity: true,
        shipmentLines: {
          where: { shipment: { orderId, vendorId, deliveredAt: { not: null }, status: "DELIVERED", ...(requireVerified ? { carrierVerifiedAt: { not: null } } : {}) } },
          select: { quantity: true, shipment: { select: { deliveredAt: true } } },
        },
      },
    });
    if (!items.length || items.some((item) => item.shipmentLines.reduce((sum, line) => sum + line.quantity, 0) !== item.quantity)) return null;
    anchor = new Date(Math.max(anchor.getTime(), ...items.flatMap((item) =>
      item.shipmentLines.map((line) => line.shipment.deliveredAt!.getTime())
    )));
  }
  if (requireVerified) return marketDayStart(anchor, policy.delayHours / 24, marketTimeZone);
  return new Date(anchor.getTime() + policy.delayHours * 60 * 60_000);
}

export async function recordVendorTransfer(transferId: string, external: Stripe.Transfer) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.vendorTransfer.findUnique({ where: { id: transferId }, include: { order: true } });
    if (!row || row.order.settlementType !== "PLATFORM" || !row.order.checkoutHoldId) return "ignored";
    if (
      external.livemode ||
      external.metadata?.marketplacePayableId !== row.id ||
      stripeId(external.destination) !== row.destinationAccountId ||
      stripeId(external.source_transaction) !== row.sourceChargeId ||
      external.transfer_group !== row.transferGroup ||
      external.amount !== row.transferAmountCents || external.currency !== row.currency ||
      (row.stripeTransferId && row.stripeTransferId !== external.id)
    ) {
      await tx.vendorTransfer.update({
        where: { id: row.id },
        data: { status: "REVIEW", lastErrorCode: "PROVIDER_MISMATCH", leaseToken: null, leaseUntil: null },
      });
      return "review";
    }

    const reversedCents = Math.max(row.reversedCents, external.amount_reversed);
    const status = reversedCents === 0 ? "TRANSFERRED" : reversedCents === external.amount ? "REVERSED" : "PARTIAL_REVERSAL";
    const changed = await tx.vendorTransfer.updateMany({
      where: { id: row.id, reversedCents: { lte: reversedCents }, OR: [{ stripeTransferId: null }, { stripeTransferId: external.id }] },
      data: {
        stripeTransferId: external.id, status,
        reversedCents, lastReconciledAt: new Date(), settledAt: row.settledAt ?? new Date(external.created * 1000),
        leaseToken: null, leaseUntil: null, nextAttemptAt: null, lastErrorCode: null,
      },
    });

    if (!changed.count) {
      const current = await tx.vendorTransfer.findUniqueOrThrow({ where: { id: row.id } });
      if (current.stripeTransferId && current.stripeTransferId !== external.id) {
        await tx.vendorTransfer.update({
          where: { id: row.id },
          data: { status: "REVIEW", lastErrorCode: "DUPLICATE_PROVIDER_TRANSFERS" },
        });
        return "review";
      }
      return "unchanged";
    }
    if (reversedCents === 0) {
      await tx.orderItem.updateMany({
        where: { orderId: row.orderId, vendorId: row.vendorId, payoutStatus: "PENDING" },
        data: { payoutStatus: "PAID", paidAt: new Date(external.created * 1000) },
      });
    }
    return status.toLowerCase();
  });
}

export async function processVendorTransfer(
  stripe: Stripe,
  id: string,
  policy: SettlementPolicy,
  now = new Date(),
  eligibilityTime = now,
) {
  const token = randomUUID();
  const claimed = await prisma.vendorTransfer.updateMany({
    where: {
      id, status: { in: RELEASE_STATES }, stripeTransferId: null,
      AND: [
        { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      ],
    },
    data: { status: "PROCESSING", leaseToken: token, leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return "unchanged";

  const row = await prisma.vendorTransfer.findUniqueOrThrow({
    where: { id }, include: { order: true, vendor: true },
  });
  const order = row.order;
  const finish = async (status: string, code: string, delay = 0) => {
    const changed = await prisma.vendorTransfer.updateMany({
      where: { id, leaseToken: token },
      data: {
        status, lastErrorCode: code, leaseToken: null, leaseUntil: null,
        nextAttemptAt: delay ? new Date(now.getTime() + delay) : null,
      },
    });
    if (changed.count && code !== row.lastErrorCode && ["REVIEW", "RETRY"].includes(status)) {
      await prisma.financialAudit.create({ data: {
        actorId: "settlement-worker", kind: "TRANSFER_ALERT", subjectId: id, detail: { status, code },
      } });
    }
    return status.toLowerCase();
  };

  if (order.settlementType !== "PLATFORM" || !order.checkoutHoldId || !order.stripePaymentId || order.status !== "paid") {
    return finish("REVIEW", "LEGACY_OR_INELIGIBLE_ORDER");
  }

  try {
    // Reconcile before evaluating current release policy, including when a previous call timed out.
    const group = `hold_${order.checkoutHoldId}`;
    if (row.attempts > 0) {
      const matches = [];
      for await (const transfer of stripe.transfers.list({ transfer_group: group, limit: 100 })) {
        if (transfer.metadata?.marketplacePayableId === row.id) matches.push(transfer);
      }
      if (matches.length > 1) return finish("REVIEW", "DUPLICATE_PROVIDER_TRANSFERS");
      if (matches.length === 1) return recordVendorTransfer(row.id, matches[0]);
      if (row.firstSentAt && now.getTime() - row.firstSentAt.getTime() >= SAFE_RETRY_MS) {
        return finish("REVIEW", "IDEMPOTENCY_WINDOW_ELAPSED");
      }
    }

    if (!row.amountCents) return finish("REFUNDED", "NO_VENDOR_PROCEEDS");
    if (order.settlementRisk) return finish("REVIEW", "ORDER_HAS_FINANCIAL_RISK");
    if (order.stripeRefundedCents > 0) {
      const refunds = await prisma.orderRefund.aggregate({
        where: { orderId: order.id, status: "SUCCEEDED" },
        _sum: { merchandiseCents: true, shippingCents: true, taxCents: true },
      });
      const total = (refunds._sum.merchandiseCents ?? 0) + (refunds._sum.shippingCents ?? 0) + (refunds._sum.taxCents ?? 0);
      const recovery = await prisma.vendorRecovery.findFirst({
        where: { vendorId: row.vendorId, status: "OUTSTANDING",
          refundId: { in: (await prisma.orderRefund.findMany({ where: { orderId: order.id }, select: { id: true } })).map(({ id }) => id) } },
      });
      if (total !== order.stripeRefundedCents || recovery) return finish("REVIEW", "REFUND_RECONCILIATION_REQUIRED");
    }
    if (await transfersSuspended(row.vendorId)) return finish("BLOCKED", "EMERGENCY_SUSPENSION", 5 * 60_000);
    if (await hasOpenReturn(order.id, row.vendorId)) return finish("BLOCKED", "OPEN_RETURN", 15 * 60_000);
    const terms = recordedPolicy(order.riskPolicy);
    if (order.riskPolicy !== null && !terms) return finish("REVIEW", "INVALID_PURCHASE_POLICY");
    const releasePolicy = terms ? { anchor: "delivery" as const, delayHours: terms.settlementDays * 24 } : policy;
    const readyAt = await eligibility(order.id, row.vendorId, order.createdAt, releasePolicy, Boolean(terms), terms?.marketTimeZone);
    await prisma.vendorTransfer.updateMany({ where: { id, leaseToken: token }, data: { eligibleAt: readyAt } });
    if (!readyAt) return finish("BLOCKED", "WAITING_FOR_DELIVERY", 15 * 60_000);
    if (readyAt > eligibilityTime) return finish("PENDING", "WAITING_FOR_RELEASE", Math.max(0, readyAt.getTime() - now.getTime()));

    const target = row.destinationAccountId ?? row.vendor.stripeAccountId;
    if (!target || row.vendor.status.toLowerCase() !== "approved" || target !== row.vendor.stripeAccountId) {
      return finish("BLOCKED", "VENDOR_ACCOUNT_UNAVAILABLE", 15 * 60_000);
    }
    const account = await refreshConnectCapabilities(stripe, target);
    if (account.capabilities?.transfers !== "active") {
      return finish("BLOCKED", "TRANSFERS_CAPABILITY_INACTIVE", 15 * 60_000);
    }

    const intent = await stripe.paymentIntents.retrieve(order.stripePaymentId, { expand: ["latest_charge.balance_transaction"] });
    const charge = intent.latest_charge;
    if (
      intent.livemode || intent.status !== "succeeded" || intent.transfer_data?.destination ||
      intent.transfer_group !== group || intent.metadata.holdId !== order.checkoutHoldId ||
      !charge || typeof charge === "string" || charge.livemode || !charge.paid || !charge.captured ||
      charge.transfer_data?.destination || charge.transfer || charge.currency !== row.currency ||
      charge.amount_captured !== order.amountTotal || (row.sourceChargeId && row.sourceChargeId !== charge.id)
    ) return finish("REVIEW", "SOURCE_CHARGE_UNVERIFIED");
    const balance = charge.balance_transaction;
    if (balance && typeof balance !== "string" && balance.currency === row.currency) {
      await prisma.order.updateMany({
        where: { id: order.id, stripePaymentId: intent.id }, data: { stripeFeeCents: balance.fee, stripeFeeObservedAt: new Date() },
      });
    }
    if (charge.disputed || charge.amount_refunded !== order.stripeRefundedCents || charge.outcome?.risk_level === "highest" || charge.review) return finish("REVIEW", "SOURCE_CHARGE_HAS_FINANCIAL_RISK");

    // Recheck the database after provider reads. Keep the original request immutable on retries.
    const amount = row.transferAmountCents ?? row.amountCents;
    if (await transfersSuspended(row.vendorId) || await hasOpenReturn(order.id, row.vendorId)) {
      return finish("BLOCKED", "HOLD_BEFORE_TRANSFER", 5 * 60_000);
    }
    const prepared = await prisma.vendorTransfer.updateMany({
      where: {
        id, leaseToken: token, amountCents: row.amountCents, leaseUntil: { gt: new Date() },
        order: { settlementRisk: null, stripeRefundedCents: order.stripeRefundedCents, status: "paid" },
        vendor: { stripeAccountId: target, settlementSuspended: false, status: approvedVendorStatus },
      },
      data: {
        sourceChargeId: charge.id, destinationAccountId: target, transferGroup: group,
        transferAmountCents: amount, firstSentAt: row.firstSentAt ?? now,
        attempts: { increment: 1 },
      },
    });
    if (!prepared.count) return finish("REVIEW", "ORDER_CHANGED_BEFORE_TRANSFER");

    try {
      const transfer = await stripe.transfers.create({
        amount, currency: row.currency, destination: target,
        source_transaction: charge.id, transfer_group: group,
        metadata: { marketplacePayableId: row.id },
      }, { idempotencyKey: row.requestGeneration ? `${row.idempotencyKey}:${row.requestGeneration}` : row.idempotencyKey });
      return await recordVendorTransfer(id, transfer);
    } catch (error) {
      const code = failedCode(error);
      // Only a definitive Stripe 400 rejection can start a fresh provider key.
      if (code === "balance_insufficient" && typeof error === "object" && error &&
          "statusCode" in error && error.statusCode === 400) {
        await prisma.vendorTransfer.updateMany({
          where: { id, leaseToken: token },
          data: { firstSentAt: null, requestGeneration: { increment: 1 } },
        });
      }
      const retryDelay = Math.min(60, 2 ** Math.min(row.attempts, 5)) * 60_000;
      return finish("RETRY", code, retryDelay);
    }
  } catch (error) {
    return finish("RETRY", failedCode(error), 5 * 60_000);
  }
}
