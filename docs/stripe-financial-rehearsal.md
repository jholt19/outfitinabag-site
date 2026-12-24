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

## Run locally after separate approval

Use Node 24 and the verified checkout of the rehearsal commit. Keep the temporary platform webhook connected to the isolated Preview database for the two normal Checkout payments. Use the existing buyer, vendor and administrator paths to create shipments, verify delivery, and stage approved returns. Confirm the temporary carrier workflow can verify the new shipments before taking either payment. The deployed Shippo rehearsal button is scoped to #1001 and cannot verify the new orders. If there is no approved carrier-evidence path for the new shipments, stop before checkout and review a fixture-scoped local verification step separately.

Run the offline plan any time:

```sh
node scripts/run-financial-rehearsal.mjs --plan
```

For connected commands use a local shell with `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and `STRIPE_SECRET_KEY` loaded from hidden prompts. Keep those values out of shell history and command arguments. The runner pins both Neon hostnames, port, database name, TLS options, schema, Stripe test key type, sandbox platform, and vendor accounts. It verifies both connections against the same reference before using the pooled client. On macOS in zsh, load the three values in a throwaway shell with these hidden prompts, and exit that shell when finished.

```zsh
zsh -f
read -rs 'DATABASE_URL?Pooled Preview Neon URL (hidden): ' && printf '\n'
read -rs 'DATABASE_URL_UNPOOLED?Direct Preview Neon URL (hidden): ' && printf '\n'
read -rs 'STRIPE_SECRET_KEY?Stripe sandbox secret key (hidden): ' && printf '\n'
export DATABASE_URL DATABASE_URL_UNPOOLED STRIPE_SECRET_KEY
```

Set `ORDER_A` and `ORDER_B` to the two verified paid Checkout order numbers before running:

```sh
node scripts/run-financial-rehearsal.mjs --dry-run a-refund "$ORDER_A" "$ORDER_B"
node scripts/run-financial-rehearsal.mjs --execute a-refund "$ORDER_A" "$ORDER_B" --approved-preview-rehearsal
```

After approval, replace the step name and run the dry-run and execute commands one step at a time, in this order:

1. `a-refund` after Vendor One's inspected return and the administrator's approval for one unit. Verify Vendor One's open return and Vendor Two's separate delivery evidence before completing this refund.
2. `a-transfer` after the refund reconciles, with complete carrier-verified Vendor Two delivery.
3. `b-transfer` with complete carrier-verified Vendor Two delivery and before opening the return on B.
4. `b-refund` after the B transfer and after a one-unit return is inspected and approved.
5. `b-reversal` after the B refund stages the matching reversal.

Run the read-only SQL after each checkpoint. The runner also compares both orders against Stripe and Neon before and after each step. A dry run reports the scoped request or an existing receipt and performs reads only. The runner issues no checkout payments and creates no catalog, shipment, or return fixtures. Existing application workers handle the approved refund, transfer or reversal for the one selected record.

The worker's ordinary clock continues to drive leases, retry delays, idempotency windows, audit timestamps and Stripe observations. The local command derives the delivery-policy boundary and passes it only to the settlement eligibility comparison. Ordinary application callers use real time for both clocks. Leave carrier verification, suspension, and return holds in force. The premature and open-return rejection paths are exercised against disposable fixtures. The connected dry run checks financial scope and receipts; it does not submit a transfer or simulate carrier evidence.

Stripe receipts and existing Neon operation records are the checkpoints. For an interruption, rerun the same step with `--dry-run` first. If a matching Stripe receipt exists, execute resumes by recording that receipt with provider writes disabled. If the receipt and Neon agree, the step is already complete. If no receipt exists and the worker is still leased or delayed, wait for its existing real-time gate and retry the same command. Keep the worker's existing retry deadline, do not reset attempt counters, and stop on mismatches for read-only review. The capability guard allows only the exact request parameters and worker idempotency key. No cron, new database migration, or Preview redeployment is required for the runner itself.
