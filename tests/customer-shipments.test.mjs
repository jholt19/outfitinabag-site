import assert from "node:assert/strict";
import { test } from "node:test";
import { customerFulfillment, itemProgress, orderProgress, vendorProgress } from "../lib/customer-shipments.ts";

const shippedAt = new Date("2026-12-23T12:30:00Z");
const deliveredAt = new Date("2026-12-23T16:30:00Z");
const first = { quantity: 1, shipment: { id: "first", status: "SHIPPED", shippedAt, deliveredAt: null } };
const second = { quantity: 1, shipment: { id: "second", status: "DELIVERED", shippedAt, deliveredAt } };

test("shipment records supersede legacy status and count partial package quantities", () => {
  assert.deepEqual(customerFulfillment(2, [first], "PENDING"), { status: "PARTIALLY SHIPPED", remaining: 1 });
  assert.deepEqual(customerFulfillment(3, [first, second], "PENDING"), { status: "PARTIALLY DELIVERED", remaining: 1 });
  assert.deepEqual(customerFulfillment(2, [first, second], "PENDING"), { status: "PARTIALLY DELIVERED", remaining: 0 });
  assert.deepEqual(customerFulfillment(1, [second], "PENDING"), { status: "DELIVERED", remaining: 0 });
  assert.deepEqual(customerFulfillment(1, [], "SHIPPED"), { status: "SHIPPED", remaining: null });
});

function item(orderId, quantity, lines = [], fulfillmentStatus = "PENDING") {
  return { orderId, vendorId: "vendor", quantity, fulfillmentStatus,
    shipmentLines: lines.map(line => ({ ...line, shipment: { ...line.shipment, orderId, vendorId: "vendor" } })) };
}

test("vendor counts paid orders once and includes every delivered unit", () => {
  const rows = [item("1001", 1, [second]), item("1002", 1, [second])];
  assert.deepEqual(vendorProgress(rows), { totalOrders: 2, deliveredCount: 2, deliveredUnits: 2,
    shippedCount: 0, partialCount: 0, processingCount: 0 });
  const two = item("1003", 2, [{ ...second, quantity: 2 }]);
  two.shipmentLines[0].shipment.shippedAt = null;
  assert.deepEqual(vendorProgress([...rows, two]), { totalOrders: 3, deliveredCount: 3, deliveredUnits: 4,
    shippedCount: 0, partialCount: 0, processingCount: 0 });
});

test("split orders, unshipped lines and legacy status stay distinct", () => {
  const mixed = [item("a", 1, [second]), item("a", 1)];
  assert.equal(orderProgress(mixed).status, "PARTIALLY DELIVERED");
  assert.equal(orderProgress([item("b", 2, [first])]).status, "PARTIALLY SHIPPED");
  assert.deepEqual(vendorProgress([...mixed, item("b", 2, [first]), item("c", 1),
    item("d", 1, [], "SHIPPED")]), { totalOrders: 4, deliveredCount: 0, deliveredUnits: 1,
    shippedCount: 1, partialCount: 2, processingCount: 1 });
  assert.equal(orderProgress([item("e", 1, [], "CANCELLED")]).status, "CANCELLED");
});

test("unrelated packages cannot mark another vendor or order delivered", () => {
  const row = item("mine", 1, [second, first]);
  row.shipmentLines[0].shipment.vendorId = "other";
  row.shipmentLines[1].shipment.orderId = "other";
  assert.equal(itemProgress(row).status, "PENDING");
});
