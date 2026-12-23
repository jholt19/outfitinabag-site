# Stripe sandbox financial rehearsal

Use the restricted reconciliation Preview, its isolated Neon database, and the existing Stripe sandbox platform and two approved synthetic vendors. Order #1001 is a read-only reference. Keep automatic recovery offsets, reserve funding, and recurring jobs disabled.

## Prepare and reconcile

1. Confirm Vercel Authentication has zero bypasses, the deployed admin status reports test Stripe and a verified Preview shipping key, and the Neon branch and known sandbox vendor accounts match the rehearsal.
2. After approval for the rehearsal, run [the catalog fixture seed](../scripts/seed-preview-financial-rehearsal.sql) in the verified Preview Neon SQL Editor. It creates three dedicated bundles and a one-use discount. It guards the vendor accounts and #1001, rejects conflicts, and never creates a paid order.
3. Before each approved checkout verify the exact merchandise amounts below, sandbox mode, and zero shipping and tax. The existing buyer can use the normal checkout flow with a clean bag. Create orders A and B separately. Verify each paid Checkout Session, its source charge and transfer group, and its exact fixture bundle IDs before authorizing any payable or refund.
4. Run [the read-only reconciliation](../scripts/reconcile-preview-financial-rehearsal.sql) before and after each approved operation. Compare the journal and provider IDs against Stripe sandbox. Keep #1001 paid at $72, with $14.40 commission and pending payables of $36 and $21.60, no refunds or transfers, both original bundles at stock one and no reserves, and one use of its original promo.

## Proposed amounts and sequence

All amounts are USD. Approval must be separate from preparing this plan.

| Step | Order A · two vendors | Order B · post-settlement |
| --- | --- | --- |
| Paid Checkout | One $50 Vendor One bundle and one $30 Vendor Two bundle; use `PREVIEWFINA10`. Charge $72. Commission $14.40. Vendor shares $36 and $21.60. | Two units of the dedicated $30 Vendor Two bundle, without a promo. Charge $60. Commission $12. Vendor share $48. |
| Early and vendor-specific holds | Before day 15 make no transfer. Open an authorized return for Vendor One before its cutoff. At the approved eligibility boundary, Vendor One stays held and Vendor Two may receive one $21.60 transfer. | Make no transfer before its own verified-delivery eligibility. At the boundary Vendor Two may receive one $48 transfer. |
| Refund | Inspect and approve Vendor One's one returned line before paying that vendor. Refund $45 merchandise, reverse $9 commission, reduce Vendor One's $36 entitlement to zero. Vendor Two retains $21.60. No reversal. | After the $48 transfer, refund one $30 unit. Reverse $6 commission and $24 of Vendor Two entitlement, then execute one $24 reversal against that exact transfer. Vendor Two retains $24. |
| Reconcile/replay | Customer retained charge $27, net merchandise commission $5.40 before fees. One refund and one transfer. | Customer retained charge $30, net merchandise commission $6 before fees. One refund, one transfer, one reversal. |

Use the existing return, inspection, refund execution, and reconciliation paths. Replay the same provider events and assert unchanged amounts, IDs, counts, and quantity. Keep the insufficient-balance reversal failure in the mocked suite.

## Eligibility without waiting or rewriting history

Current coverage uses a controlled clock against disposable PostgreSQL and mock Stripe. For subsequent real sandbox testing, prepare a one-off local runner under separate review. It must inject a clock **only into the eligibility comparison** for the exact newly approved payable IDs and matching sandbox charge, currency, amount, source, and destination. Keep operational time real for leases, retry and idempotency windows, provider observations, and audit timestamps. The existing worker's `now` argument also drives leases and retry timing, so passing it a future date for real provider requests is not the rehearsal design.

The runner should require the pinned isolated Preview Neon identity, the expected Stripe sandbox platform and a test key, authenticated administrator approval recorded for each approved scope, and an explicit bounded allowlist of operations and amounts. Preserve the usual proof, vendor-specific holds, and global suspension checks. Keep it outside the web application and scheduler. There is no runtime override or provider-write runner in this change. If that narrowly scoped runner is not approved, keep boundary testing mocked and use the real calendar for any eventual sandbox transfer.
