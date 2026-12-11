-- AlterTable
ALTER TABLE "TransferReversal" ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "firstAttemptAt" TIMESTAMP(3),
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ReturnRequest" ADD COLUMN     "decisionReason" TEXT,
ADD COLUMN     "evidence" BYTEA,
ADD COLUMN     "evidenceType" TEXT,
ADD COLUMN     "inspection" TEXT,
ADD COLUMN     "instructions" TEXT,
ADD COLUMN     "returnTracking" TEXT;

-- AlterTable
ALTER TABLE "OrderRefund" ADD COLUMN     "executionApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "firstAttemptAt" TIMESTAMP(3),
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CarrierDeliveryEvent" (
    "id" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CarrierDeliveryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentNotice" (
    "key" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "firstAttemptAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "needsReview" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "FulfillmentNotice_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "VendorRecovery" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OUTSTANDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorRecovery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnLedgerEntry" (
    "key" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReturnLedgerEntry_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "VendorRecovery_refundId_vendorId_key" ON "VendorRecovery"("refundId", "vendorId");

-- CreateIndex
CREATE INDEX "ReturnLedgerEntry_currency_kind_idx" ON "ReturnLedgerEntry"("currency", "kind");

