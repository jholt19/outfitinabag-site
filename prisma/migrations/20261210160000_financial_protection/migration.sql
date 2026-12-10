-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "riskPolicy" JSONB;

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "proposedReserveBps" INTEGER,
ADD COLUMN     "riskTier" TEXT NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "salesLimitCents" INTEGER,
ADD COLUMN     "settlementSuspended" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "carrierEvidence" TEXT,
ADD COLUMN     "carrierVerifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ReturnRequest" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "shipBy" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "FinancialControl" (
    "id" TEXT NOT NULL,
    "transfersSuspended" BOOLEAN NOT NULL DEFAULT false,
    "returnDays" INTEGER NOT NULL DEFAULT 14,
    "returnShipDays" INTEGER NOT NULL DEFAULT 7,
    "settlementDays" INTEGER NOT NULL DEFAULT 15,
    "reserveBps" INTEGER NOT NULL DEFAULT 1000,
    "reserveDays" INTEGER NOT NULL DEFAULT 90,

    CONSTRAINT "FinancialControl_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialAudit" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorReserve" (
    "id" TEXT NOT NULL,
    "payableId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "releaseAt" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorReserve_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutVendorExposure" (
    "holdId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckoutVendorExposure_pkey" PRIMARY KEY ("holdId","vendorId")
);

-- CreateIndex
CREATE INDEX "FinancialAudit_createdAt_idx" ON "FinancialAudit"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VendorReserve_payableId_key" ON "VendorReserve"("payableId");

-- CreateIndex
CREATE INDEX "VendorReserve_vendorId_releaseAt_idx" ON "VendorReserve"("vendorId", "releaseAt");

-- CreateIndex
CREATE INDEX "CheckoutVendorExposure_vendorId_createdAt_idx" ON "CheckoutVendorExposure"("vendorId", "createdAt");

-- AddForeignKey
ALTER TABLE "CheckoutVendorExposure" ADD CONSTRAINT "CheckoutVendorExposure_holdId_fkey" FOREIGN KEY ("holdId") REFERENCES "CheckoutHold"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

