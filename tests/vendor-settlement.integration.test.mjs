import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

const connection = process.env.MARKETPLACE_TEST_DATABASE_URL;
if (connection && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(connection).hostname)) {
  throw new Error("Use an isolated loopback database.");
}
const options = { skip: !connection };
const policy = { anchor: "payment", delayHours: 0 };
let prisma;
let processVendorTransfer;
let recordVendorTransfer;
let settlementPolicy;
let stageMerchandiseRefund;
let reconcileRefund;
let reconcileDispute;
let reconcileTransfer;

if (connection) {
  process.env.DATABASE_URL = connection;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(specifier.startsWith("@/")
        ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context);
    },
  });
  ({ prisma } = await import("../lib/prisma.ts"));
  ({ processVendorTransfer, recordVendorTransfer, settlementPolicy } = await import("../lib/vendor-settlement.ts"));
  ({ stageMerchandiseRefund, reconcileRefund, reconcileDispute, reconcileTransfer } = await import("../lib/settlement-adjustments.ts"));
}

after(async () => prisma?.$disconnect());

async function fixture(amounts = [4000, 3200], settlementType = "PLATFORM") {
  const uuid = crypto.randomUUID();
  const vendors = await Promise.all(amounts.map((_, i) => prisma.vendor.create({
    data: { email: `${i}-${uuid}@test.invalid`, name: "Test vendor", status: "approved", stripeAccountId: `acct_${i}_${uuid}` },
  })));
  const order = await prisma.order.create({
    data: {
      stripeSessionId: `cs_${uuid}`, stripePaymentId: `pi_${uuid}`, status: "paid", settlementType,
      checkoutHoldId: `test_hold_${uuid}`, amountTotal: 10500, merchandiseCents: 9000,
      transfers: {
        create: amounts.map((amountCents, i) => ({
          amountCents, currency: "usd", vendorId: vendors[i].id, idempotencyKey: `transfer-${i}-${uuid}`,
        })),
      },
      items: { create: {
        vendorId: vendors[0].id, quantity: 2, title: "Fixture", merchandiseCents: 5000, commissionCents: 1000,
        vendorPayoutCents: 4000,
      } },
    }, include: { items: true, transfers: true },
  });
  const transferGroup = `hold_${order.checkoutHoldId}`;
  const charge = {
    id: `ch_${uuid}`, livemode: false, paid: true, captured: true, currency: "usd", amount_captured: 10500,
    payment_intent: order.stripePaymentId, amount_refunded: 0,
  };
  const external = [];
  const sends = [];
  const stripe = {
    accounts: { retrieve: async (id) => ({ id, capabilities: { transfers: "active" }, details_submitted: true }) },
    paymentIntents: {
      retrieve: async () => ({
        id: order.stripePaymentId, status: "succeeded", latest_charge: charge, transfer_group: transferGroup,
        metadata: { holdId: order.checkoutHoldId },
      }),
    },
    charges: { retrieve: async () => charge },
    transfers: {
      async *list({ transfer_group }) {
        for (const match of external.filter((entry) => entry.transfer_group === transfer_group)) yield match;
      },
      retrieve: async (id) => external.find((entry) => entry.id === id),
      create: async (params, opts) => {
        sends.push({ params, opts });
        const result = {
          ...params, id: `tr_${crypto.randomUUID()}`, livemode: false, amount_reversed: 0,
          created: Math.floor(Date.now() / 1000),
        };
        external.push(result);
        return result;
      },
    },
  };
  return { vendors, order, stripe, charge, external, sends };
}

test("multiple vendors settle separately with discounts and repeated workers or events cannot double-pay", options, async () => {
  const { vendors, order, stripe, external, sends, charge } = await fixture();
  const [first, second] = order.transfers;
  await Promise.all([
    processVendorTransfer(stripe, first.id, policy),
    processVendorTransfer(stripe, first.id, policy),
    processVendorTransfer(stripe, second.id, policy),
  ]);
  assert.equal(sends.length, 2);
  assert.deepEqual(sends.map(({ params }) => params.amount).sort(), [3200, 4000]);
  assert.deepEqual(sends.map(({ params }) => params.destination).sort(), vendors.map(({ stripeAccountId }) => stripeAccountId).sort());
  assert.ok(sends.every(({ params }) => params.source_transaction === charge.id));

  const observed = external.find((transfer) => transfer.metadata.marketplacePayableId === first.id);
  await Promise.all([recordVendorTransfer(first.id, observed), recordVendorTransfer(first.id, observed)]);
  assert.equal(await processVendorTransfer(stripe, first.id, policy), "unchanged");
  const payable = await prisma.vendorTransfer.findUnique({ where: { id: first.id } });
  assert.equal(payable.stripeTransferId, observed.id);
  assert.equal(payable.status, "TRANSFERRED");
  assert.equal(sends.length, 2);
});

test("ambiguous failures reconcile a Stripe success, and stale keys do not send again", options, async () => {
  const { order, stripe, sends, external } = await fixture([7200]);
  const [row] = order.transfers;
  const create = stripe.transfers.create;
  stripe.transfers.create = async (...args) => {
    await create(...args);
    throw new Error("simulated lost response");
  };
  assert.equal(await processVendorTransfer(stripe, row.id, policy), "retry");
  assert.equal(external.length, 1);
  const future = new Date(Date.now() + 21 * 60 * 60_000);
  assert.equal(await processVendorTransfer(stripe, row.id, policy, future), "transferred");
  assert.equal(sends.length, 1);

  const second = await fixture([7200]);
  const id = second.order.transfers[0].id;
  let attempts = 0;
  second.stripe.transfers.create = async () => { attempts++; throw new Error("network interrupted"); };
  assert.equal(await processVendorTransfer(second.stripe, id, policy), "retry");
  assert.equal(await processVendorTransfer(second.stripe, id, policy, future), "review");
  assert.equal(attempts, 1);
  assert.equal((await prisma.vendorTransfer.findUnique({ where: { id } })).lastErrorCode, "IDEMPOTENCY_WINDOW_ELAPSED");
});

test("definitive insufficient funds backs off, reconciles, and renews the request key", options, async () => {
  const { order, stripe, sends } = await fixture([7200]);
  const [row] = order.transfers;
  const create = stripe.transfers.create;
  const keys = [];
  stripe.transfers.create = async (params, opts) => {
    keys.push(opts.idempotencyKey);
    if (keys.length === 1) throw Object.assign(new Error("insufficient"), { code: "balance_insufficient", statusCode: 400 });
    return create(params, opts);
  };
  assert.equal(await processVendorTransfer(stripe, row.id, policy), "retry");
  assert.equal(await processVendorTransfer(stripe, row.id, policy), "unchanged");
  assert.equal(await processVendorTransfer(stripe, row.id, policy, new Date(Date.now() + 120_000)), "transferred");
  assert.deepEqual(keys, [row.idempotencyKey, `${row.idempotencyKey}:1`]);
  assert.equal(sends.length, 1);
});

test("destination charges, disconnected vendors, and orders without delivery do not transfer", options, async () => {
  const old = await fixture([7200], "DESTINATION");
  assert.equal(await processVendorTransfer(old.stripe, old.order.transfers[0].id, policy), "review");
  const blocked = await fixture([7200]);
  blocked.stripe.accounts.retrieve = async (id) => ({ id, capabilities: { transfers: "inactive" } });
  assert.equal(await processVendorTransfer(blocked.stripe, blocked.order.transfers[0].id, policy), "blocked");
  const waiting = await fixture([7200]);
  assert.equal(await processVendorTransfer(waiting.stripe, waiting.order.transfers[0].id, { anchor: "delivery", delayHours: 48 }), "blocked");
  assert.equal(old.sends.length + blocked.sends.length + waiting.sends.length, 0);
  assert.equal(settlementPolicy(), null);
});

test("refunds reserve quantities, stage one reversal, and disputes hold settlement", options, () => checkReversal(false));
test("lost reversal response reconciles without another provider write", options, () => checkReversal(true));

async function checkReversal(loseResponse) {
  const { marketplaceTotals } = await import("../lib/marketplace-ledger.ts");
  const netUSD = async () => (await marketplaceTotals()).find((row) => row.currency === "usd")?.netTransferred ?? 0n;
  const baseline = await netUSD();
  const { order, stripe, charge, external } = await fixture([4000]);
  const row = order.transfers[0];
  assert.equal(await processVendorTransfer(stripe, row.id, policy), "transferred");
  const item = order.items[0];
  const shipment = await prisma.shipment.create({ data: {
    orderId: order.id, vendorId: item.vendorId, status: "DELIVERED",
    lines: { create: { orderItemId: item.id, quantity: item.quantity } },
  } });
  const inspected = await prisma.returnRequest.create({ data: {
    orderId: order.id, status: "INSPECTED",
    lines: { create: { shipmentId: shipment.id, orderItemId: item.id, quantity: 1 } },
  } });
  const request = {
    orderId: order.id, orderItemId: item.id, quantity: 1, requestKey: inspected.id,
    actorId: "admin-fixture", returnRequestId: inspected.id,
  };
  await prisma.order.update({ where: { id: order.id }, data: { currency: "usd" } });
  const [one, two] = await Promise.all([stageMerchandiseRefund(request), stageMerchandiseRefund(request)]);
  assert.equal(one.id, two.id);
  assert.equal(one.merchandiseCents, 2500);
  await assert.rejects(stageMerchandiseRefund({ ...request, returnRequestId: undefined, requestKey: "different", quantity: 2 }), /exceeds/);
  charge.amount_refunded = 2500;
  stripe.refunds = { retrieve: async (id) => ({
    id, charge: charge.id, payment_intent: order.stripePaymentId, metadata: { marketplaceRefundId: one.id },
    currency: "usd", amount: 2500, status: "succeeded",
  }) };
  await Promise.all([reconcileRefund(stripe, `re_${one.id}`), reconcileRefund(stripe, `re_${one.id}`)]);
  const reversal = await prisma.transferReversal.findFirstOrThrow({ where: { refundId: one.id } });
  assert.equal(reversal.amountCents, 2000);
  assert.equal(await prisma.transferReversal.count({ where: { refundId: one.id } }), 1);
  const { executeReversal } = await import("../lib/refund-execution.ts");
  const createdReversals = [];
  stripe.transfers.listReversals = async function* () {
    yield* createdReversals;
  };
  stripe.transfers.createReversal = async (id, { amount, metadata }, { idempotencyKey }) => {
    assert.equal(id, external[0].id);
    assert.equal(idempotencyKey, reversal.idempotencyKey);
    external[0].amount_reversed += amount;
    const recorded = { id: `trr_${reversal.id}`, currency: "usd", amount, metadata };
    createdReversals.push(recorded);
    if (loseResponse) throw new Error("Response lost after acceptance");
    return recorded;
  };
  const attempts = await Promise.all([executeReversal(stripe, reversal.id), executeReversal(stripe, reversal.id)]);
  if (loseResponse) {
    assert.ok(attempts.includes("retry"));
    const retry = await prisma.transferReversal.findUniqueOrThrow({ where: { id: reversal.id } });
    assert.equal(retry.failureCode, "RECOVERY_RETRY");
    assert.ok(retry.nextAttemptAt);
    assert.equal(await executeReversal(stripe, reversal.id, retry.nextAttemptAt), "observed");
  } else {
    assert.ok(attempts.includes("observed"));
  }
  const saved = await prisma.transferReversal.findUniqueOrThrow({ where: { id: reversal.id } });
  assert.equal(saved.status, "SUCCEEDED");
  assert.equal(saved.nextAttemptAt, null);
  assert.equal(saved.leaseUntil, null);
  assert.equal(saved.failureCode, null);
  assert.equal(await executeReversal(stripe, reversal.id), "unchanged");
  assert.equal(createdReversals.length, 1);
  assert.equal(await netUSD(), baseline + 2000n);
  assert.equal(await reconcileTransfer(stripe, external[0].id), "partial_reversal");
  assert.equal((await prisma.transferReversal.findUnique({ where: { id: reversal.id } })).status, "SUCCEEDED");
  assert.equal(await reconcileTransfer(stripe, external[0].id), "partial_reversal");
  assert.equal(await prisma.vendorRecovery.count({ where: { refundId: one.id, status: "RECOVERED" } }), 1);
  assert.equal(await prisma.returnLedgerEntry.count({ where: { orderId: order.id, kind: "VENDOR_RECOVERED" } }), 1);
  const journal = await prisma.$queryRaw`
    SELECT kind, count(*)::int AS entries, sum("amountCents")::int AS cents
    FROM "MarketplaceJournal" WHERE "orderId" = ${order.id}
      AND kind IN ('CUSTOMER_REFUND','COMMISSION_REFUNDED','VENDOR_ENTITLEMENT_REFUNDED','TRANSFER_REVERSED')
    GROUP BY kind ORDER BY kind
  `;
  assert.deepEqual(journal, [
    { kind: "COMMISSION_REFUNDED", entries: 1, cents: 500 },
    { kind: "CUSTOMER_REFUND", entries: 1, cents: 2500 },
    { kind: "TRANSFER_REVERSED", entries: 1, cents: 2000 },
    { kind: "VENDOR_ENTITLEMENT_REFUNDED", entries: 1, cents: 2000 },
  ]);

  stripe.disputes = { retrieve: async (id) => ({
    id, charge: charge.id, payment_intent: order.stripePaymentId, amount: 500, currency: "usd", status: "needs_response",
  }) };
  await reconcileDispute(stripe, `dp_${order.id}`);
  assert.equal((await prisma.order.findUnique({ where: { id: order.id } })).settlementRisk, "DISPUTE_REVIEW");
}

test("release waits for full delivery and the configured delay", options, async () => {
  const { order, stripe, sends } = await fixture([4000]);
  const row = order.transfers[0];
  const item = order.items[0];
  const deliveredAt = new Date();
  const shipment = await prisma.shipment.create({
    data: {
      orderId: order.id, vendorId: item.vendorId, status: "DELIVERED", deliveredAt,
      lines: { create: { orderItemId: item.id, quantity: 1 } },
    },
  });
  const deliveryPolicy = { anchor: "delivery", delayHours: 2 };
  assert.equal(await processVendorTransfer(stripe, row.id, deliveryPolicy), "blocked");
  assert.equal(sends.length, 0);

  await prisma.shipmentLine.update({
    where: { shipmentId_orderItemId: { shipmentId: shipment.id, orderItemId: item.id } },
    data: { quantity: 2 },
  });
  assert.equal(await processVendorTransfer(stripe, row.id, deliveryPolicy, new Date(deliveredAt.getTime() + 20 * 60_000)), "pending");
  const scheduled = await prisma.vendorTransfer.findUnique({ where: { id: row.id } });
  assert.equal(scheduled.eligibleAt.getTime(), deliveredAt.getTime() + 2 * 60 * 60_000);
  assert.equal(sends.length, 0);
  assert.equal(await processVendorTransfer(stripe, row.id, deliveryPolicy, new Date(deliveredAt.getTime() + 121 * 60_000)), "transferred");
  assert.equal(sends.length, 1);
});

test("new terms require carrier verification, hold open returns, and honor the global and vendor stop", options, async () => {
  const { order, stripe, sends } = await fixture([4000]);
  const row = order.transfers[0];
  const item = order.items[0];
  const deliveredAt = new Date();
  await prisma.order.update({ where: { id: order.id }, data: {
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90, reserveEnabled: false },
  } });
  const shipment = await prisma.shipment.create({ data: {
    orderId: order.id, vendorId: item.vendorId, status: "DELIVERED", deliveredAt,
    lines: { create: { orderItemId: item.id, quantity: item.quantity } },
  } });
  const release = new Date(deliveredAt);
  release.setUTCDate(release.getUTCDate() + 15);
  release.setUTCHours(0, 0, 0, 0);
  const later = (minutes) => new Date(release.getTime() + minutes * 60_000);
  assert.equal(await processVendorTransfer(stripe, row.id, policy, release), "blocked");
  await prisma.shipment.update({ where: { id: shipment.id }, data: { carrierVerifiedAt: deliveredAt } });
  const request = await prisma.returnRequest.create({ data: {
    orderId: order.id, lines: { create: { shipmentId: shipment.id, orderItemId: item.id, quantity: 1 } },
  } });
  assert.equal(await processVendorTransfer(stripe, row.id, policy, later(16)), "blocked");
  assert.equal((await prisma.vendorTransfer.findUnique({ where: { id: row.id } })).lastErrorCode, "OPEN_RETURN");
  await prisma.returnRequest.update({ where: { id: request.id }, data: { status: "CLOSED" } });
  await prisma.vendor.update({ where: { id: item.vendorId }, data: { settlementSuspended: true } });
  assert.equal(await processVendorTransfer(stripe, row.id, policy, later(32)), "blocked");
  await prisma.vendor.update({ where: { id: item.vendorId }, data: { settlementSuspended: false } });
  await prisma.financialControl.upsert({
    where: { id: "marketplace" }, create: { id: "marketplace", transfersSuspended: true }, update: { transfersSuspended: true },
  });
  try {
    assert.equal(await processVendorTransfer(stripe, row.id, policy, later(38)), "blocked");
    assert.equal(sends.length, 0);
  } finally {
    await prisma.financialControl.update({ where: { id: "marketplace" }, data: { transfersSuspended: false } });
  }
  assert.equal(await processVendorTransfer(stripe, row.id, policy, later(44)), "transferred");
  assert.equal(sends.length, 1);
});

test("two-unit return rejects stale submissions and requires explicit additional intent", options, async () => {
  const { requestShipmentReturn } = await import("../lib/return-foundation.ts");
  const { order } = await fixture([4000]);
  const item = order.items[0];
  await prisma.orderItem.update({ where: { id: item.id }, data: { quantity: 2 } });
  const buyer = crypto.randomUUID();
  await prisma.order.update({ where: { id: order.id }, data: {
    clerkUserId: buyer,
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90, reserveEnabled: false },
  } });
  const deliveredAt = new Date("2026-12-01T18:00:00Z");
  const shipment = await prisma.shipment.create({ data: {
    orderId: order.id, vendorId: item.vendorId, status: "DELIVERED", deliveredAt, carrierVerifiedAt: deliveredAt,
    lines: { create: { orderItemId: item.id, quantity: 2 } },
  } });
  const input = { userId: buyer, shipmentId: shipment.id, orderItemId: item.id, quantity: 1, reason: "SIZING",
    now: new Date("2026-12-15T23:59:59.999Z") };
  const attempts = await Promise.allSettled([requestShipmentReturn(input), requestShipmentReturn(input)]);
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  await assert.rejects(requestShipmentReturn(input), /history changed/);
  await assert.rejects(requestShipmentReturn({ ...input, priorCount: 1 }), /Confirm additional/);
  await requestShipmentReturn({ ...input, priorCount: 1, confirmAdditional: true });
  assert.equal(await prisma.returnLine.count({ where: { shipmentId: shipment.id } }), 2);
});

test("last-day shipment return reserves the quantity and approval gives seven calendar days", options, async () => {
  const { requestShipmentReturn, approveShipmentReturn } = await import("../lib/return-foundation.ts");
  const { order } = await fixture([4000]);
  const item = order.items[0];
  const buyer = crypto.randomUUID();
  await prisma.order.update({ where: { id: order.id }, data: {
    clerkUserId: buyer,
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90, reserveEnabled: false },
  } });
  const deliveredAt = new Date("2026-12-01T18:00:00Z");
  const shipment = await prisma.shipment.create({ data: {
    orderId: order.id, vendorId: item.vendorId, status: "DELIVERED", deliveredAt, carrierVerifiedAt: deliveredAt,
    lines: { create: { orderItemId: item.id, quantity: 1 } },
  } });
  const input = { userId: buyer, shipmentId: shipment.id, orderItemId: item.id, quantity: 1, reason: "SIZING",
    now: new Date("2026-12-15T23:59:59.999Z") };
  await assert.rejects(requestShipmentReturn({ ...input, userId: "wrong" }), /not found/);
  await assert.rejects(requestShipmentReturn({ ...input, now: new Date("2026-12-16T00:00:00Z") }), /eligibility/);
  const concurrent = await Promise.allSettled([requestShipmentReturn(input), requestShipmentReturn(input)]);
  const [request] = concurrent.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
  await approveShipmentReturn(request.id, "sandbox-admin", new Date("2026-12-16T18:00:00Z"));
  const approved = await prisma.returnRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(approved.shipBy.toISOString(), "2026-12-24T00:00:00.000Z");
});

test("carrier verification rejects wrong tracking and duplicate delivery; return records are owner scoped", options, async () => {
  const { shipItem, verifyDelivery } = await import("../lib/shipment-workflow.ts");
  const { requestShipmentReturn, approveShipmentReturn } = await import("../lib/return-foundation.ts");
  const { updateReturn } = await import("../lib/return-management.ts");
  const { order, vendors } = await fixture([4000]);
  const item = order.items[0];
  const buyer = crypto.randomUUID();
  const vendor = crypto.randomUUID();
  await prisma.vendor.update({ where: { id: vendors[0].id }, data: { clerkUserId: vendor } });
  await prisma.order.update({ where: { id: order.id }, data: { clerkUserId: buyer, email: "customer@test.invalid",
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90, reserveEnabled: false } } });
  await assert.rejects(shipItem("other", item.id, 1, "UPS", "TRACK-1234"), /not found/);
  const shipment = await shipItem(vendor, item.id, 1, "UPS", "TRACK-1234");
  const input = { eventId: `event-${shipment.id}`, shipmentId: shipment.id, carrier: "UPS",
    trackingNumber: "TRACK-1234", deliveredAt: new Date(), actorId: "carrier-test", evidence: "verified tracking" };
  await assert.rejects(verifyDelivery({ ...input, trackingNumber: "WRONG" }), /does not match/);
  assert.equal(await verifyDelivery(input), true);
  assert.equal(await verifyDelivery(input), false);
  const returned = await requestShipmentReturn({ userId: buyer, shipmentId: shipment.id, orderItemId: item.id, quantity: 1, reason: "DAMAGED" });
  await approveShipmentReturn(returned.id, "admin", new Date(), "Sandbox return instructions");
  await assert.rejects(updateReturn({ id: returned.id, actorId: "other", role: "customer", event: "TRACK", detail: "RETURN-123" }), /not found/);
  await assert.rejects(updateReturn({ id: returned.id, actorId: "other", role: "vendor", event: "RECEIVE", detail: "Received" }), /not found/);
  await assert.rejects(updateReturn({ id: returned.id, actorId: vendor, role: "vendor", event: "DENY", detail: "Rejected" }), /unavailable/);
  assert.equal(await updateReturn({ id: returned.id, actorId: buyer, role: "customer", event: "TRACK", detail: "RETURN-123" }), true);
  assert.equal(await updateReturn({ id: returned.id, actorId: vendor, role: "vendor", event: "RECEIVE", detail: "Received" }), true);
  assert.equal(await prisma.fulfillmentNotice.count({ where: { key: `shipment-${shipment.id}-delivered` } }), 1);
});

test("refund worker deduplicates customer refunds and failed recovery does not block completion", options, async () => {
  const { executeRefund, executeReversal } = await import("../lib/refund-execution.ts");
  for (const transferred of [false, true]) {
    const { order, stripe, external, charge } = await fixture(transferred ? [4000] : [4000, 3200]);
    const item = order.items[0];
    const payable = order.transfers.find((entry) => entry.vendorId === item.vendorId);
    await prisma.order.update({ where: { id: order.id }, data: { currency: "usd" } });
    if (transferred) assert.equal(await processVendorTransfer(stripe, payable.id, policy), "transferred");
    const shipment = await prisma.shipment.create({ data: {
      orderId: order.id, vendorId: item.vendorId, status: "DELIVERED",
      lines: { create: { orderItemId: item.id, quantity: 2 } },
    } });
    const returned = await prisma.returnRequest.create({ data: { orderId: order.id, status: "INSPECTED",
      lines: { create: { orderItemId: item.id, shipmentId: shipment.id, quantity: 2 } } } });
    const approved = await stageMerchandiseRefund({
      orderId: order.id, orderItemId: item.id, quantity: transferred ? 1 : 2,
      requestKey: returned.id, actorId: "admin", returnRequestId: returned.id,
    });
    let attempts = 0;
    let saved;
    stripe.refunds = {
      create: async ({ amount, metadata }) => {
        attempts++;
        charge.amount_refunded = amount;
        saved = { id: `re_${approved.id}`, amount, currency: "usd", payment_intent: order.stripePaymentId,
          charge: charge.id, metadata, status: "succeeded" };
        return saved;
      },
      retrieve: async () => saved,
      async *list() { if (saved) yield saved; },
    };
    const outcomes = await Promise.all([executeRefund(stripe, approved.id), executeRefund(stripe, approved.id)]);
    assert.ok(outcomes.includes("observed"));
    assert.equal(attempts, 1);
    assert.equal((await prisma.returnRequest.findUnique({ where: { id: returned.id } })).status, "REFUNDED");
    assert.equal(await prisma.returnLedgerEntry.count({ where: { orderId: order.id } }), 3);
    if (transferred) {
      const reversal = await prisma.transferReversal.findFirstOrThrow({ where: { refundId: approved.id } });
      assert.equal(external.length, 1);
      stripe.transfers.createReversal = async () => { throw Object.assign(new Error("Insufficient"), { code: "balance_insufficient" }); };
      assert.equal(await executeReversal(stripe, reversal.id), "retry");
      assert.equal((await prisma.transferReversal.findUnique({ where: { id: reversal.id } })).status, "RECOVERY_REVIEW");
      assert.equal((await prisma.vendorRecovery.findFirst({ where: { refundId: approved.id } })).status, "OUTSTANDING");
      const recovery = await prisma.$queryRaw`
        SELECT count(*)::int AS entries, sum("amountCents")::int AS cents
        FROM "MarketplaceJournal" WHERE "orderId" = ${order.id} AND kind = 'VENDOR_RECOVERY_OUTSTANDING'
      `;
      assert.deepEqual(recovery, [{ entries: 1, cents: 2000 }]);
      assert.equal((await prisma.orderRefund.findUnique({ where: { id: approved.id } })).status, "SUCCEEDED");
    } else {
      assert.equal((await prisma.vendorTransfer.findUnique({ where: { id: payable.id } })).amountCents, 0);
      assert.equal(await prisma.vendorRecovery.count({ where: { refundId: approved.id } }), 0);
      const other = order.transfers.find((entry) => entry.vendorId !== item.vendorId);
      assert.equal((await prisma.vendorTransfer.findUnique({ where: { id: other.id } })).amountCents, 3200);
    }
  }
});

test("recovery proposals serialize, respect the cap, and never reduce a payable", options, async () => {
  const { planRecovery } = await import("../lib/recovery-planning.ts");
  const { order } = await fixture([4000]);
  const payable = order.transfers[0];
  const recovery = await prisma.vendorRecovery.create({
    data: { refundId: crypto.randomUUID(), vendorId: payable.vendorId, amountCents: 1200,
      currency: "usd", createdAt: new Date(Date.now() - 60_000) },
  });
  const prior = process.env.MARKETPLACE_RECOVERY_PLAN_CAP_BPS;
  process.env.MARKETPLACE_RECOVERY_PLAN_CAP_BPS = "2500";
  try {
    const request = { recoveryId: recovery.id, payableId: payable.id, cents: 1000, actorId: "admin-fixture" };
    const plans = await Promise.all([planRecovery(request), planRecovery(request)]);
    assert.equal(plans[0].id, plans[1].id);
    await assert.rejects(planRecovery({ ...request, cents: 1001 }), /already exists/);
    const another = await prisma.vendorRecovery.create({
      data: { refundId: crypto.randomUUID(), vendorId: payable.vendorId, amountCents: 1200,
        currency: "usd", createdAt: new Date(Date.now() - 60_000) },
    });
    await assert.rejects(planRecovery({ ...request, recoveryId: another.id, cents: 1 }), /exceeds/);
    assert.equal((await prisma.vendorTransfer.findUnique({ where: { id: payable.id } })).amountCents, 4000);
    assert.equal((await prisma.vendorRecovery.findUnique({ where: { id: recovery.id } })).status, "OUTSTANDING");
  } finally {
    if (prior === undefined) delete process.env.MARKETPLACE_RECOVERY_PLAN_CAP_BPS;
    else process.env.MARKETPLACE_RECOVERY_PLAN_CAP_BPS = prior;
  }
});

test("claim requires current approval, the matching verified email, and an unclaimed record", options, async () => {
  const { claimableVendor } = await import("../lib/authorization.ts");
  const email = `claim-${crypto.randomUUID()}@test.invalid`;
  const vendor = await prisma.vendor.create({ data: { email, name: "Claim test", status: "PENDING" } });
  const claimant = `claimant-${crypto.randomUUID()}`;
  const claim = (verifiedEmail, clerkUserId = claimant) => prisma.vendor.updateMany({
    where: claimableVendor(vendor.id, verifiedEmail),
    data: { clerkUserId },
  });

  assert.equal((await claim(email)).count, 0);
  await prisma.vendor.update({ where: { id: vendor.id }, data: { status: "rejected" } });
  assert.equal((await claim(email)).count, 0);
  await prisma.vendor.update({ where: { id: vendor.id }, data: { status: "APPROVED" } });
  assert.equal((await claim("other-vendor@test.invalid")).count, 0);
  assert.equal((await claim(email)).count, 1);
  assert.equal((await claim(email, "other-user")).count, 0);
  assert.equal((await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).clerkUserId, claimant);
});

test("vendor approval revoked during provider reads stops transfer creation", options, async () => {
  const { vendors, order, stripe, sends } = await fixture([4000]);
  const retrieve = stripe.paymentIntents.retrieve;
  stripe.paymentIntents.retrieve = async () => {
    await prisma.vendor.update({ where: { id: vendors[0].id }, data: { status: "rejected" } });
    return retrieve();
  };
  assert.equal(await processVendorTransfer(stripe, order.transfers[0].id, policy), "review");
  assert.equal(sends.length, 0);
});

test("two vendors receive independent settlement dates after carrier delivery", options, async () => {
  const { order, vendors, stripe, sends } = await fixture();
  const { verifyDelivery } = await import("../lib/shipment-workflow.ts");
  const { marketDayStart } = await import("../lib/financial-policy.ts");
  const day = 24 * 60 * 60_000;
  const now = new Date();
  const shippedAt = new Date(now.getTime() - 4 * day);
  const dates = [new Date(now.getTime() - 3 * day), new Date(now.getTime() - 2 * day)];
  await prisma.order.update({ where: { id: order.id }, data: {
    createdAt: shippedAt,
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15,
      reserveBps: 1000, reserveDays: 90, reserveEnabled: false, marketTimeZone: "UTC" },
  } });
  const second = await prisma.orderItem.create({ data: {
    orderId: order.id, vendorId: vendors[1].id, title: "Second vendor shipment", quantity: 1,
  } });
  const shipments = await Promise.all([order.items[0], second].map((item, i) =>
    prisma.shipment.create({ data: {
      orderId: order.id, vendorId: item.vendorId, shippedAt,
      carrier: "shippo", trackingNumber: "SHIPPO_DELIVERED", status: "DELIVERED", deliveredAt: dates[i],
      lines: { create: { orderItemId: item.id, quantity: item.quantity } },
    } })));

  for (const payable of order.transfers) {
    assert.equal(await processVendorTransfer(stripe, payable.id, policy, now), "blocked");
    assert.equal((await prisma.vendorTransfer.findUniqueOrThrow({ where: { id: payable.id } })).eligibleAt, null);
  }
  for (const [i, shipment] of shipments.entries()) {
    await verifyDelivery({
      eventId: `shippo-test:${shipment.id}`, shipmentId: shipment.id, deliveredAt: dates[i],
      carrier: "shippo", trackingNumber: "SHIPPO_DELIVERED", actorId: "carrier-fixture", evidence: "Simulated carrier delivery",
    });
    const payable = order.transfers.find(({ vendorId }) => vendorId === shipment.vendorId);
    const later = new Date(now.getTime() + 16 * 60_000);
    assert.equal(await processVendorTransfer(stripe, payable.id, policy, later), "pending");
    const saved = await prisma.vendorTransfer.findUniqueOrThrow({ where: { id: payable.id } });
    assert.deepEqual(saved.eligibleAt, marketDayStart(dates[i], 15, "UTC"));
    assert.equal(saved.stripeTransferId, null);
  }
  assert.equal(sends.length, 0);
});

test("a return holds only its own vendor when both carrier deliveries reach day fifteen", options, async () => {
  const { order, vendors, stripe, sends } = await fixture();
  const { marketDayStart } = await import("../lib/financial-policy.ts");
  const deliveredAt = new Date(order.createdAt.getTime() + 1000);
  await prisma.order.update({ where: { id: order.id }, data: {
    riskPolicy: { version: 1, returnDays: 14, returnShipDays: 7, settlementDays: 15,
      reserveBps: 1000, reserveDays: 90, reserveEnabled: false, marketTimeZone: "America/Chicago" },
  } });
  const secondItem = await prisma.orderItem.create({ data: {
    orderId: order.id, vendorId: vendors[1].id, title: "Second vendor item", quantity: 1,
  } });
  const [firstShipment] = await Promise.all([order.items[0], secondItem].map((item) =>
    prisma.shipment.create({ data: {
      orderId: order.id, vendorId: item.vendorId, status: "DELIVERED",
      deliveredAt, carrierVerifiedAt: deliveredAt,
      lines: { create: { orderItemId: item.id, quantity: item.quantity } },
    } })));
  await prisma.returnRequest.create({ data: {
    orderId: order.id,
    lines: { create: { shipmentId: firstShipment.id, orderItemId: order.items[0].id, quantity: 1 } },
  } });

  const first = order.transfers.find(({ vendorId }) => vendorId === vendors[0].id);
  const second = order.transfers.find(({ vendorId }) => vendorId === vendors[1].id);
  const boundary = marketDayStart(deliveredAt, 15, "America/Chicago");
  assert.equal(await processVendorTransfer(stripe, second.id, policy, new Date(boundary.getTime() - 1)), "pending");
  assert.equal(sends.length, 0);

  const operationalNow = new Date();
  assert.equal(await processVendorTransfer(stripe, first.id, policy, operationalNow, boundary), "blocked");
  const held = await prisma.vendorTransfer.findUniqueOrThrow({ where: { id: first.id } });
  assert.equal(held.lastErrorCode, "OPEN_RETURN");
  assert.equal(held.nextAttemptAt.getTime(), operationalNow.getTime() + 15 * 60_000);
  assert.equal(await processVendorTransfer(stripe, second.id, policy, operationalNow, boundary), "unchanged");
  // Set up a fresh worker attempt on this disposable fixture after testing the retry gate.
  await prisma.vendorTransfer.update({ where: { id: second.id }, data: { nextAttemptAt: null } });
  assert.equal(await processVendorTransfer(stripe, second.id, policy, operationalNow, boundary), "transferred");
  const sent = await prisma.vendorTransfer.findUniqueOrThrow({ where: { id: second.id } });
  assert.equal(sent.firstSentAt.getTime(), operationalNow.getTime());
  assert.deepEqual(sends.map(({ params }) => [params.destination, params.amount]), [[vendors[1].stripeAccountId, 3200]]);
});

test("runner verifies fixture scope, fails closed on carrier evidence, and replays without changing finances", options, async () => {
  const { inspect } = await import("../scripts/run-financial-rehearsal.mjs");
  const { accounts, orders } = await import("../scripts/financial-rehearsal-plan.mjs");
  const { recordedPolicy, approvedPolicy } = await import("../lib/financial-policy.ts");
  const vendors = await Promise.all(accounts.map((account, index) => prisma.vendor.create({
    data: { name: `Synthetic ${index}`, status: "approved", email: `runner-${index}@test.invalid`, stripeAccountId: account },
  })));
  await prisma.order.create({ data: {
    orderNumber: 9001, status: "paid", amountTotal: 7200, stripeSessionId: "cs_test_runner_reference",
    riskPolicy: { marketTimeZone: "UTC" },
    transfers: { create: vendors.map((vendor, index) => ({
      vendorId: vendor.id, amountCents: index ? 2160 : 3600, currency: "usd", idempotencyKey: `runner-reference-${index}`,
    })) },
  } });
  const sessions = new Map();
  const intents = new Map();
  const numbers = { A: 2001, B: 2002 };
  for (const [label, plan] of Object.entries(orders)) {
    const hold = await prisma.checkoutHold.create({ data: {
      ...(label === "A" ? { id: "cmy11rbp6000173qq983zgagv" } : {}),
      status: "CONSUMED", userId: "runner-buyer", stripeSessionId: `cs_test_runner_${label}`, expiresAt: new Date(), snapshot: {},
    } });
    await prisma.order.create({ data: {
      orderNumber: numbers[label], stripeSessionId: hold.stripeSessionId, stripePaymentId: `pi_runner_${label}`,
      settlementType: "PLATFORM", status: "paid", amountTotal: plan.charge, currency: "usd",
      merchandiseCents: plan.charge, discountCents: plan.discount, taxCents: 0, shippingCents: 0,
      checkoutHoldId: hold.id, clerkUserId: hold.userId, promoCode: label === "A" ? "PREVIEWFINA10" : null,
      riskPolicy: { ...approvedPolicy, version: 1, reserveEnabled: false, marketTimeZone: "America/Chicago" },
      platformFeeCents: plan.lines.reduce((sum, line) => sum + line[4], 0),
      paymentEvents: { create: { stripeEventId: `evt_runner_${label}`, type: "checkout.session.completed",
        objectId: hold.stripeSessionId, liveMode: false } },
      items: { create: plan.lines.map(([bundleId, vendor, quantity, merchandiseCents, commissionCents]) => ({
        bundle: { connectOrCreate: { where: { id: bundleId }, create: {
          id: bundleId, vendorId: vendors[vendor].id, title: bundleId, description: "Fixture", occasion: "CASUAL", price: merchandiseCents,
        } } },
        vendor: { connect: { id: vendors[vendor].id } }, quantity, merchandiseCents, commissionCents, title: bundleId,
        vendorPayoutCents: merchandiseCents - commissionCents,
      })) },
      transfers: { create: plan.lines.map(([, vendor, , merchandise, commission]) => ({
        vendorId: vendors[vendor].id, amountCents: merchandise - commission, currency: "usd", idempotencyKey: `runner-${label}-${vendor}`,
      })) },
    } });
    const paymentId = `pi_runner_${label}`;
    sessions.set(hold.stripeSessionId, { livemode: false, status: "complete", payment_status: "paid",
      amount_total: plan.charge, currency: "usd", payment_intent: paymentId });
    intents.set(paymentId, { id: paymentId, livemode: false, status: "succeeded", transfer_group: `hold_${hold.id}`,
      metadata: { holdId: hold.id }, latest_charge: {
        id: `ch_runner_${label}`, livemode: false, paid: true, captured: true, amount_captured: plan.charge,
        amount_refunded: 0, currency: "usd", payment_intent: paymentId,
      } });
  }
  const stripe = {
    checkout: { sessions: { retrieve: async (key) => sessions.get(key) } },
    paymentIntents: { retrieve: async (key) => intents.get(key) },
    charges: { list: async function* ({ payment_intent }) { yield intents.get(payment_intent).latest_charge; } },
    transfers: { list: async function* () {} }, refunds: { list: async function* () {} },
  };
  // The shared disposable suite owns sequence number 1001. Redirect only the reference lookup.
  const scoped = prisma.$extends({ query: { order: { findUnique({ args, query }) {
    return query(args.where.orderNumber === 1001 ? { ...args, where: { orderNumber: 9001 } } : args);
  } } } });
  const read = () => inspect(scoped, stripe, numbers, recordedPolicy);
  assert.equal((await read()).A.order.amountTotal, 7200);
  intents.get("pi_runner_B").latest_charge.amount_captured += 1;
  await assert.rejects(read(), /Unexpected source payment/);
  intents.get("pi_runner_B").latest_charge.amount_captured -= 1;

  const { verifyFixtureShipments } = await import("../scripts/financial-rehearsal-carrier.mjs");
  const { checkShippoDeliveredFixture, shippoDeliveredFixture } = await import("../lib/shippo-sandbox.ts");
  const { verifyDelivery } = await import("../lib/shipment-workflow.ts");
  const snapshot = await read();
  const ids = [];
  for (const [label, plan] of Object.entries(orders)) {
    for (const [bundle, , quantity] of plan.lines) {
      const { order } = snapshot[label];
      const item = order.items.find((row) => row.bundleId === bundle);
      const shipment = await prisma.shipment.create({ data: {
        orderId: order.id, vendorId: item.vendorId, carrier: "shippo", trackingNumber: shippoDeliveredFixture,
        status: "SHIPPED", shippedAt: new Date(), lines: { create: { orderItemId: item.id, quantity } },
      } });
      ids.push(shipment.id);
    }
  }
  const previousFetch = globalThis.fetch;
  let lookups = 0;
  let status = "TRANSIT";
  globalThis.fetch = async (url, request) => {
    lookups++;
    assert.equal(url, "https://api.goshippo.com/tracks/");
    assert.equal(request.body.get("tracking_number"), shippoDeliveredFixture);
    return Response.json({ carrier: "shippo", tracking_number: shippoDeliveredFixture, tracking_status: { status } });
  };
  const run = (execute, shipmentIds = ids) => verifyFixtureShipments({
    prisma, read, shipmentIds, execute, lookupDelivery: () => checkShippoDeliveredFixture("shippo_test_fixture"),
    applyDelivery: verifyDelivery, trackingNumber: shippoDeliveredFixture,
  });
  try {
    assert.deepEqual(await run(false), Array(3).fill("ready for Shippo lookup"));
    await assert.rejects(run(true, [ids[1], ids[0], ids[2]]), /does not match/);
    assert.equal(lookups, 0);
    await assert.rejects(run(true), /expected delivery fixture/);
    assert.equal(await prisma.carrierDeliveryEvent.count({ where: { shipmentId: { in: ids } } }), 0);
    const { verifyFinancialRehearsalPackages } = await import("../lib/shippo-financial-rehearsal.ts");
    const env = Object.fromEntries(["VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "MARKETPLACE_CHECKOUT_SANDBOX", "SHIPPO_API_KEY"]
      .map((name) => [name, process.env[name]]));
    Object.assign(process.env, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation",
      MARKETPLACE_CHECKOUT_SANDBOX: "enabled", SHIPPO_API_KEY: "shippo_live_fixture" });
    const batch = () => verifyFinancialRehearsalPackages("shippo-sandbox:test-admin");
    try {
      assert.equal(await batch(), "provider-unavailable");
      assert.equal(lookups, 1);
      process.env.SHIPPO_API_KEY = "shippo_test_fixture";
      await prisma.shipment.update({ where: { id: ids[2] }, data: { trackingNumber: "WRONG-TEST" } });
      assert.equal(await batch(), "out-of-scope");
      await prisma.shipment.update({ where: { id: ids[2] }, data: { trackingNumber: shippoDeliveredFixture } });
      await prisma.paymentEvent.update({ where: { stripeEventId: "evt_runner_B" }, data: { liveMode: true } });
      assert.equal(await batch(), "out-of-scope");
      await prisma.paymentEvent.update({ where: { stripeEventId: "evt_runner_B" }, data: { liveMode: false } });
      await prisma.shipmentLine.updateMany({ where: { shipmentId: ids[2] }, data: { quantity: 1 } });
      assert.equal(await batch(), "out-of-scope");
      await prisma.shipmentLine.updateMany({ where: { shipmentId: ids[2] }, data: { quantity: 2 } });
      for (const label of ["A", "B"]) {
        const { order } = snapshot[label];
        await prisma.order.update({ where: { id: order.id }, data: {
          riskPolicy: { ...order.riskPolicy, marketTimeZone: "UTC" },
        } });
        assert.equal(await batch(), "out-of-scope");
        await prisma.order.update({ where: { id: order.id }, data: { riskPolicy: order.riskPolicy } });
      }
      assert.equal(lookups, 1);
      status = "DELIVERED";
      assert.equal(await batch(), "verified");
      assert.equal(await batch(), "already-verified");
    } finally {
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    assert.deepEqual(await run(true), Array(3).fill("already verified"));
    assert.equal(lookups, 4);
    const events = await prisma.carrierDeliveryEvent.findMany({ where: { shipmentId: { in: ids } } });
    assert.deepEqual(events.map(({ id }) => id).sort(), ids.map((id) => `shippo-sandbox:${id}:delivered`).sort());
    assert.deepEqual(await read(), snapshot);
    const historicalPolicy = { ...snapshot.A.order.riskPolicy, marketTimeZone: "UTC" };
    await prisma.checkoutHold.update({ where: { id: snapshot.A.order.checkoutHoldId }, data: { snapshot: { riskPolicy: historicalPolicy } } });
    await prisma.order.update({ where: { id: snapshot.A.order.id }, data: { riskPolicy: historicalPolicy } });
    await prisma.paymentEvent.update({ where: { stripeEventId: "evt_runner_A" },
      data: { stripeEventId: "evt_1Uq3UMDGcGBkKPiV9AmW606u" } });
    await assert.rejects(read(), /Unexpected order or policy/);
    const historical = scoped.$extends({ query: { order: { async findUnique({ args, query }) {
      if (args.where.orderNumber !== 1002) return query(args);
      const order = await query({ ...args, where: { orderNumber: numbers.A } });
      return { ...order, orderNumber: 1002 };
    } } } });
    const readHistorical = () => inspect(historical, stripe, { A: 1002, B: numbers.B }, recordedPolicy);
    assert.equal((await readHistorical()).A.policy.marketTimeZone, "UTC");
    await prisma.paymentEvent.update({ where: { stripeEventId: "evt_1Uq3UMDGcGBkKPiV9AmW606u" },
      data: { objectId: "cs_test_wrong_session" } });
    await assert.rejects(readHistorical(), /Historical Order A session or policy changed/);
    await prisma.paymentEvent.update({ where: { stripeEventId: "evt_1Uq3UMDGcGBkKPiV9AmW606u" },
      data: { objectId: snapshot.A.order.stripeSessionId } });
    await prisma.order.update({ where: { id: snapshot.B.order.id }, data: { riskPolicy: historicalPolicy } });
    await assert.rejects(readHistorical(), /Unexpected order or policy/);

  } finally {
    globalThis.fetch = previousFetch;
  }
});
