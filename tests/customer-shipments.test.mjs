import assert from "node:assert/strict";
import { test } from "node:test";
import { customerFulfillment } from "../lib/customer-shipments.ts";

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
