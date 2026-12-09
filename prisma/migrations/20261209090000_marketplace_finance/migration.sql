BEGIN;

-- Serialize initialization with concurrent inserts while existing numbers are read.
LOCK TABLE "Order" IN ACCESS EXCLUSIVE MODE;
CREATE SEQUENCE "order_number_seq" AS INTEGER START WITH 1001;
SELECT setval('order_number_seq', GREATEST(COALESCE(MAX("orderNumber"), 1000), 1000) + 1, false)
FROM "Order";
ALTER SEQUENCE "order_number_seq" OWNED BY "Order"."orderNumber";

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "financialVersion" INTEGER,
ADD COLUMN     "merchandiseCents" INTEGER,
ADD COLUMN     "paymentKey" TEXT,
ADD COLUMN     "settlementType" TEXT,
ADD COLUMN     "shippingCents" INTEGER,
ADD COLUMN     "taxCents" INTEGER,
ALTER COLUMN "orderNumber" SET DEFAULT nextval('order_number_seq'::regclass);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "commissionCents" INTEGER,
ADD COLUMN     "discountCents" INTEGER,
ADD COLUMN     "merchandiseCents" INTEGER,
ADD COLUMN     "stripeLineItemId" TEXT;

-- CreateTable
CREATE TABLE "PaymentEvent" (
    "stripeEventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "objectId" TEXT NOT NULL,
    "liveMode" BOOLEAN NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" TEXT,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("stripeEventId")
);

-- CreateTable
CREATE TABLE "VendorTransfer" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "stripeTransferId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "eligibleAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferReversal" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "stripeReversalId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "TransferReversal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shipment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "carrier" TEXT,
    "trackingNumber" TEXT,
    "shippedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentLine" (
    "shipmentId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "ShipmentLine_pkey" PRIMARY KEY ("shipmentId","orderItemId")
);

-- CreateTable
CREATE TABLE "ReturnRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReturnRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnLine" (
    "returnRequestId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "ReturnLine_pkey" PRIMARY KEY ("returnRequestId","shipmentId","orderItemId")
);

-- CreateTable
CREATE TABLE "OrderRefund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "returnRequestId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "stripeRefundId" TEXT,
    "merchandiseCents" INTEGER NOT NULL,
    "commissionCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundLine" (
    "refundId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "merchandiseCents" INTEGER NOT NULL,
    "commissionCents" INTEGER NOT NULL,

    CONSTRAINT "RefundLine_pkey" PRIMARY KEY ("refundId","orderItemId")
);

-- CreateIndex
CREATE INDEX "PaymentEvent_objectId_idx" ON "PaymentEvent"("objectId");

-- CreateIndex
CREATE INDEX "PaymentEvent_orderId_idx" ON "PaymentEvent"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "VendorTransfer_idempotencyKey_key" ON "VendorTransfer"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "VendorTransfer_stripeTransferId_key" ON "VendorTransfer"("stripeTransferId");

-- CreateIndex
CREATE INDEX "VendorTransfer_status_eligibleAt_idx" ON "VendorTransfer"("status", "eligibleAt");

-- CreateIndex
CREATE INDEX "VendorTransfer_vendorId_idx" ON "VendorTransfer"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "VendorTransfer_orderId_vendorId_key" ON "VendorTransfer"("orderId", "vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "TransferReversal_idempotencyKey_key" ON "TransferReversal"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "TransferReversal_stripeReversalId_key" ON "TransferReversal"("stripeReversalId");

-- CreateIndex
CREATE INDEX "TransferReversal_refundId_idx" ON "TransferReversal"("refundId");

-- CreateIndex
CREATE UNIQUE INDEX "TransferReversal_transferId_refundId_key" ON "TransferReversal"("transferId", "refundId");

-- CreateIndex
CREATE INDEX "Shipment_orderId_vendorId_idx" ON "Shipment"("orderId", "vendorId");

-- CreateIndex
CREATE INDEX "Shipment_vendorId_idx" ON "Shipment"("vendorId");

-- CreateIndex
CREATE INDEX "ShipmentLine_orderItemId_idx" ON "ShipmentLine"("orderItemId");

-- CreateIndex
CREATE INDEX "ReturnRequest_orderId_idx" ON "ReturnRequest"("orderId");

-- CreateIndex
CREATE INDEX "ReturnLine_shipmentId_orderItemId_idx" ON "ReturnLine"("shipmentId", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderRefund_idempotencyKey_key" ON "OrderRefund"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "OrderRefund_stripeRefundId_key" ON "OrderRefund"("stripeRefundId");

-- CreateIndex
CREATE INDEX "OrderRefund_orderId_idx" ON "OrderRefund"("orderId");

-- CreateIndex
CREATE INDEX "OrderRefund_returnRequestId_idx" ON "OrderRefund"("returnRequestId");

-- CreateIndex
CREATE INDEX "RefundLine_orderItemId_idx" ON "RefundLine"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_paymentKey_key" ON "Order"("paymentKey");

-- CreateIndex
CREATE INDEX "Order_clerkUserId_idx" ON "Order"("clerkUserId");

-- CreateIndex
CREATE INDEX "Order_stripePaymentId_idx" ON "Order"("stripePaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_stripeLineItemId_key" ON "OrderItem"("stripeLineItemId");

-- AddForeignKey
ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorTransfer" ADD CONSTRAINT "VendorTransfer_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorTransfer" ADD CONSTRAINT "VendorTransfer_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferReversal" ADD CONSTRAINT "TransferReversal_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "VendorTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferReversal" ADD CONSTRAINT "TransferReversal_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "OrderRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentLine" ADD CONSTRAINT "ShipmentLine_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_returnRequestId_fkey" FOREIGN KEY ("returnRequestId") REFERENCES "ReturnRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_shipmentId_orderItemId_fkey" FOREIGN KEY ("shipmentId", "orderItemId") REFERENCES "ShipmentLine"("shipmentId", "orderItemId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRefund" ADD CONSTRAINT "OrderRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRefund" ADD CONSTRAINT "OrderRefund_returnRequestId_fkey" FOREIGN KEY ("returnRequestId") REFERENCES "ReturnRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLine" ADD CONSTRAINT "RefundLine_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "OrderRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundLine" ADD CONSTRAINT "RefundLine_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "VendorTransfer" ADD CHECK ("amountCents" >= 0);
ALTER TABLE "TransferReversal" ADD CHECK ("amountCents" > 0);
ALTER TABLE "ShipmentLine" ADD CHECK ("quantity" > 0);
ALTER TABLE "ReturnLine" ADD CHECK ("quantity" > 0);
ALTER TABLE "OrderRefund" ADD CHECK (
    "merchandiseCents" >= "commissionCents" AND "commissionCents" >= 0
    AND "shippingCents" >= 0 AND "taxCents" >= 0
);
ALTER TABLE "RefundLine" ADD CHECK (
    "quantity" > 0 AND "merchandiseCents" >= "commissionCents" AND "commissionCents" >= 0
);

COMMIT;
