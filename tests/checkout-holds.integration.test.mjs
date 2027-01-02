import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

const connection = process.env.MARKETPLACE_TEST_DATABASE_URL;
if (connection && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(connection).hostname)) {
  throw new Error("Use an isolated loopback database.");
}

let prisma;
let reserveCheckout;
let createHeldSession;
let releaseCheckout;
let reconcileCheckout;
let finalizeOrder;
let openShipping;
const emails = [];
const notices = [];
globalThis.marketplaceNoticeMock = { emails: { send: async (message, options) => { notices.push({ message, options }); return { data: { id: "mock-message" } }; } } };
globalThis.marketplaceConfirmationMock = async (options) => { emails.push(options); };

if (connection) {
  process.env.DATABASE_URL = connection;
  process.env.MARKETPLACE_SHIPPING_KEY = Buffer.alloc(32, 11).toString("base64");
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "./notification-config") return nextResolve("./notification-config.ts", context);
      if (specifier === "@/lib/emails") {
        return { url: "data:text/javascript,export const sendOrderConfirmationEmail = globalThis.marketplaceConfirmationMock; export const resend = globalThis.marketplaceNoticeMock;", shortCircuit: true };
      }
      return nextResolve(specifier.startsWith("@/")
        ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context);
    },
  });
  ({ prisma } = await import("../lib/prisma.ts"));
  ({ reserveCheckout, createHeldSession, releaseCheckout } = await import("../lib/checkout-holds.ts"));
  ({ reconcileCheckout } = await import("../lib/reconcile-checkout.ts"));
  ({ finalizeOrder } = await import("../lib/finalize-order.ts"));
  ({ openShipping } = await import("../lib/shipping-address.ts"));
}

after(async () => prisma?.$disconnect());

async function bundle(stock = 1) {
  const id = crypto.randomUUID();
  const vendor = await prisma.vendor.create({ data: { email: `${id}@test.invalid`, name: "Vendor", status: "approved" } });
  return prisma.bundle.create({
    data: {
      vendorId: vendor.id, title: "Outfit", description: "Fixture", price: 5000,
      stock, published: true, occasion: "CASUAL",
    },
  });
}

function input(bundleId = null) {
  return { userId: crypto.randomUUID(), bundleId, promoCode: "", countries: ["US"], baseUrl: "http://localhost:3000" };
}

const settings = { skip: !connection };

test("concurrent buyers cannot both reserve the last unit, and verified expiry frees it", settings, async () => {
  const product = await bundle();
  const inputs = [input(product.id), input(product.id)];
  const attempts = await Promise.allSettled(inputs.map(reserveCheckout));
  const holds = attempts.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  assert.equal(holds.length, 1);
  assert.equal((await prisma.bundle.findUnique({ where: { id: product.id } })).reservedStock, 1);

  const [hold] = holds;
  assert.equal(await releaseCheckout(hold.id), false);
  const expired = {
    id: `cs_test_${hold.id}`, livemode: false, mode: "payment", status: "expired",
    payment_status: "unpaid", metadata: { holdId: hold.id },
  };
  await prisma.checkoutHold.update({
    where: { id: hold.id }, data: { expiresAt: new Date(0), stripeCreateAt: new Date() },
  });
  const stripe = { checkout: { sessions: { async *list() { yield expired; }, retrieve: async () => expired } } };
  assert.equal(await reconcileCheckout(stripe, hold.id), "released");
  assert.equal(await reconcileCheckout(stripe, hold.id), "unchanged");
  await reserveCheckout(inputs.find((entry) => entry.userId !== hold.userId));
  const stock = await prisma.bundle.findUnique({ where: { id: product.id } });
  assert.equal(stock.stock, 1);
  assert.equal(stock.reservedStock, 1);
});

test("limited promos reserve atomically and unpaid completion cannot consume stock", settings, async () => {
  const product = await bundle(3);
  const promo = await prisma.promoCode.create({
    data: { code: crypto.randomUUID(), isActive: true, percentOff: 20, maxUses: 1 },
  });
  const requests = [input(product.id), input(product.id)].map((entry) => ({ ...entry, promoCode: promo.code }));
  const attempts = await Promise.allSettled(requests.map(reserveCheckout));
  const [hold] = attempts.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []);
  assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
  const session = {
    id: `cs_test_${hold.id}`, mode: "payment", status: "complete", payment_status: "unpaid",
    metadata: { checkoutType: "single", holdId: hold.id },
  };
  await assert.rejects(finalizeOrder({}, session), /not eligible/);
  const before = await prisma.promoCode.findUnique({ where: { id: promo.id } });
  assert.equal(before.usedCount, 0);
  assert.equal(before.reservedUses, 1);
  // Trusted terminal provider event releases both counters.
  assert.equal(await releaseCheckout(hold.id, session.id), true);
  const after = await prisma.promoCode.findUnique({ where: { id: promo.id } });
  assert.equal(after.usedCount, 0);
  assert.equal(after.reservedUses, 0);
  assert.equal((await prisma.bundle.findUnique({ where: { id: product.id } })).reservedStock, 0);
});

test("one idempotent discounted multi-vendor checkout consumes holds and sends one confirmation", settings, async () => {
  const products = [await bundle(), await bundle()];
  await prisma.bundle.update({ where: { id: products[0].id }, data: { image: "/outfits/cas-1.jpg" } });
  const request = input();
  await prisma.cart.create({
    data: { userId: request.userId, items: { create: products.map((product) => ({ bundleId: product.id })) } },
  });
  const promo = await prisma.promoCode.create({
    data: { code: crypto.randomUUID(), vendorId: products[0].vendorId, percentOff: 20, maxUses: 1 },
  });
  request.promoCode = promo.code;

  request.baseUrl = "https://approved-preview.example.invalid";
  request.requireMatchingPreviewHold = true;
  const previousZone = process.env.MARKETPLACE_MARKET_TIME_ZONE;
  process.env.MARKETPLACE_MARKET_TIME_ZONE = "America/Chicago";
  let holds;
  try {
    holds = await Promise.all([reserveCheckout(request), reserveCheckout(request)]);
  } finally {
    if (previousZone === undefined) delete process.env.MARKETPLACE_MARKET_TIME_ZONE;
    else process.env.MARKETPLACE_MARKET_TIME_ZONE = previousZone;
  }
  assert.equal(holds[0].id, holds[1].id);
  const hold = holds[0];
  const sessionId = `cs_test_${hold.id}`;
  const writes = new Map();
  const once = (value, params, key) => {
    if (writes.has(key)) assert.deepEqual(writes.get(key), params);
    writes.set(key, params);
    return value;
  };
  const stripe = {
    products: { create: async (params, opts) => once({ id: "prod_scoped" }, params, opts.idempotencyKey) },
    coupons: { create: async (params, opts) => once({ id: "coupon_scoped" }, params, opts.idempotencyKey) },
    checkout: { sessions: {
      create: async (params, opts) => once({ id: sessionId, status: "open" }, params, opts.idempotencyKey),
      retrieve: async () => ({ id: sessionId, status: "open" }),
      async *listLineItems() {
        for (const [i, product] of products.entries()) {
          yield {
            id: `line_${hold.id}_${i}`, quantity: 1, amount_subtotal: 5000, amount_discount: i === 0 ? 1000 : 0,
            price: { unit_amount: 5000, product: { metadata: { bundleId: product.id, vendorId: product.vendorId }, images: [] } },
          };
        }
      },
    } },
  };
  const sessions = await Promise.all(holds.map((entry) => createHeldSession(stripe, entry)));
  assert.deepEqual(sessions.map(({ id }) => id), [sessionId, sessionId]);
  assert.equal(writes.size, 3);
  const options = writes.get(`hold:${hold.id}:session`);
  assert.equal(options.success_url, `${request.baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`);
  assert.equal(options.cancel_url, `${request.baseUrl}/bag`);
  assert.equal(hold.snapshot.riskPolicy.marketTimeZone, "America/Chicago");
  assert.equal(options.payment_intent_data.transfer_group, `hold_${hold.id}`);
  assert.equal(options.payment_intent_data.transfer_data, undefined);
  assert.deepEqual(options.shipping_address_collection.allowed_countries, ["US"]);
  assert.deepEqual(writes.get(`hold:${hold.id}:coupon`).applies_to.products, ["prod_scoped"]);

  const session = {
    id: sessionId, status: "complete", mode: "payment", payment_status: "paid",
    payment_intent: { id: `pi_${hold.id}` }, metadata: options.metadata, currency: "usd",
    customer_email: "buyer@test.invalid", amount_total: 10100,
    total_details: { amount_discount: 1000, amount_shipping: 800, amount_tax: 300 },
    collected_information: { shipping_details: { name: "Test Buyer", address: { line1: "1 Test St", country: "US" } } },
  };
  const event = { stripeEventId: `evt_${hold.id}`, type: "checkout.session.completed", objectId: session.id, liveMode: false };
  process.env.MARKETPLACE_MARKET_TIME_ZONE = "UTC";
  let results;
  try {
    results = await Promise.all([
      finalizeOrder(stripe, session, event), finalizeOrder(stripe, session, event), finalizeOrder(stripe, session),
    ]);
  } finally {
    if (previousZone === undefined) delete process.env.MARKETPLACE_MARKET_TIME_ZONE;
    else process.env.MARKETPLACE_MARKET_TIME_ZONE = previousZone;
  }
  assert.equal(new Set(results.map(({ id }) => id)).size, 1);
  const order = await prisma.order.findUnique({
    where: { stripeSessionId: session.id }, include: { paymentEvents: true, transfers: true, items: true },
  });
  assert.deepEqual(order.riskPolicy, hold.snapshot.riskPolicy);
  assert.equal(order.platformFeeCents, 1800);
  assert.equal(order.items.find((item) => item.bundleId === products[0].id)?.image, "/outfits/cas-1.jpg");
  assert.deepEqual(order.transfers.map(({ amountCents }) => amountCents).sort(), [3200, 4000]);
  assert.equal(order.paymentEvents.length, 1);
  assert.equal(emails.filter(({ idempotencyKey }) => idempotencyKey === `order-confirmation/${order.id}`).length, 1);
  assert.ok(order.confirmationSentAt);
  // Simulate provider acceptance followed by a lost local acknowledgement.
  const { retryPreviewConfirmations } = await import("../lib/order-confirmations.ts");
  const env = process.env;
  try {
    process.env = { ...env, VERCEL_ENV: "preview", RESEND_API_KEY: "fixture", MARKETPLACE_CONFIRMATION_RETRIES: "enabled" };
    const where = { id: order.id };
    await prisma.order.update({ where, data: { confirmationSentAt: null } });
    const later = minutes => new Date(order.confirmationClaimedAt.getTime() + minutes * 60000);
    assert.equal((await retryPreviewConfirmations(later(14))).sent, 0);
    assert.equal((await retryPreviewConfirmations(later(1201))).sent, 0);
    const concurrent = await Promise.all([retryPreviewConfirmations(later(16)), retryPreviewConfirmations(later(16))]);
    assert.equal(concurrent[0].sent + concurrent[1].sent, 1);
    assert.equal((await retryPreviewConfirmations(later(35))).sent, 0);
    const attempts = emails.filter(e => e.idempotencyKey === `order-confirmation/${order.id}`);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
  } finally {
    process.env = env;
  }
  assert.ok(!order.shippingAddressEncrypted.includes("1 Test St"));
  assert.equal(openShipping(order.shippingAddressEncrypted, order.stripeSessionId).address.line1, "1 Test St");
  assert.throws(() => openShipping(order.shippingAddressEncrypted, "wrong_session"));
  assert.equal((await prisma.promoCode.findUnique({ where: { id: promo.id } })).usedCount, 1);
  assert.equal((await prisma.checkoutHold.findUnique({ where: { id: hold.id } })).status, "CONSUMED");
  const stock = await prisma.bundle.findMany({ where: { id: { in: products.map(({ id }) => id) } } });
  assert.ok(stock.every((item) => item.stock === 0 && item.reservedStock === 0));

  const { shipItem, verifyDelivery } = await import("../lib/shipment-workflow.ts");
  const { requestShipmentReturn, approveShipmentReturn } = await import("../lib/return-foundation.ts");
  const { updateReturn } = await import("../lib/return-management.ts");
  const { executeRefund } = await import("../lib/refund-execution.ts");
  const { stageMerchandiseRefund } = await import("../lib/settlement-adjustments.ts");
  const { hasOpenReturn, marketDate } = await import("../lib/financial-policy.ts");
  const { sendDueNotices } = await import("../lib/fulfillment-notices.ts");
  const items = await prisma.orderItem.findMany({ where: { orderId: order.id } });
  const shipments = [];
  for (const [index, product] of products.entries()) {
    const item = items.find((entry) => entry.vendorId === product.vendorId);
    const vendorUser = crypto.randomUUID();
    await prisma.vendor.update({ where: { id: product.vendorId }, data: { clerkUserId: vendorUser, status: "approved" } });
    const shipment = await shipItem(vendorUser, item.id, 1, "UPS", `TEST-${index}-${hold.id}`);
    const deliveredAt = new Date(Date.now() - (2 - index) * 24 * 60 * 60_000);
    await prisma.shipment.update({ where: { id: shipment.id }, data: { shippedAt: new Date(deliveredAt.getTime() - 60_000) } });
    await verifyDelivery({ eventId: `carrier-${shipment.id}`, shipmentId: shipment.id,
      deliveredAt, evidence: "Mock carrier delivery", actorId: "carrier-test" });
    shipments.push({ shipment, item, vendorUser, deliveredAt });
  }
  assert.notEqual(marketDate(shipments[0].deliveredAt), marketDate(shipments[1].deliveredAt));
  const first = shipments[0];
  const returned = await requestShipmentReturn({ userId: request.userId,
    shipmentId: first.shipment.id, orderItemId: first.item.id, quantity: 1, reason: "DAMAGED" });
  assert.equal(await hasOpenReturn(order.id, products[0].vendorId), true);
  assert.equal(await hasOpenReturn(order.id, products[1].vendorId), false);
  await approveShipmentReturn(returned.id, "admin-fixture", new Date(), "Review sandbox instructions.");
  await updateReturn({ id: returned.id, role: "vendor", actorId: first.vendorUser, event: "RECEIVE", detail: "Received" });
  await updateReturn({ id: returned.id, role: "vendor", actorId: first.vendorUser, event: "INSPECT", detail: "Inspected" });
  const refund = await stageMerchandiseRefund({ orderId: order.id, orderItemId: first.item.id,
    quantity: 1, returnRequestId: returned.id, requestKey: returned.id, actorId: "admin-fixture" });
  const charge = { id: `ch_${hold.id}`, paid: true, captured: true, currency: "usd",
    amount_captured: 10100, amount_refunded: 0, payment_intent: session.payment_intent.id };
  let stripeRefund;
  let refundWrites = 0;
  const refundStripe = {
    paymentIntents: { retrieve: async () => ({ id: session.payment_intent.id, status: "succeeded",
      transfer_group: `hold_${hold.id}`, metadata: { holdId: hold.id }, latest_charge: charge }) },
    charges: { retrieve: async () => charge },
    refunds: {
      create: async ({ amount, metadata }) => {
        refundWrites++;
        charge.amount_refunded = amount;
        stripeRefund = { id: `re_${refund.id}`, status: "succeeded", currency: "usd", metadata, amount,
          charge: charge.id, payment_intent: charge.payment_intent };
        return stripeRefund;
      },
      retrieve: async () => stripeRefund,
    },
  };
  assert.equal(await executeRefund(refundStripe, refund.id), "observed");
  const settled = await prisma.orderRefund.findUniqueOrThrow({ where: { id: refund.id } });
  assert.equal(settled.status, "SUCCEEDED");
  assert.equal(settled.stripeRefundId, stripeRefund.id);
  assert.equal(settled.leaseUntil, null);
  assert.equal(settled.nextAttemptAt, null);
  assert.equal(settled.failureCode, null);
  assert.equal(await executeRefund(refundStripe, refund.id, new Date(Date.now() + 660_000)), "unchanged");
  assert.equal(refundWrites, 1);
  await sendDueNotices();
  await sendDueNotices();
  for (const key of [`return-${returned.id}-requested`, `return-${returned.id}-approved`,
    `return-${returned.id}-RECEIVE`, `return-${returned.id}-INSPECT`, `refund-${refund.id}-completed`]) {
    const matching = notices.filter(n => n.options.idempotencyKey === key);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].message.to, order.email);
  }
  for (const { shipment } of shipments) {
    for (const action of ["shipped", "delivered"]) {
      assert.equal(notices.filter(({ options }) => options.idempotencyKey === `shipment-${shipment.id}-${action}`).length, 1);
    }
  }
  const journal = await prisma.$queryRaw`SELECT kind, "amountCents" FROM "MarketplaceJournal" WHERE "orderId" = ${order.id}`;
  assert.equal(journal.find((entry) => entry.kind === "MERCHANDISE_GROSS").amountCents, 10000n);
  assert.equal(journal.find((entry) => entry.kind === "MERCHANDISE_DISCOUNT").amountCents, 1000n);
  assert.equal(journal.find((entry) => entry.kind === "CUSTOMER_REFUND").amountCents, 4000n);
  assert.equal(journal.find((entry) => entry.kind === "COMMISSION_REFUNDED").amountCents, 800n);
  const { payoutEntries, byVendor, summarize, legacyOrder } = await import("../lib/payout-balances.ts");
  const admin = byVendor(await payoutEntries({ orderId: order.id }));
  assert.equal(admin.get(products[0].vendorId).pending, 0);
  assert.equal(admin.get(products[1].vendorId).pending, 4000);
  for (const { vendorId } of products) {
    assert.deepEqual(summarize(await payoutEntries({ vendorId })), admin.get(vendorId));
  }
  assert.equal(await prisma.orderItem.count({ where: { orderId: order.id, order: legacyOrder } }), 0);
  const vendorPayables = await prisma.vendorTransfer.findMany({ where: { orderId: order.id } });
  assert.equal(vendorPayables.find((entry) => entry.vendorId === products[0].vendorId).amountCents, 0);
  assert.equal(vendorPayables.find((entry) => entry.vendorId === products[1].vendorId).amountCents, 4000);
});

test("a late payment against a released hold is recorded once for review", settings, async () => {
  const product = await bundle();
  const buyer = input(product.id);
  const hold = await reserveCheckout(buyer);
  const sessionId = `cs_late_${hold.id}`;
  await releaseCheckout(hold.id, sessionId);
  await reserveCheckout(input(product.id));
  const session = {
    id: sessionId, status: "complete", mode: "payment", payment_status: "paid",
    payment_intent: { id: `pi_late_${hold.id}` }, currency: "usd",
    metadata: { holdId: hold.id, checkoutType: "single", userId: buyer.userId },
    amount_total: 5000,
    collected_information: { shipping_details: { name: "Buyer", address: { line1: "1 Test St", country: "US" } } },
  };
  const stripe = { checkout: { sessions: { async *listLineItems() {
    yield {
      id: `line_late_${hold.id}`, quantity: 1, amount_subtotal: 5000, amount_discount: 0,
      price: { unit_amount: 5000, product: { metadata: { bundleId: product.id, vendorId: product.vendorId }, images: [] } },
    };
  } } } };
  const results = await Promise.all([finalizeOrder(stripe, session), finalizeOrder(stripe, session)]);
  assert.equal(results[0].id, results[1].id);
  assert.equal(results[0].status, "paid_exception");
  assert.equal(results[0].exceptionCode, "HOLD_ALREADY_CLOSED");
  assert.equal(await prisma.vendorTransfer.count({ where: { orderId: results[0].id } }), 0);
  const stock = await prisma.bundle.findUnique({ where: { id: product.id } });
  assert.equal(stock.stock, 1);
  assert.equal(stock.reservedStock, 1);
});

test("concurrent checkouts cannot exceed a vendor's rolling gross sales cap", settings, async () => {
  const product = await bundle(3);
  await prisma.vendor.update({ where: { id: product.vendorId }, data: { salesLimitCents: 5000 } });
  const attempts = await Promise.allSettled([
    reserveCheckout(input(product.id)),
    reserveCheckout(input(product.id)),
  ]);
  const [winner] = attempts.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []);
  assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
  assert.equal((await prisma.bundle.findUnique({ where: { id: product.id } })).reservedStock, 1);
  await releaseCheckout(winner.id, `cs_cap_${winner.id}`);
  assert.ok(await reserveCheckout(input(product.id)));
});

test("unapproved vendors cannot reserve published inventory for checkout", settings, async () => {
  const product = await bundle();
  for (const status of ["pending", "rejected"]) {
    await prisma.vendor.update({ where: { id: product.vendorId }, data: { status } });
    await assert.rejects(reserveCheckout(input(product.id)), /cannot accept payments/);
    const current = await prisma.bundle.findUniqueOrThrow({ where: { id: product.id } });
    assert.equal(current.reservedStock, 0);
  }
});

test("restricted Preview rejects an older origin or policy without changing the existing hold", settings, async () => {
  const product = await bundle(2);
  const request = input(product.id);
  const previousZone = process.env.MARKETPLACE_MARKET_TIME_ZONE;
  try {
    for (const [originalOrigin, zone] of [
      ["https://old-preview.example.invalid", "America/Chicago"],
      ["https://approved-preview.example.invalid", "UTC"],
    ]) {
      process.env.MARKETPLACE_MARKET_TIME_ZONE = zone;
      const original = await reserveCheckout({ ...request, userId: crypto.randomUUID(), baseUrl: originalOrigin });
      const saved = await prisma.checkoutHold.update({ where: { id: original.id },
        data: { stripeCreateAt: new Date(), stripeSessionId: `cs_test_${original.id}` } });
      process.env.MARKETPLACE_MARKET_TIME_ZONE = "America/Chicago";
      await assert.rejects(reserveCheckout({ ...request, userId: original.userId,
        baseUrl: "https://approved-preview.example.invalid", requireMatchingPreviewHold: true }), /different Preview settings/);
      assert.deepEqual(await prisma.checkoutHold.findUnique({ where: { id: original.id } }), saved);
    }
    assert.equal((await prisma.bundle.findUniqueOrThrow({ where: { id: product.id } })).reservedStock, 2);
  } finally {
    if (previousZone === undefined) delete process.env.MARKETPLACE_MARKET_TIME_ZONE;
    else process.env.MARKETPLACE_MARKET_TIME_ZONE = previousZone;
  }
});

test("concurrent vendor decisions queue once and retry only the selected notice", settings, async () => {
  const { setVendorStatus } = await import("../lib/vendor-notifications.ts");
  const { sendDueNotices } = await import("../lib/fulfillment-notices.ts");
  const vendor = await prisma.vendor.create({ data: { name: "Vendor", email: crypto.randomUUID()+"@test.invalid", status: "pending" } });
  const keys = (await Promise.all([1, 2].map(() => setVendorStatus(vendor.id, "approved")))).filter(Boolean);
  assert.equal(keys.length, 1);
  const [key] = keys;
  const now = new Date();
  const provider = globalThis.marketplaceNoticeMock.emails;
  const original = provider.send;
  try {
    provider.send = async () => ({ error: "offline" });
    assert.equal((await sendDueNotices(now, key)).noticeRetry, 1);
  } finally { provider.send = original; }
  assert.equal((await sendDueNotices(now, key)).noticeAccepted, 0);
  const later = new Date(+now + 960000);
  await Promise.all([1, 2].map(() => sendDueNotices(later, key)));
  const row = await prisma.fulfillmentNotice.findUniqueOrThrow({ where: { key } });
  assert.ok(row.sentAt);
  assert.equal(row.nextAttemptAt, null);
  assert.equal((await sendDueNotices(later, key)).noticeAccepted, 0);
  assert.deepEqual(notices.filter(n => n.options.idempotencyKey === key).map(n => n.message.to), [vendor.email]);
  const rejection = await setVendorStatus(vendor.id, "rejected");
  assert.ok(rejection);
  await setVendorStatus(vendor.id, "pending");
  assert.equal((await sendDueNotices(later, rejection)).noticeAccepted, 0);
});

test("waiting notice summary counts only unattempted rows without exposing recipients", settings, async () => {
  const { waitingNoticeSummary } = await import("../lib/notice-summary.ts");
  const before = await waitingNoticeSummary(prisma);
  const count = (rows, category, field) => rows.find(row => row.category === category)?.[field] ?? 0;
  const id = crypto.randomUUID();
  await prisma.fulfillmentNotice.createMany({ data: [
    { key: "shipment-"+id, email: "buyer@EXAMPLE.COM", message: "test" },
    { key: "vendor:"+id, email: "owner@otherexample.com", message: "test" },
    { key: "return-"+id, email: "buyer@example.com", message: "test", needsReview: true },
    { key: "refund-"+id, email: "buyer@example.com", message: "test", firstAttemptAt: new Date() },
  ] });
  const rows = await waitingNoticeSummary(prisma);
  for (const [category, field, delta] of [["Shipping","examples",1], ["Vendor decisions","other",1], ["Returns","examples",0], ["Refunds","examples",0]]) {
    assert.equal(count(rows, category, field) - count(before, category, field), delta);
  }
  assert.doesNotMatch(JSON.stringify(rows), /@/);
});

test("email-only worker skips a full batch of reserved addresses without changing them", settings, async () => {
  const { GET, POST } = await import("../app/api/jobs/notifications/route.ts");
  const id = crypto.randomUUID();
  const where = { key: { startsWith: id } };
  await prisma.fulfillmentNotice.createMany({ data: Array.from({ length: 24 }, (_, i) => ({
    key: id + i, email: "buyer@" + ["EXAMPLE.COM", "example.net", "sub.example.org"][i%3],
    message: "fixture", createdAt: new Date(0),
  })) });
  const before = await prisma.fulfillmentNotice.findMany({ where, orderBy: { key: "asc" } });
  const key = "deliver-" + id;
  await prisma.fulfillmentNotice.create({ data: { key, email: "buyer@test.invalid", message: "mock" } });
  const env = process.env;
  try {
    process.env = { ...env, RESEND_API_KEY: "mock", NOTIFICATION_JOB_SECRET: "fixture", MARKETPLACE_NOTIFICATION_JOB: "off", CRON_SECRET: "financial" };
    const request = (token, method, suffix = "") => new Request("https://test.invalid/api/jobs/notifications" + suffix,
      { method, headers: { authorization: "Bearer " + token } });
    const run = token => POST(request(token, "POST"));
    const probe = token => GET(request(token, "GET"));
    assert.equal((await run("financial")).status, 401);
    assert.equal((await probe("financial")).status, 401);
    assert.equal((await run("fixture")).status, 503);
    assert.equal((await (await probe("fixture")).json()).canRun, false);
    process.env.MARKETPLACE_NOTIFICATION_JOB = "enabled";
    const response = await probe("fixture");
    assert.match(response.headers.get("cache-control"), /no-store/);
    const data = await response.json();
    assert.equal(data.canRun, true);
    assert.doesNotMatch(JSON.stringify(data), /fixture|financial|mock|@/);
    assert.equal((await POST(request("fixture", "POST", "?dryRun=1"))).status, 400);
    assert.equal((await prisma.fulfillmentNotice.findUniqueOrThrow({where:{key}})).firstAttemptAt, null);
    assert.equal(notices.some(n => n.options.idempotencyKey === key), false);
    assert.equal((await run("fixture")).status, 200);
    assert.equal((await run("fixture")).status, 200);
    assert.equal(notices.filter(n => n.options.idempotencyKey === key).length, 1);
    assert.deepEqual(await prisma.fulfillmentNotice.findMany({ where, orderBy: { key: "asc" } }), before);
  } finally { process.env = env; }
});

test("internal notification check validates configuration without network, delivery or credential disclosure", settings, async () => {
  const { checkNotificationAuth } = await import("../lib/notification-probe.ts");
  const env = process.env;
  const original = globalThis.fetch;
  const count = notices.length;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; throw Error("Unexpected network"); };
    const secret = "b".repeat(64);
    process.env = { ...env, MARKETPLACE_NOTIFICATION_JOB: "enabled", RESEND_API_KEY: "mock",
      CRON_SECRET: secret, NOTIFICATION_JOB_SECRET: secret };
    assert.match(await checkNotificationAuth(), /Unavailable/);
    process.env.CRON_SECRET = "different";
    process.env.NOTIFICATION_JOB_SECRET = "64";
    assert.match(await checkNotificationAuth(), /format/);
    process.env.NOTIFICATION_JOB_SECRET = secret;
    const result = await checkNotificationAuth();
    assert.match(result, /^Passed/);
    assert.ok(!result.includes(secret));
    assert.equal(calls, 0);
    assert.equal(notices.length, count);
  } finally { globalThis.fetch = original; process.env = env; }
});
