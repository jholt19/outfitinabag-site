# Marketplace financial foundation

## What the application records

New orders carry a financial version and record Stripe's actual merchandise discount by line. Total commission is 20% of discounted merchandise, rounded to cents. The remaining merchandise amount belongs to vendors. Fractional commission cents are distributed across lines in descending fractional order, with ties broken by the Stripe line ID. Shipping and tax have separate fields and never contribute to commission. This calculation currently expects checkout totals with exclusive tax.

A signed Stripe event or the authenticated checkout return can finalize the same completed payment. The database claims the unique session and payment identity before decrementing stock. The order, stock changes, settlement records, and triggering event commit together. Concurrent replays can recover the existing order. When finalization fails, the webhook returns a retriable error. The app clears only unchanged cart rows included in new checkout sessions. A pre-upgrade session without cart row timestamps leaves the cart intact.

Platform charges create one payable record per vendor and order with a unique outgoing idempotency key. No worker sends these transfers yet. Destination charges are classified separately and never create a second automatic payable. Reconcile historical dashboard flags, destination transfers, and off-platform payments before disbursing anything. Manual payout actions remain available for legacy rows only.

A shipment can contain quantities from multiple items for the same vendor order. A return line points at a specific delivered shipment line. Refunds and transfer reversals have durable operation keys and Stripe IDs. The partial refund helper allocates from the original line commission and vendor balance so successive refunds sum exactly to the original amounts. A future refund transaction must lock the affected quantities, enforce shipment and return ownership and cumulative limits, and persist refund and reversal instructions before calling Stripe. The records and calculation are in place. The customer return interface, checkout shipping addresses, carrier integration, and Stripe refund and transfer workers still need implementation.

## Test-only verification

Use Node 24 and a disposable local PostgreSQL database. Set both Prisma URLs to that same local instance when replaying migrations. The application test uses real Prisma transactions and mocked Stripe line items. There is no live Stripe or Resend call. Run the unit tests with:

```sh
node --test tests/*.test.mjs
```

For the additional database test, apply migrations to the disposable database and generate Prisma Client with its query engine, then run:

```sh
MARKETPLACE_TEST_DATABASE_URL='postgresql://test:test@127.0.0.1:5432/test' node --test tests/*.test.mjs
```

The integration test leaves synthetic rows in the disposable database, so discard that database after testing. The finance migration adds nullable fields and separate records. It preserves all original amounts, IDs, and existing order numbers. Its sequence starts above the highest existing order number. Retire older code that still writes its own order numbers before starting the new writer. Reconcile legacy data separately before allowing financial operations on old orders.

## Decisions before launch

- Confirm the Stripe Connect charge model, countries, and seller eligibility. Current checkout keeps the existing distinction between destination and platform charges.
- Approve transfer release timing, treatment of processing fees and shipping proceeds, and handling for disputes or an insufficient vendor balance. Pending transfer records leave eligibility unset.
- Approve shipping carriers and rates, how delivery is verified, and who can confirm delivery in exceptional cases. Apply the 14-day return request window for future purchases to each shipment's recorded delivery.
- Decide whether shipping and tax are refunded, who pays return postage, and how approved inspections or exceptions are handled.
- Confirm whether historic guest orders should be linked after independent ownership verification. Account order screens now require the stored Clerk ID.
- Implement pre-payment stock reservations and atomic promo usage before opening paid checkout. A second payment for depleted stock currently fails finalization and needs an operational refund or resolution. Unique order and transfer records do not prevent two separately created Checkout Sessions from both being paid.
- Confirm webhook delivery, coupon scope and rounding, destination charge amounts, and email behavior in provider sandboxes before rollout. Historic mixed-vendor promos may have applied beyond one seller and need separate reconciliation.
