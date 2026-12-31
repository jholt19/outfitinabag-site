import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyFee, checkPreviewFees, recordPreviewFees } from "../lib/preview-fees.ts";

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

function saveFixture() {
  const entries = [fixture(1001, 7200), fixture(1003, 6000)];
  const rows = entries.map(({ row, balance }, i) => {
    balance.fee = i ? 204 : 239;
    balance.net = balance.amount - balance.fee;
    return { ...row, id: i ? "cmy63fpyk0001gnilw21dxawn" : "cmy09c356000158ugz9g8xxap" };
  });
  const stripe = {
    accounts: { retrieve: async () => ({ id: "acct_1SnmMsDGcGBkKPiV" }) },
    paymentIntents: { retrieve: async id => entries.find(e => e.payment.id === id).payment },
  };
  const writes = [];
  const db = {
    order: { findMany: async () => rows },
    $transaction: async run => run({ order: { updateMany: async args => {
      writes.push(args);
      return { count: 1 };
    } } }),
  };
  return { db, stripe, entries, rows, writes };
}

test("fee recording updates only missing fee fields and is safe to repeat", async () => {
  const { db, stripe, rows, writes } = saveFixture();
  await recordPreviewFees(db, stripe);
  assert.deepEqual(writes.map(w => w.data.stripeFeeCents), [239, 204]);
  for (const [i, { where, data }] of writes.entries()) {
    assert.deepEqual(Object.keys(data).sort(), ["stripeFeeCents", "stripeFeeCheckedAt", "stripeFeeObservedAt"]);
    assert.equal(where.stripeFeeObservedAt, null);
    assert.equal(where.id, rows[i].id);
    Object.assign(rows[i], data);
  }
  await recordPreviewFees(db, stripe);
  assert.equal(writes.length, 2);
});

test("changed fee, order identity or existing fee blocks both updates", async () => {
  for (const change of [
    ({ entries }) => { entries[1].balance.fee++; entries[1].balance.net--; },
    ({ rows }) => { rows[1].id = "different"; },
    ({ rows }) => { rows[0].stripeFeeCents = 999; },
  ]) {
    const f = saveFixture();
    change(f);
    await assert.rejects(recordPreviewFees(f.db, f.stripe));
    assert.equal(f.writes.length, 0);
  }
});

test("concurrent change aborts the fee transaction", async () => {
  const { db, stripe } = saveFixture();
  db.$transaction = run => run({ order: { updateMany: async () => ({ count: 0 }) } });
  await assert.rejects(recordPreviewFees(db, stripe), /Order changed/);
});
