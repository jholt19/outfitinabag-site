-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "stripeFeeObservedAt" TIMESTAMP(3), ADD COLUMN "stripeFeeCheckedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "RecoveryPlan" (
    "id" TEXT NOT NULL,
    "recoveryId" TEXT NOT NULL,
    "payableId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PROPOSED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecoveryPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecoveryPlan_payableId_idx" ON "RecoveryPlan"("payableId");

-- CreateIndex
CREATE UNIQUE INDEX "RecoveryPlan_recoveryId_payableId_key" ON "RecoveryPlan"("recoveryId", "payableId");


-- One row per source and category. Receipts take precedence over derived return entries.
CREATE VIEW "MarketplaceJournal" AS
SELECT o.id AS "sourceId", o.id AS "orderId", NULL::text AS "vendorId", o.currency,
       x.kind, x.amount::bigint AS "amountCents", o."createdAt" AS "occurredAt"
FROM "Order" o
CROSS JOIN LATERAL (VALUES
    ('MERCHANDISE_GROSS', o."merchandiseCents"::bigint + o."discountCents"),
    ('MERCHANDISE_DISCOUNT', o."discountCents"::bigint),
    ('PLATFORM_COMMISSION', o."platformFeeCents"::bigint),
    ('VENDOR_EARNED', o."vendorTotalCents"::bigint),
    ('SHIPPING_COLLECTED', o."shippingCents"::bigint),
    ('TAX_COLLECTED', o."taxCents"::bigint),
    ('PROCESSING_FEE', CASE WHEN o."stripeFeeObservedAt" IS NOT NULL THEN o."stripeFeeCents"::bigint END)
) x(kind, amount)
WHERE o.status = 'paid' AND o."financialVersion" IS NOT NULL
  AND o."merchandiseCents" IS NOT NULL AND o.currency IS NOT NULL AND x.amount IS NOT NULL
UNION ALL
SELECT t.id, t."orderId", t."vendorId", t.currency,
       CASE WHEN t."stripeTransferId" IS NULL THEN 'TRANSFER_PENDING' ELSE 'TRANSFER_COMPLETED' END,
       (CASE WHEN t."stripeTransferId" IS NULL THEN t."amountCents" ELSE COALESCE(t."transferAmountCents", t."amountCents") END)::bigint,
       COALESCE(t."settledAt", t."createdAt")
FROM "VendorTransfer" t
WHERE t.status NOT IN ('CANCELLED', 'REFUNDED')
UNION ALL
SELECT t.id, t."orderId", t."vendorId", t.currency, 'TRANSFER_REVERSED', t."reversedCents"::bigint, t."updatedAt"
FROM "VendorTransfer" t
WHERE t."stripeTransferId" IS NOT NULL AND t."reversedCents" > 0
UNION ALL
SELECT r.id, r."orderId", NULL::text, r.currency, x.kind, x.amount, r."createdAt"
FROM "OrderRefund" r
CROSS JOIN LATERAL (VALUES
    ('CUSTOMER_REFUND', r."merchandiseCents"::bigint + r."shippingCents" + r."taxCents"),
    ('COMMISSION_REFUNDED', r."commissionCents"::bigint),
    ('VENDOR_ENTITLEMENT_REFUNDED', r."merchandiseCents"::bigint - r."commissionCents"),
    ('SHIPPING_REFUNDED', r."shippingCents"::bigint),
    ('TAX_REFUNDED', r."taxCents"::bigint)
) x(kind, amount)
WHERE r.status = 'SUCCEEDED' AND r."stripeRefundId" IS NOT NULL
UNION ALL
SELECT d."stripeDisputeId", d."orderId", NULL::text, d.currency,
       CASE WHEN d.status = 'lost' THEN 'CHARGEBACK_LOST' ELSE 'DISPUTE_OPEN' END,
       d."amountCents"::bigint, d."checkedAt"
FROM "PaymentDispute" d
WHERE d.status NOT IN ('won', 'warning_closed')
UNION ALL
SELECT v.id, r."orderId", v."vendorId", v.currency, 'VENDOR_RECOVERY_OUTSTANDING', v."amountCents"::bigint, v."createdAt"
FROM "VendorRecovery" v
JOIN "OrderRefund" r ON r.id = v."refundId"
WHERE v.status = 'OUTSTANDING';

CREATE VIEW "MarketplaceReconciliationException" AS
SELECT o.id AS "orderId", o."orderNumber", o."createdAt", x.code
FROM "Order" o
CROSS JOIN LATERAL (VALUES
  ('HISTORICAL_OR_UNVERSIONED', o."financialVersion" IS NULL AND o.status = 'paid'),
  ('LEGACY_DESTINATION_CHARGE', o."settlementType" = 'DESTINATION'),
  ('PAYMENT_RECORDED_AS_EXCEPTION', o.status = 'paid_exception'),
  ('STRIPE_FEE_MISSING', o.status = 'paid' AND o."stripePaymentId" IS NOT NULL AND o."stripeFeeObservedAt" IS NULL),
  ('ORDER_ALLOCATION_MISMATCH', o."financialVersion" IS NOT NULL AND (
      o."merchandiseCents" IS NULL OR o."shippingCents" IS NULL OR o."taxCents" IS NULL
      OR o."amountTotal" IS NULL OR o."merchandiseCents"::bigint + o."shippingCents" + o."taxCents" <> o."amountTotal"
      OR o."platformFeeCents"::bigint + o."vendorTotalCents" <> o."merchandiseCents"
  )),
  ('PROVIDER_REFUND_MISMATCH', o."stripeRefundedCents" <> (
      SELECT COALESCE(SUM(r."merchandiseCents"::bigint + r."shippingCents" + r."taxCents"), 0)
      FROM "OrderRefund" r WHERE r."orderId" = o.id AND r.status = 'SUCCEEDED' AND r."stripeRefundId" IS NOT NULL
  ))
) x(code, detected)
WHERE x.detected
UNION ALL
SELECT o.id, o."orderNumber", o."createdAt", 'TRANSFER_' || COALESCE(t."lastErrorCode", t.status)
FROM "VendorTransfer" t JOIN "Order" o ON o.id = t."orderId"
WHERE t.status IN ('REVIEW', 'BLOCKED', 'RETRY')
UNION ALL
SELECT o.id, o."orderNumber", o."createdAt", 'REFUND_' || COALESCE(r."failureCode", r.status)
FROM "OrderRefund" r JOIN "Order" o ON o.id = r."orderId"
WHERE r.status IN ('REVIEW', 'FAILED', 'RETRY')
UNION ALL
SELECT o.id, o."orderNumber", o."createdAt", 'REVERSAL_' || COALESCE(v."failureCode", v.status)
FROM "TransferReversal" v JOIN "OrderRefund" r ON r.id = v."refundId" JOIN "Order" o ON o.id = r."orderId"
WHERE v.status = 'RECOVERY_REVIEW';
