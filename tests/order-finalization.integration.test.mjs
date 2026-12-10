import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const connection = process.env.MARKETPLACE_TEST_DATABASE_URL;
const databaseUrl = connection ? new URL(connection) : null;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(databaseUrl.hostname)) {
  throw new Error("The integration test requires an isolated loopback database.");
}

test("concurrent checkout replays commit one order and one stock deduction per item", {
  skip: !databaseUrl,
}, async () => {
  process.env.DATABASE_URL = connection;
  delete process.env.RESEND_API_KEY;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(
        specifier.startsWith("@/") ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href : specifier,
        context,
      );
    },
  });
  const { prisma } = await import("../lib/prisma.ts");
  const { finalizeOrder, isFulfillable } = await import("../lib/finalize-order.ts");

  const prefix = crypto.randomUUID();
  const inventory = [1, 2].map((index) => ({
    vendorId: `vendor-${prefix}-${index}`,
    bundleId: `bundle-${prefix}-${index}`,
  }));
  try {
    for (const { vendorId, bundleId } of inventory) {
      await prisma.vendor.create({
        data: { id: vendorId, name: vendorId, email: `${vendorId}@test.invalid` },
      });
      await prisma.bundle.create({
        data: { id: bundleId, vendorId, stock: 1, title: bundleId, description: "Test", occasion: "CASUAL", price: 5000 },
      });
    }

    const session = {
      id: `checkout-${prefix}`,
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      payment_intent: { id: `payment-${prefix}`, transfer_data: null },
      amount_total: 10500,
      currency: "usd",
      total_details: { amount_discount: 1000, amount_shipping: 1000, amount_tax: 500 },
      metadata: { checkoutType: "cart", userId: "test-customer" },
    };
    const event = {
      stripeEventId: `event-${prefix}`, type: "checkout.session.completed",
      objectId: session.id, liveMode: false,
    };
    const stripe = {
      checkout: { sessions: { async *listLineItems(sessionId) {
        for (const [index, item] of inventory.entries()) {
          yield {
            id: `line-${sessionId}-${index}`,
            description: "Test",
            quantity: 1,
            amount_subtotal: 5000,
            amount_discount: index === 0 ? 1000 : 0,
            price: { unit_amount: 5000, product: { metadata: item, images: [] } },
          };
        }
      } } },
    };

    assert.equal(isFulfillable({ ...session, payment_status: "unpaid" }), false);
    const results = await Promise.all([
      finalizeOrder(stripe, session),
      finalizeOrder(stripe, session, event),
      finalizeOrder(stripe, session, event),
    ]);
    assert.equal(new Set(results.map((order) => order.id)).size, 1);

    const order = await prisma.order.findUniqueOrThrow({
      where: { stripeSessionId: session.id },
      include: { items: true, transfers: true, paymentEvents: true },
    });
    assert.equal(order.amountTotal, 10500);
    assert.equal(order.platformFeeCents, 1800);
    assert.equal(order.vendorTotalCents, 7200);
    assert.equal(order.paymentEvents.length, 1);
    assert.deepEqual(order.transfers.map(({ amountCents }) => amountCents).sort(), [3200, 4000]);
    const stocks = await prisma.bundle.findMany({
      where: { id: { in: inventory.map(({ bundleId }) => bundleId) } },
    });
    assert.deepEqual(stocks.map(({ stock }) => stock), [0, 0]);

    await assert.rejects(finalizeOrder(stripe, {
      ...session,
      id: `other-${session.id}`,
    }), /already belongs/);

    // Restock only one vendor. Failure of the other line rolls back the whole checkout.
    await prisma.bundle.update({ where: { id: inventory[0].bundleId }, data: { stock: 1 } });
    const unfulfillable = {
      ...session,
      id: `unfulfillable-${prefix}`,
      payment_intent: { id: `other-payment-${prefix}` },
    };
    const exception = await finalizeOrder(stripe, unfulfillable);
    assert.equal(exception.status, "paid_exception");
    assert.equal(exception.exceptionCode, "LEGACY_STOCK_UNAVAILABLE");
    assert.equal(await prisma.order.count({ where: { stripeSessionId: unfulfillable.id } }), 1);
    assert.equal(await prisma.vendorTransfer.count({ where: { orderId: exception.id } }), 0);
    const restocked = await prisma.bundle.findUniqueOrThrow({ where: { id: inventory[0].bundleId } });
    assert.equal(restocked.stock, 1);

    await prisma.bundle.update({ where: { id: inventory[1].bundleId }, data: { stock: 1 } });
    const destination = await finalizeOrder(stripe, {
      ...session,
      id: `destination-${prefix}`,
      payment_intent: {
        id: `destination-payment-${prefix}`,
        transfer_data: { destination: "acct_test_mock" },
      },
    });
    assert.equal(destination.settlementType, "DESTINATION");
    assert.equal(await prisma.vendorTransfer.count({ where: { orderId: destination.id } }), 0);
  } finally {
    await prisma.$disconnect();
  }
});
