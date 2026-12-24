BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- Report only orders containing dedicated fixtures, plus the read-only reference.
WITH scope AS (
  SELECT o.id, o."orderNumber", o."amountTotal", o.status, o."stripeRefundedCents",
    o."riskPolicy"->>'marketTimeZone' AS market_zone,
    CASE WHEN o."orderNumber" = 1001 THEN 'reference'
         WHEN EXISTS (SELECT 1 FROM "OrderItem" WHERE "orderId" = o.id AND "bundleId" = 'oiab-finance-b-two') THEN 'B'
         ELSE 'A' END AS fixture
  FROM "Order" o
  WHERE o."orderNumber" = 1001 OR EXISTS (
    SELECT 1 FROM "OrderItem" i WHERE i."orderId" = o.id
      AND i."bundleId" IN ('oiab-finance-a-one', 'oiab-finance-a-two', 'oiab-finance-b-two')
  )
)
SELECT s."orderNumber", s.fixture, s.status, s.market_zone,
  s."amountTotal" AS charge_cents, s."stripeRefundedCents" AS refunded_cents,
  (SELECT jsonb_agg(jsonb_build_object(
    'kind', kind, 'entries', entries, 'cents', cents
  ) ORDER BY kind) FROM (
    SELECT kind, count(*) AS entries, sum("amountCents") AS cents
    FROM "MarketplaceJournal" WHERE "orderId" = s.id GROUP BY kind
  ) journal) AS journal,
  (SELECT jsonb_agg(jsonb_build_object(
    'vendor', v.name, 'status', t.status, 'payable_cents', t."amountCents",
    'eligible_at', t."eligibleAt", 'stripe_transfer_id', t."stripeTransferId",
    'reversed_cents', t."reversedCents", 'reason', t."lastErrorCode"
  ) ORDER BY v.name)
  FROM "VendorTransfer" t JOIN "Vendor" v ON v.id = t."vendorId"
  WHERE t."orderId" = s.id) AS payables,
  (SELECT jsonb_agg(jsonb_build_object(
    'status', r.status, 'stripe_refund_id', r."stripeRefundId",
    'merchandise_cents', r."merchandiseCents", 'commission_cents', r."commissionCents"
  ) ORDER BY r.id) FROM "OrderRefund" r WHERE r."orderId" = s.id) AS refunds,
  (SELECT jsonb_agg(jsonb_build_object(
    'status', rr.status, 'cents', rr."amountCents", 'stripe_reversal_id', rr."stripeReversalId"
  ) ORDER BY rr.id)
  FROM "TransferReversal" rr JOIN "VendorTransfer" t ON t.id = rr."transferId"
  WHERE t."orderId" = s.id) AS reversals,
  (SELECT count(*) FROM "VendorReserve" vr
    JOIN "VendorTransfer" t ON t.id = vr."payableId"
    WHERE t."orderId" = s.id) AS reserve_records
FROM scope s ORDER BY s."orderNumber";

SELECT id, stock, "reservedStock" FROM "Bundle"
WHERE id IN ('oiab-preview-two-vendor-one', 'oiab-preview-two-vendor-two',
  'oiab-finance-a-one', 'oiab-finance-a-two', 'oiab-finance-b-two')
ORDER BY id;

SELECT code, "usedCount", "reservedUses" FROM "PromoCode"
WHERE code IN ('PREVIEWTWO10', 'PREVIEWFINA10') ORDER BY code;

-- The three fixture package IDs in carrier-command order.
SELECT o."orderNumber", i."bundleId", s.id AS shipment_id, sl.quantity, s.status,
  s."deliveredAt", s."carrierVerifiedAt",
  count(e.id) AS carrier_event_count,
  bool_or(e.id = 'shippo-sandbox:' || s.id || ':delivered') AS matching_carrier_event
FROM "Shipment" s
JOIN "ShipmentLine" sl ON sl."shipmentId" = s.id
JOIN "OrderItem" i ON i.id = sl."orderItemId"
JOIN "Order" o ON o.id = s."orderId"
LEFT JOIN "CarrierDeliveryEvent" e ON e."shipmentId" = s.id
WHERE i."bundleId" IN ('oiab-finance-a-one', 'oiab-finance-a-two', 'oiab-finance-b-two')
GROUP BY o."orderNumber", i."bundleId", s.id, sl.quantity
ORDER BY i."bundleId";

COMMIT;
