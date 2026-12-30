import { historicalOrderA, matchesHistoricalOrderA } from "../lib/financial-rehearsal-policy.ts";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";
import { verifyFixtureShipments } from "./financial-rehearsal-carrier.mjs";
import { accounts, actions, checkTarget, guardedStripe, orders, platform, requireMatch } from "./financial-rehearsal-plan.mjs";

const check = requireMatch;
const id = (value) => typeof value === "string" ? value : value?.id;
const collect = async (entries) => {
  const rows = [];
  for await (const entry of entries) rows.push(entry);
  return rows;
};

// Only these fixed diagnostics may reach stderr. Never print SDK or database errors.
class ReceiptMismatch extends Error {}
class UnconfirmedAction extends Error {}

export function verifySandboxRefund(receipt, refund, payment, charge, amount) {
  // Stripe can omit livemode on refunds. Require independent test-mode evidence
  // on both source objects even when the receipt itself declares test mode.
  if (!refund?.firstAttemptAt || !refund.id || !receipt?.id ||
      payment?.livemode !== false || charge?.livemode !== false ||
      !payment.id || !charge.id || id(charge.payment_intent) !== payment.id ||
      (Object.hasOwn(receipt, "livemode") && receipt.livemode !== false) ||
      receipt.metadata?.marketplaceRefundId !== refund.id ||
      receipt.status !== "succeeded" || receipt.currency !== "usd" || receipt.amount !== amount ||
      id(receipt.payment_intent) !== payment.id || id(receipt.charge) !== charge.id) {
    throw new ReceiptMismatch("Sandbox refund receipt did not match the approved payment.");
  }
}

export function stopMessage(error) {
  const reason = error instanceof ReceiptMismatch ? "Sandbox refund receipt mismatch." :
    error instanceof UnconfirmedAction ? "Post-action verification failed. The provider may have succeeded." :
    "Check the requested step and scope.";
  return `Rehearsal stopped. ${reason} Do not retry before read-only reconciliation.`;
}

export async function inspect(prisma, stripe, numbers, recordedPolicy) {
  const states = {};
  const reference = await prisma.order.findUnique({ where: { orderNumber: 1001 }, include: { transfers: true, refunds: true } });
  check(reference?.status === "paid" && reference.amountTotal === 7200 &&
    reference.riskPolicy?.marketTimeZone === "UTC" && reference.stripeRefundedCents === 0 &&
    reference.refunds.length === 0 && reference.transfers.length === 2 &&
    [2160, 3600].every((amount) => reference.transfers.some((row) =>
      row.amountCents === amount && row.status === "PENDING" && !row.stripeTransferId)), "Reference order changed.");

  for (const [label, expected] of Object.entries(orders)) {
    const order = await prisma.order.findUnique({
      where: { orderNumber: numbers[label] },
      include: {
        items: { include: { vendor: true } }, transfers: { include: { vendor: true } },
        refunds: { include: { lines: true, reversals: true, request: true } },
      },
    });
    const policy = recordedPolicy(order?.riskPolicy);
    // The consumed hold and its exact signed event pin #1002 to a single Stripe session.
    const historicalUtc = label === "A" && order?.orderNumber === historicalOrderA.orderNumber &&
      order.checkoutHoldId === historicalOrderA.holdId && policy?.marketTimeZone === "UTC";
    check(order?.orderNumber !== 1001 && order?.status === "paid" && order.currency === "usd" &&
      order.settlementType === "PLATFORM" && order.stripeSessionId.startsWith("cs_test_") &&
      order.checkoutHoldId && order.amountTotal === expected.charge && order.merchandiseCents === expected.charge &&
      order.discountCents === expected.discount && order.shippingCents === 0 && order.taxCents === 0 &&
      (label === "A" ? order.promoCode === "PREVIEWFINA10" : !order.promoCode) &&
      (policy?.marketTimeZone === "America/Chicago" || historicalUtc) && policy.returnDays === 14 && policy.settlementDays === 15 &&
      (!order.settlementRisk || order.settlementRisk === "REFUND_STAGED") && order.items.length === expected.lines.length &&
      order.transfers.length === expected.lines.length && order.refunds.length <= 1, "Unexpected order or policy.");
    const refund = order.refunds[0];
    const partial = actions.find((action) => action.order === label && action.kind === "refund");
    const settledRefund = refund?.status === "SUCCEEDED";
    check(!order.settlementRisk || (refund && !settledRefund), "Unexpected financial risk.");
    const fixtureOrders = await prisma.order.count({ where: {
      items: { some: { bundleId: { in: expected.lines.map(([bundle]) => bundle) } } },
    } });
    check(fixtureOrders === 1, "Unexpected number of fixture orders.");
    if (refund) {
      check(refund.currency === "usd" && refund.executionApproved && refund.approvalActorId && refund.approvedAt &&
        refund.request?.orderId === order.id && refund.request.status === (settledRefund ? "REFUNDED" : "REFUND_APPROVED") &&
        refund.merchandiseCents === partial.amount && refund.commissionCents === partial.commission &&
        !refund.shippingCents && !refund.taxCents && refund.lines.length === 1 &&
        refund.lines[0].quantity === 1 && refund.lines[0].merchandiseCents === partial.amount &&
        refund.lines[0].commissionCents === partial.commission, "Unexpected staged refund.");
    }
    for (const [bundle, vendorIndex, quantity, merchandise, commission] of expected.lines) {
      const item = order.items.find((row) => row.bundleId === bundle);
      const payable = order.transfers.find((row) => row.vendor.stripeAccountId === accounts[vendorIndex]);
      check(item && payable && item.vendorId === payable.vendorId && item.quantity === quantity &&
        item.merchandiseCents === merchandise && item.commissionCents === commission &&
        item.vendorPayoutCents === merchandise - commission &&
        payable.vendor.status.toLowerCase() === "approved" && !payable.vendor.settlementSuspended &&
        payable.currency === "usd" && (!payable.destinationAccountId || payable.destinationAccountId === accounts[vendorIndex]) &&
        payable.amountCents === (label === "A" && vendorIndex === 0 && settledRefund ? 0 : merchandise - commission) &&
        (!refund || bundle !== expected.lines[0][0] || refund.lines[0].orderItemId === item.id) &&
        (vendorIndex !== 0 || (!payable.stripeTransferId && !payable.attempts)), "Unexpected item or payable.");
    }
    const payable = order.transfers.find((row) => row.vendor.stripeAccountId === accounts[1]);
    const group = `hold_${order.checkoutHoldId}`;
    const hold = await prisma.checkoutHold.findUnique({ where: { id: order.checkoutHoldId } });
    check(hold?.status === "CONSUMED" && hold.stripeSessionId === order.stripeSessionId &&
      !hold.activeUserId && hold.userId === order.clerkUserId, "Unexpected checkout hold.");
    if (historicalUtc) {
      const event = await prisma.paymentEvent.findUnique({ where: { stripeEventId: historicalOrderA.completionEventId } });
      check(matchesHistoricalOrderA(label, order, hold, event), "Historical Order A session or policy changed.");
    }
    const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    const payment = await stripe.paymentIntents.retrieve(order.stripePaymentId, { expand: ["latest_charge"] });
    const charge = payment.latest_charge;
    check(session.livemode === false && session.status === "complete" && session.payment_status === "paid" &&
      session.amount_total === expected.charge && session.currency === "usd" && id(session.payment_intent) === payment.id &&
      payment.id === order.stripePaymentId && payment.livemode === false && payment.status === "succeeded" &&
      payment.transfer_group === group && payment.metadata?.holdId === order.checkoutHoldId && !payment.transfer_data?.destination &&
      charge?.livemode === false && id(charge.payment_intent) === payment.id && charge.paid && charge.captured &&
      !charge.disputed && !charge.review && !charge.transfer && !charge.transfer_data?.destination &&
      charge.amount_captured === expected.charge && charge.currency === "usd", "Unexpected source payment.");
    const charges = await collect(stripe.charges.list({ payment_intent: payment.id, limit: 100 }));
    check(charges.length === 1 && charges[0].id === charge.id, "Unexpected payment charge count.");
    const refunds = await collect(stripe.refunds.list({ payment_intent: payment.id, limit: 100 }));
    const transfers = await collect(stripe.transfers.list({ transfer_group: group, limit: 100 }));
    check(refunds.length <= 1 && transfers.length <= 1, "Unexpected provider transaction count.");
    const providerRefund = refunds[0];
    const providerTransfer = transfers[0];
    const reversals = providerTransfer ? await collect(stripe.transfers.listReversals(providerTransfer.id, { limit: 100 })) : [];
    const reversal = refund?.reversals[0];
    const providerReversal = reversals[0];
    if (providerRefund) verifySandboxRefund(providerRefund, refund, payment, charge, partial.amount);
    check((refund?.reversals.length ?? 0) <= (label === "B" ? 1 : 0) &&
      reversals.length <= (label === "B" ? 1 : 0) &&
      (!reversal || (reversal.amountCents === 2400 && reversal.transferId === payable.id)) &&
      (!providerTransfer || (providerTransfer.metadata?.marketplacePayableId === payable.id &&
        payable.firstSentAt && providerTransfer.livemode === false && providerTransfer.currency === "usd" &&
        providerTransfer.amount === payable.amountCents && providerTransfer.transfer_group === group &&
        id(providerTransfer.destination) === accounts[1] && id(providerTransfer.source_transaction) === charge.id)) &&
      (!providerReversal || (reversal && providerReversal.metadata?.marketplaceReversalId === reversal.id &&
        reversal.firstAttemptAt && providerReversal.amount === 2400 && providerReversal.currency === "usd" &&
        id(providerReversal.transfer) === providerTransfer.id)) &&
      (!refund?.stripeRefundId || refund.stripeRefundId === providerRefund?.id) &&
      (!settledRefund || (providerRefund && refund.stripeRefundId === providerRefund.id)) &&
      (!payable.stripeTransferId || payable.stripeTransferId === providerTransfer?.id) &&
      (!reversal?.stripeReversalId || reversal.stripeReversalId === providerReversal?.id) &&
      (reversal?.status !== "SUCCEEDED" || (providerReversal && reversal.stripeReversalId === providerReversal.id)) &&
      charge.amount_refunded === (providerRefund?.amount ?? 0) &&
      (!providerTransfer || providerTransfer.amount_reversed === (providerReversal?.amount ?? 0)) &&
      (order.stripeRefundedCents === (settledRefund ? partial.amount : 0) ||
        (!settledRefund && providerRefund && order.stripeRefundedCents === partial.amount)) &&
      !await prisma.vendorReserve.count({ where: { payableId: { in: order.transfers.map((row) => row.id) } } }),
    "Stripe and Neon financial discrepancy.");
    check(order.platformFeeCents === expected.lines.reduce((sum, line) => sum + line[4], 0) &&
      (payable.reversedCents === (reversal?.status === "SUCCEEDED" ? 2400 : 0) ||
        (providerReversal && payable.reversedCents === 2400)),
      "Commission or stored reversal discrepancy.");
    const recoveries = refund ? await prisma.vendorRecovery.findMany({ where: { refundId: refund.id } }) : [];
    check(label === "B" && settledRefund ?
      recoveries.length === 1 && recoveries[0].vendorId === payable.vendorId &&
        recoveries[0].amountCents === 2400 && recoveries[0].currency === "usd" &&
        recoveries[0].status === (reversal?.status === "SUCCEEDED" ? "RECOVERED" : "OUTSTANDING") :
      recoveries.length === 0, "Unexpected recovery balance.");
    const ledger = await prisma.returnLedgerEntry.findMany({ where: { orderId: order.id } });
    const recovered = ledger.filter(({ kind }) => kind === "VENDOR_RECOVERED");
    check(reversal?.status === "SUCCEEDED" ? recovered.length === 1 &&
      recovered[0].amountCents === 2400 && recovered[0].currency === "usd" : !recovered.length,
    "Recovery ledger discrepancy.");
    const refundEntries = { CUSTOMER_REFUND: partial.amount, COMMISSION_REVERSED: partial.commission,
      VENDOR_MERCHANDISE_REVERSED: partial.amount - partial.commission };
    check(Object.entries(refundEntries).every(([kind, amount]) => {
      const entries = ledger.filter((row) => row.kind === kind);
      return settledRefund ? entries.length === 1 && entries[0].amountCents === amount &&
        entries[0].currency === "usd" : !entries.length;
    }), "Refund ledger discrepancy.");
    states[label] = { order, policy, payment, charge, group, payable, refund, reversal, providerRefund, providerTransfer, providerReversal };
  }
  check(states.A.payment.id !== states.B.payment.id && states.A.charge.id !== states.B.charge.id, "Duplicate source payment.");
  return states;
}

const fields = {
  refund: ["refund", "providerRefund", "stripeRefundId", "SUCCEEDED"],
  transfer: ["payable", "providerTransfer", "stripeTransferId", null],
  reversal: ["reversal", "providerReversal", "stripeReversalId", "SUCCEEDED"],
};

export async function advance({ read, workers, stripe, name, execute }) {
  const states = await read();
  const selected = actions.findIndex((action) => action.name === name);
  check(selected >= 0, "Unknown action.");
  const confirmed = (action, snapshot) => {
    const [local, external, key, status] = fields[action.kind];
    const state = snapshot[action.order];
    return Boolean(state[external] && state[local]?.[key] === state[external].id &&
      (!status || state[local].status === status));
  };
  if (confirmed(actions[selected], states)) return "already reconciled";
  for (const [index, action] of actions.entries()) {
    const external = states[action.order][fields[action.kind][1]];
    check(index < selected ? confirmed(action, states) : index === selected || !external,
      "Unexpected financial action sequence. Stop for reconciliation.");
  }
  const action = actions[selected];
  const state = states[action.order];
  const [local, external] = fields[action.kind];
  const row = state[local];
  check(row?.id && row.idempotencyKey, "Required approved record is missing.");
  const receipt = state[external];
  const request = action.kind === "refund" ?
    [{ payment_intent: state.payment.id, amount: action.amount, metadata: { marketplaceRefundId: row.id } }] :
    action.kind === "transfer" ?
      [{ amount: action.amount, currency: "usd", destination: accounts[1], source_transaction: state.charge.id,
        transfer_group: state.group, metadata: { marketplacePayableId: row.id } }] :
      [state.providerTransfer.id, { amount: action.amount, metadata: { marketplaceReversalId: row.id } }];
  request.push({ idempotencyKey: action.kind === "transfer" && row.requestGeneration ?
    `${row.idempotencyKey}:${row.requestGeneration}` : row.idempotencyKey });
  if (!execute) return receipt ? "dry run: reconcile existing Stripe receipt" : "dry run: proposed Stripe request";
  const guarded = guardedStripe(stripe, receipt ? {} : { kind: action.kind, args: request });
  if (receipt) await workers.reconcile(action.kind, guarded, state, receipt);
  else await workers.execute(action.kind, guarded, row.id);
  try {
    if (!confirmed(action, await read())) throw new UnconfirmedAction();
  } catch (error) {
    if (error instanceof ReceiptMismatch) throw error;
    throw new UnconfirmedAction();
  }
  return "reconciled";
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === "--plan")) {
    console.log(JSON.stringify({ mode: "offline dry run", orders, actions, commissionRetainedCents: 1140 }, null, 2));
    return;
  }
  const [mode, name, a, b, ...scope] = args;
  const carrier = name === "carrier";
  const preflight = args.length === 1 && mode === "--carrier-preflight";
  const execute = mode === "--execute";
  const shipmentIds = carrier ? scope.slice(0, 3) : [];
  const approvalIndex = carrier ? 3 : 0;
  check(preflight || (execute && scope.length === approvalIndex + 1 && scope[approvalIndex] === "--approved-preview-rehearsal") ||
    (mode === "--dry-run" && scope.length === approvalIndex), "Invalid rehearsal command.");
  const action = actions.find((entry) => entry.name === name);
  const numbers = { A: Number(a), B: Number(b) };
  check(!process.env.VERCEL && !process.env.VERCEL_ENV && (preflight || ((carrier || action) &&
    /^\d+$/.test(a) && /^\d+$/.test(b) &&
    Object.values(numbers).every((number) => Number.isSafeInteger(number) && number > 1001) &&
    numbers.A !== numbers.B)), "Invalid local rehearsal scope.");
  if (carrier || preflight) check(/^shippo_test_[A-Za-z0-9_-]+$/.test(process.env.SHIPPO_API_KEY ?? ""),
    "Expected a Shippo test key.");
  checkTarget(process.env.DATABASE_URL, false);
  checkTarget(process.env.DATABASE_URL_UNPOOLED, true);
  check(/^sk_test_[A-Za-z0-9]+$/.test(process.env.STRIPE_SECRET_KEY ?? ""), "Expected a Stripe sandbox secret key.");

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0 });
  check((await stripe.accounts.retrieve()).id === platform, "Unexpected Stripe sandbox platform.");
  for (const accountId of accounts) {
    const account = await stripe.accounts.retrieve(accountId);
    check(account.id === accountId && account.capabilities?.transfers === "active", "Unexpected Connect account or capability.");
  }

  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(specifier.startsWith("@/")
        ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context);
    },
  });
  const { PrismaClient } = await import("@prisma/client");
  const { prisma } = await import("../lib/prisma.ts");
  const direct = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL_UNPOOLED } } });
  const { recordedPolicy } = await import("../lib/financial-policy.ts");
  const { processVendorTransfer, recordVendorTransfer } = await import("../lib/vendor-settlement.ts");
  const { executeRefund, executeReversal } = await import("../lib/refund-execution.ts");
  const { reconcileRefund, reconcileTransfer } = await import("../lib/settlement-adjustments.ts");
  try {
    const verifyConnection = async (client) => {
      const [identity] = await client.$queryRaw`SELECT current_database() AS db, current_schema() AS schema`;
      check(identity?.db === "neondb" && identity.schema === "public", "Unexpected connected database or schema.");
      return client.order.findUnique({ where: { orderNumber: 1001 }, select: { id: true, stripeSessionId: true } });
    };
    const [primaryReference, directReference] = await Promise.all([verifyConnection(prisma), verifyConnection(direct)]);
    check(primaryReference && primaryReference.id === directReference?.id &&
      primaryReference.stripeSessionId === directReference.stripeSessionId, "Database connections did not match.");
    const read = () => inspect(prisma, stripe, numbers, recordedPolicy);
    if (carrier || preflight) {
      const { checkShippoDeliveredFixture, shippoDeliveredFixture } = await import("../lib/shippo-sandbox.ts");
      const lookupDelivery = () => checkShippoDeliveredFixture(process.env.SHIPPO_API_KEY);
      if (preflight) {
        await lookupDelivery();
        console.log("Preview database, Stripe sandbox and Shippo test tracking verified.");
        return;
      }
      const { verifyDelivery } = await import("../lib/shipment-workflow.ts");
      const results = await verifyFixtureShipments({
        prisma, read, shipmentIds, execute, lookupDelivery, applyDelivery: verifyDelivery, trackingNumber: shippoDeliveredFixture,
      });
      for (const [index, result] of results.entries()) console.log(`${shipmentIds[index]}: ${result}`);
      return;
    }
    const snapshot = await read();
    console.log(`${execute ? "execute" : "dry run"} · ${name} · order #${numbers[action.order]} · ${action.amount} USD cents`);
    const workers = {
      execute: (kind, client, rowId) => {
        if (kind === "refund") return executeRefund(client, rowId);
        if (kind === "reversal") return executeReversal(client, rowId);
        const state = snapshot[action.order];
        // Bound the local comparison to day 15 of the actual verified shipment policy.
        return transferAtBoundary(prisma, processVendorTransfer, client, rowId, state);
      },
      reconcile: (kind, client, state, receipt) => {
        if (kind === "refund") return reconcileRefund(client, receipt.id);
        if (kind === "reversal") return reconcileTransfer(client, state.providerTransfer.id);
        return recordVendorTransfer(state.payable.id, receipt);
      },
    };
    console.log(await advance({ read, workers, stripe, name, execute }));
  } finally {
    await Promise.all([prisma.$disconnect(), direct.$disconnect()]);
  }
}

async function transferAtBoundary(prisma, processTransfer, client, rowId, state) {
  const { marketDayStart } = await import("../lib/financial-policy.ts");
  const shipments = await prisma.shipment.findMany({
    where: { orderId: state.order.id, vendorId: state.payable.vendorId, status: "DELIVERED",
      deliveredAt: { not: null }, carrierVerifiedAt: { not: null } },
  });
  check(shipments.length, "Carrier-verified delivery is required.");
  const now = new Date();
  check(shipments.every((row) => row.deliveredAt <= now && row.carrierVerifiedAt <= now), "Unexpected delivery timestamp.");
  const anchor = new Date(Math.max(state.order.createdAt.getTime(), ...shipments.map((row) => row.deliveredAt.getTime())));
  const boundary = marketDayStart(anchor, state.policy.settlementDays, state.policy.marketTimeZone);
  return processTransfer(client, rowId, { anchor: "delivery", delayHours: 360 }, now, boundary > now ? boundary : now);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    // Provider or database errors may embed identifiers, connection URLs, or secrets.
    console.error(stopMessage(error));
    process.exitCode = 1;
  });
}
