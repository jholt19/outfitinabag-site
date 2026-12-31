import { test } from "node:test";
import assert from "node:assert/strict";
import { buyerPayment, recentSpend, showReturnInstructions } from "../lib/buyer-payments.ts";

const refund = { status: "SUCCEEDED", merchandiseCents: 4500, taxCents: 0, shippingCents: 0, currency: "usd" };
const paid = { status: "paid", amountTotal: 7200, stripeRefundedCents: 0, currency: "USD", refunds: [] };
const partial = { ...paid, stripeRefundedCents: 4500, refunds: [refund] };

test("1002 deducts the successful refund once and preserves the original payment", () => {
  assert.deepEqual(buyerPayment(partial), { status: "Partially refunded", original: 7200,
    currency: "USD", refunded: 4500, net: 2700 });
  assert.equal(recentSpend([paid, partial, { ...paid, amountTotal: 6000 }]), 15900);
});

test("approved, pending and failed refunds do not reduce spend", () => {
  const refunds = ["APPROVED", "PENDING", "FAILED"].map(status => ({ ...refund, status }));
  assert.deepEqual(buyerPayment({ ...paid, refunds }), buyerPayment(paid));
  assert.equal(recentSpend([paid, { ...paid, status: "pending" }]), 7200);
});

test("multiple successful refunds include shipping and tax up to full payment", () => {
  const full = { ...partial, stripeRefundedCents: 7200,
    refunds: [refund, { ...refund, merchandiseCents: 2400, shippingCents: 200, taxCents: 100 }] };
  assert.equal(buyerPayment(full).status, "Fully refunded");
  assert.equal(recentSpend([full]), 0);
});

test("inconsistent receipts never display a speculative net amount", () => {
  for (const row of [{ ...partial, refunds: [] }, { ...partial, stripeRefundedCents: 0 },
    { ...partial, amountTotal: 4000 }, { ...partial, currency: "eur" }]) {
    assert.equal(buyerPayment(row).status, "Refund under review");
    assert.equal(recentSpend([row]), null);
  }
});

test("shipping instructions are only actionable while awaiting a return shipment", () => {
  assert.equal(showReturnInstructions({ status: "APPROVED", refunds: [] }), true);
  assert.equal(showReturnInstructions({ status: "APPROVED", refunds: [refund] }), false);
  for (const status of ["IN_TRANSIT", "RECEIVED", "REFUND_APPROVED", "REFUNDED", "REJECTED"]) {
    assert.equal(showReturnInstructions({ status, refunds: [] }), false);
  }
});
