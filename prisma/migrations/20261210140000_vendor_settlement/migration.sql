-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "settlementRisk" TEXT,
ADD COLUMN     "stripeRefundedCents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "stripeCapabilitiesCheckedAt" TIMESTAMP(3),
ADD COLUMN     "stripeOnboardingStartedAt" TIMESTAMP(3),
ADD COLUMN     "stripeTransfersActive" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "VendorTransfer" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "destinationAccountId" TEXT,
ADD COLUMN     "firstSentAt" TIMESTAMP(3),
ADD COLUMN     "lastErrorCode" TEXT,
ADD COLUMN     "lastReconciledAt" TIMESTAMP(3),
ADD COLUMN     "leaseToken" TEXT,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3),
ADD COLUMN     "requestGeneration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reversedCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "sourceChargeId" TEXT,
ADD COLUMN     "transferAmountCents" INTEGER,
ADD COLUMN     "transferGroup" TEXT;

-- AlterTable
ALTER TABLE "OrderRefund" ADD COLUMN     "approvalActorId" TEXT,
ADD COLUMN     "approvedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PaymentDispute" (
    "stripeDisputeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentDispute_pkey" PRIMARY KEY ("stripeDisputeId")
);

-- CreateIndex
CREATE INDEX "PaymentDispute_orderId_status_idx" ON "PaymentDispute"("orderId", "status");

-- CreateIndex
CREATE INDEX "VendorTransfer_nextAttemptAt_idx" ON "VendorTransfer"("nextAttemptAt");

-- AddForeignKey
ALTER TABLE "PaymentDispute" ADD CONSTRAINT "PaymentDispute_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

