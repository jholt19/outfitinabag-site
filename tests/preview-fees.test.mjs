import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyFee, checkPreviewFees } from "../lib/preview-fees.ts";

function fixture(number, amount) {
  const row = { orderNumber: number, amountTotal: amount, currency: "usd", checkoutHoldId: "hold",
    stripePaymentId: "pi_" + number, stripeFeeObservedAt: null, stripeFeeCents: 0 };
  const balance = { source: "charge", amount, currency: "usd", fee: 123, net: amount - 123 };
  const charge = { id: "charge", payment_intent: row.stripePaymentId, livemode: false, captured: true,
    paid: true, currency: "usd", amount_captured: amount, balance_transaction: balance };
  const payment = { id: row.stripePaymentId, amount_received: amount, currency: "usd", livemode: false,
    metadata: { holdId: "hold" }, latest_charge: charge, status: "succeeded" };
  return { row, payment, charge, balance };
}

test("fee checks read only the two scoped payments and distinguish matched fees", async () => {
  const a = fixture(1001, 7200), b = fixture(1003, 6000);
  b.row.stripeFeeObservedAt = new Date();
  b.row.stripeFeeCents = 123;
  const reads = [];
  const results = await checkPreviewFees({
    accounts: { retrieve: async () => ({ id: "acct_1SnmMsDGcGBkKPiV" }) },
    paymentIntents: { retrieve: async id => {
      reads.push(id);
      return id === a.payment.id ? a.payment : b.payment;
    } },
  }, [a.row, b.row, fixture(1002, 7200).row]);
  assert.deepEqual(reads, ["pi_1001", "pi_1003"]);
  assert.deepEqual(results.map(r => r.state), ["Verified in Stripe, unrecorded", "Already matched"]);
});

test("unverified payment, charge or balance never yields a fee", () => {
  for (const [target, changes] of [
    ["row", { orderNumber: 1002 }], ["payment", { livemode: true }], ["payment", { metadata: {} }],
    ["charge", { payment_intent: "other" }], ["charge", { captured: false }],
    ["charge", { balance_transaction: null }], ["balance", { source: "other" }],
    ["balance", { currency: "eur" }], ["balance", { net: 0 }], ["balance", { fee: -1 }],
  ]) {
    const data = fixture(1001, 7200);
    Object.assign(data[target], changes);
    assert.equal(verifyFee(data.row, data.payment), null);
  }
});

test("wrong sandbox prevents fee lookups", async () => {
  await assert.rejects(checkPreviewFees({ accounts: { retrieve: async () => ({ id: "other" }) } }, []),
    /Unexpected sandbox/);
});
