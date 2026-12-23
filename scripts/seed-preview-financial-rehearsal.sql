-- Run only on the verified isolated Preview Neon project after fixture approval.
-- Creates catalog fixtures only. Checkout creates each separate sandbox order.
BEGIN;

DO $rehearsal$
DECLARE
  vendor_one text;
  vendor_two text;
BEGIN
  IF current_database() <> 'neondb' OR NOT EXISTS (
    SELECT 1 FROM "Order"
    WHERE "orderNumber" = 1001 AND status = 'paid' AND "amountTotal" = 7200
      AND "stripeSessionId" LIKE 'cs\_test\_%'
      AND "riskPolicy"->>'marketTimeZone' = 'UTC'
  ) THEN
    RAISE EXCEPTION 'Expected the isolated Preview purchase reference.';
  END IF;

  SELECT id INTO STRICT vendor_one FROM "Vendor"
    WHERE email = 'oiab-preview-vendor-one+clerk_test@example.com'
      AND "stripeAccountId" = 'acct_1Un0A0D7dkWOv5rY'
      AND lower(status) = 'approved' AND "stripeTransfersActive" AND NOT "settlementSuspended";
  SELECT id INTO STRICT vendor_two FROM "Vendor"
    WHERE email = 'oiab-preview-vendor-two+clerk_test@example.com'
      AND "stripeAccountId" = 'acct_1UpfFeD4pKUBxMnK'
      AND lower(status) = 'approved' AND "stripeTransfersActive" AND NOT "settlementSuspended";

  IF EXISTS (
    SELECT 1 FROM "OrderItem" WHERE "bundleId" IN
      ('oiab-finance-a-one', 'oiab-finance-a-two', 'oiab-finance-b-two')
  ) THEN
    RAISE EXCEPTION 'A rehearsal order already exists. Reconcile it before proceeding.';
  END IF;

  INSERT INTO "Bundle" (id, "vendorId", title, description, occasion, price, stock, image, published)
  VALUES
    ('oiab-finance-a-one', vendor_one, 'Finance A · Vendor One', 'Preview finance rehearsal fixture.', 'CASUAL', 5000, 1, '/outfits/cas-1.jpg', true),
    ('oiab-finance-a-two', vendor_two, 'Finance A · Vendor Two', 'Preview finance rehearsal fixture.', 'CASUAL', 3000, 1, '/outfits/cas-2.jpg', true),
    ('oiab-finance-b-two', vendor_two, 'Finance B · Vendor Two', 'Preview finance rehearsal fixture.', 'CASUAL', 3000, 2, '/outfits/cas-2.jpg', true)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO "PromoCode" (id, code, description, "percentOff", "maxUses", "isActive", "updatedAt")
  VALUES ('oiab-finance-a-promo', 'PREVIEWFINA10', 'One-use Preview finance test discount.', 10, 1, true, now())
  ON CONFLICT DO NOTHING;

  IF (SELECT count(*) FROM "Bundle" b
      WHERE b.published AND b."isActive" AND b."reservedStock" = 0 AND (
        (b.id = 'oiab-finance-a-one' AND b."vendorId" = vendor_one AND b.price = 5000 AND b.stock = 1) OR
        (b.id = 'oiab-finance-a-two' AND b."vendorId" = vendor_two AND b.price = 3000 AND b.stock = 1) OR
        (b.id = 'oiab-finance-b-two' AND b."vendorId" = vendor_two AND b.price = 3000 AND b.stock = 2)
      )) <> 3 OR NOT EXISTS (
        SELECT 1 FROM "PromoCode"
        WHERE id = 'oiab-finance-a-promo' AND code = 'PREVIEWFINA10'
          AND "vendorId" IS NULL AND "amountOffCents" IS NULL AND "percentOff" = 10
          AND "maxUses" = 1 AND "usedCount" = 0 AND "reservedUses" = 0 AND "isActive"
          AND "startsAt" IS NULL AND "expiresAt" IS NULL
      ) THEN
    RAISE EXCEPTION 'Rehearsal fixture collision or state changed.';
  END IF;
END
$rehearsal$;

SELECT id, title, price AS price_cents, stock
FROM "Bundle" WHERE id IN ('oiab-finance-a-one', 'oiab-finance-a-two', 'oiab-finance-b-two')
ORDER BY id;

COMMIT;
