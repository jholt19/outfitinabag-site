-- AlterTable
ALTER TABLE "Bundle" ADD COLUMN     "reservedStock" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "checkoutHoldId" TEXT,
ADD COLUMN     "confirmationClaimedAt" TIMESTAMP(3),
ADD COLUMN     "confirmationSentAt" TIMESTAMP(3),
ADD COLUMN     "exceptionCode" TEXT,
ADD COLUMN     "exceptionResolvedAt" TIMESTAMP(3),
ADD COLUMN     "shippingAddressEncrypted" TEXT;

-- AlterTable
ALTER TABLE "PromoCode" ADD COLUMN     "reservedUses" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "CheckoutHold" (
    "lastCheckedAt" TIMESTAMP(3),
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "activeUserId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'HELD',
    "stripeSessionId" TEXT,
    "stripeCreateAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "CheckoutHold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutHold_activeUserId_key" ON "CheckoutHold"("activeUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutHold_stripeSessionId_key" ON "CheckoutHold"("stripeSessionId");

-- CreateIndex
CREATE INDEX "CheckoutHold_status_expiresAt_idx" ON "CheckoutHold"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_checkoutHoldId_key" ON "Order"("checkoutHoldId");


ALTER TABLE "Bundle" ADD CONSTRAINT "Bundle_reserved_stock_valid"
  CHECK ("reservedStock" >= 0 AND ("reservedStock" = 0 OR stock >= "reservedStock"));
ALTER TABLE "PromoCode" ADD CONSTRAINT "PromoCode_reserved_uses_valid"
  CHECK ("reservedUses" >= 0);
