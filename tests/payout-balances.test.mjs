import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const transfers = [];
const legacy = [];
globalThis.payoutMock = {
  vendorTransfer: { findMany: async ({ where }) => {
    assert.deepEqual(where.order, { status: "paid", settlementType: "PLATFORM" });
    return transfers.filter(row => !where.vendorId || row.vendorId === where.vendorId);
  } },
  orderItem: { findMany: async ({ where }) => {
    assert.equal(where.order.financialVersion, null);
    assert.equal(where.order.settlementType, null);
    assert.deepEqual(where.order.transfers, { none: {} });
    return legacy.filter(row => !where.vendorId || row.vendorId === where.vendorId);
  } },
};
registerHooks({ resolve(name, context, next) {
  return name === "@/lib/prisma"
    ? { url: "data:text/javascript,export const prisma=globalThis.payoutMock", shortCircuit: true }
    : next(name, context);
} });
const { payoutEntries, byVendor, summarize } = await import("../lib/payout-balances.ts");
const pending = { currency: "usd", status: "PENDING", reversedCents: 0, stripeTransferId: null };

test("partial order refund reduces only Vendor One and matches both vendor views", async () => {
  transfers.length = legacy.length = 0;
  for (const [orderId, vendorId, amountCents] of [
    ["1001", "one", 3600], ["1001", "two", 2160], ["1002", "one", 0],
    ["1002", "two", 2160], ["1003", "two", 4800],
  ]) transfers.push({ ...pending, orderId, vendorId, amountCents });
  const rows = await payoutEntries({ all: true });
  const admin = byVendor(rows);
  assert.equal(summarize(rows).pending, 12720);
  for (const [vendorId, expected] of [["one", 3600], ["two", 9120]]) {
    assert.equal(admin.get(vendorId).pending, expected);
    assert.equal(admin.get(vendorId).legacyPending, 0);
    assert.deepEqual(summarize(await payoutEntries({ vendorId })), admin.get(vendorId));
  }
});

test("legacy amounts stay separate from net transfers, holds and uncertain receipts", async () => {
  transfers.length = legacy.length = 0;
  legacy.push({ vendorPayoutCents: 200, payoutStatus: "PENDING" }, { vendorPayoutCents: 100, payoutStatus: "PAID" });
  transfers.push(
    { ...pending, amountCents: 500, status: "BLOCKED" },
    { ...pending, status: "PARTIAL_REVERSAL", stripeTransferId: "tr_a", transferAmountCents: 800, reversedCents: 300 },
    { ...pending, status: "REVERSED", stripeTransferId: "tr_b", transferAmountCents: 600, reversedCents: 600 },
    { ...pending, status: "PROCESSING", amountCents: 700 },
    { ...pending, status: "REVIEW", amountCents: 800 },
    { ...pending, currency: "eur", amountCents: 900 },
  );
  assert.deepEqual(summarize(await payoutEntries({ all: true })), {
    pending: 700, paid: 600, legacyPending: 200, legacyPaid: 100, count: 8, review: 3,
  });
});

test("both manual payment actions require admin and restrict writes to pending legacy items", async () => {
  const writes = [];
  globalThis.payoutMock.orderItem.updateMany = async ({ where }) => {
    writes.push(where);
    return { count: 0 };
  };
  globalThis.payoutAdmin = false;
  registerHooks({ resolve(name, context, next) {
    if (name === "@/lib/payout-balances") {
      return next(new URL("../lib/payout-balances.ts", import.meta.url).href, context);
    }
    const stub = {
      "@/lib/admin": 'export function requireAdmin(){if (!globalThis.payoutAdmin) throw new Error("denied")}',
      "next/cache": "export function revalidatePath(){}",
      "next/navigation": "export function redirect(){}",
    }[name];
    return stub ? { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true } : next(name, context);
  } });
  const { markVendorPaid } = await import("../app/admin/payouts/actions/markPaid.ts");
  const { markVendorPaidForOrder } = await import("../app/admin/orders/actions/markVendorPaidForOrder.ts");
  const form = new FormData();
  form.set("vendorId", "one");
  form.set("orderId", "1002");
  for (const action of [markVendorPaid, markVendorPaidForOrder]) await assert.rejects(action(form), /denied/);
  assert.equal(writes.length, 0);
  globalThis.payoutAdmin = true;
  await markVendorPaid(form);
  await markVendorPaidForOrder(form);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].orderId, "1002");
  for (const where of writes) {
    assert.equal(where.vendorId, "one");
    assert.equal(where.payoutStatus, "PENDING");
    assert.equal(where.order.status, "paid");
    assert.equal(where.order.financialVersion, null);
    assert.equal(where.order.settlementType, null);
    assert.deepEqual(where.order.transfers, { none: {} });
  }
});
