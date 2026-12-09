import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateMerchandise, allocatePartialRefund, merchandiseDiscount } from "../lib/marketplace-finance.ts";

test("commission uses discounted merchandise and balances every vendor line", () => {
  const calculation = allocateMerchandise([
    { id: "vendor-a-line", grossCents: 6000, discountCents: 1000 },
    { id: "vendor-b-line", grossCents: 4000, discountCents: 0 },
  ]);
  assert.equal(calculation.merchandiseCents, 9000);
  assert.equal(calculation.commissionCents, 1800);
  assert.equal(calculation.vendorCents, 7200);
  assert.deepEqual(calculation.lines.map((line) => line.vendorCents), [4000, 3200]);
});

test("cent rounding is deterministic and free merchandise produces no commission", () => {
  const lines = [
    { id: "b", grossCents: 3, discountCents: 0 },
    { id: "a", grossCents: 3, discountCents: 0 },
    { id: "free", grossCents: 400, discountCents: 400 },
  ];
  const result = allocateMerchandise(lines);
  assert.equal(result.commissionCents, 1);
  assert.deepEqual(result.lines.map(({ commissionCents }) => commissionCents), [0, 1, 0]);
  assert.deepEqual(allocateMerchandise([...lines].reverse()).lines.reverse(), result.lines);
  assert.throws(() => allocateMerchandise([lines[0], lines[0]]), /Duplicate/);
  assert.equal(merchandiseDiscount(300, { amountOffCents: 500, percentOff: null }), 300);
  assert.equal(merchandiseDiscount(333, { amountOffCents: null, percentOff: 15 }), 50);
});

test("multiple partial refunds reconstruct the original allocation exactly", () => {
  const line = { quantity: 3, merchandiseCents: 101, commissionCents: 20 };
  const first = allocatePartialRefund(line, 0, 1);
  const second = allocatePartialRefund(line, 1, 2);
  assert.equal(first.merchandiseCents + second.merchandiseCents, 101);
  assert.equal(first.commissionCents + second.commissionCents, 20);
  assert.equal(first.vendorCents + second.vendorCents, 81);
  assert.throws(() => allocatePartialRefund(line, 2, 2), /eligible/);
});
