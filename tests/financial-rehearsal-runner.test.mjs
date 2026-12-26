import assert from "node:assert/strict";
import { test } from "node:test";
import { actions, accounts, checkTarget } from "../scripts/financial-rehearsal-plan.mjs";
import { advance } from "../scripts/run-financial-rehearsal.mjs";

test("target guard pins the exact direct and pooled hosts, database, and TLS options", () => {
  const direct = "postgresql://synthetic:fixture@ep-round-morning-av2tlbca.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require";
  const pooled = direct.replace("av2tlbca.", "av2tlbca-pooler.");
  checkTarget(direct, true);
  checkTarget(pooled, false);
  for (const value of [pooled, direct.replace("neondb", "other"), direct.replace("require", "disable"),
    direct + "&host=production.invalid", direct.replace("av2tlbca", "other")]) {
    assert.throws(() => checkTarget(value, true), /Unexpected Preview/);
  }
});

function fixture() {
  const state = Object.fromEntries(["A", "B"].map((label) => [label, {
    payment: { id: `pi_${label}` }, charge: { id: `ch_${label}` }, group: `hold_${label}`,
    refund: { id: `refund_${label}`, idempotencyKey: `refund-key-${label}` },
    payable: { id: `payable_${label}`, idempotencyKey: `payable-key-${label}` },
    reversal: { id: `reversal_${label}`, idempotencyKey: `reversal-key-${label}` },
  }]));
  const writes = [];
  const cases = {
    refund: ["refund", "providerRefund", "stripeRefundId"],
    transfer: ["payable", "providerTransfer", "stripeTransferId"],
    reversal: ["reversal", "providerReversal", "stripeReversalId"],
  };
  const write = (label, kind, amount) => {
    writes.push([label, kind, amount]);
    const [, receipt] = cases[kind];
    return state[label][receipt] = { id: `${kind}_${label}` };
  };
  const stripe = {
    refunds: { create: async (params) => write(params.payment_intent.at(-1), "refund", params.amount) },
    transfers: {
      create: async (params) => write(params.transfer_group.at(-1), "transfer", params.amount),
      createReversal: async (transfer, params) => write(transfer.at(-1), "reversal", params.amount),
    },
  };
  const reconcile = (kind, snapshot, receipt) => {
    const [local, , field] = cases[kind];
    Object.assign(snapshot[local], { [field]: receipt.id, status: "SUCCEEDED" });
  };
  let interruption = false;
  let wrongAmount = false;
  const workers = {
    reconcile: (kind, _client, snapshot, receipt) => reconcile(kind, snapshot, receipt),
    async execute(kind, client, rowId) {
      const label = rowId.at(-1);
      const snapshot = state[label];
      const amount = actions.find((action) => action.order === label && action.kind === kind).amount + Number(wrongAmount);
      const [local] = cases[kind];
      const options = { idempotencyKey: snapshot[local].idempotencyKey };
      const receipt = kind === "refund" ? await client.refunds.create({
        payment_intent: snapshot.payment.id, amount, metadata: { marketplaceRefundId: rowId },
      }, options) : kind === "transfer" ? await client.transfers.create({
        amount, currency: "usd", destination: accounts[1], source_transaction: snapshot.charge.id,
        transfer_group: snapshot.group, metadata: { marketplacePayableId: rowId },
      }, options) : await client.transfers.createReversal(snapshot.providerTransfer.id, {
        amount, metadata: { marketplaceReversalId: rowId },
      }, options);
      if (interruption) throw new Error("interrupted after provider write");
      reconcile(kind, snapshot, receipt);
    },
  };
  return {
    writes, state,
    interrupt: (value) => { interruption = value; },
    changeAmount: () => { wrongAmount = true; },
    run: (name, execute = true) => advance({ name, execute, stripe, workers, read: async () => state }),
  };
}

test("dry run, provider-first resume, completed replay, and exact financial ceilings", async () => {
  const f = fixture();
  assert.equal(await f.run("a-refund", false), "dry run: proposed Stripe request");
  assert.deepEqual(f.writes, []);
  await assert.rejects(f.run("b-transfer"), /sequence/);
  f.interrupt(true);
  await assert.rejects(f.run("a-refund"), /interrupted/);
  assert.equal(await f.run("a-refund", false), "dry run: reconcile existing Stripe receipt");
  f.interrupt(false);
  for (const action of actions) assert.equal(await f.run(action.name), "reconciled");
  for (const action of actions) assert.equal(await f.run(action.name), "already reconciled");
  assert.deepEqual(f.writes, actions.map(({ order, kind, amount }) => [order, kind, amount]));
});

test("unexpected later receipt and changed worker amount stop all provider writes", async () => {
  const f = fixture();
  f.state.B.providerTransfer = { id: "unexpected" };
  await assert.rejects(f.run("a-refund"), /sequence/);
  delete f.state.B.providerTransfer;
  f.changeAmount();
  await assert.rejects(f.run("a-refund"), /escaped/);
  assert.deepEqual(f.writes, []);
});

test("shared UTC policy exception binds Order A to the historical consumed hold and completion event", async () => {
  const { historicalOrderA, matchesHistoricalOrderA } = await import("../lib/financial-rehearsal-policy.ts");
  const riskPolicy = { version: 1, marketTimeZone: "UTC", returnDays: 14, settlementDays: 15 };
  const order = {
    id: "order-a", orderNumber: historicalOrderA.orderNumber, checkoutHoldId: historicalOrderA.holdId,
    stripeSessionId: "cs_test_original", clerkUserId: "buyer-a", riskPolicy,
  };
  const hold = { id: historicalOrderA.holdId, status: "CONSUMED", stripeSessionId: order.stripeSessionId,
    userId: order.clerkUserId, activeUserId: null, snapshot: { riskPolicy: { ...riskPolicy } } };
  const event = { stripeEventId: historicalOrderA.completionEventId, type: "checkout.session.completed",
    orderId: order.id, objectId: order.stripeSessionId, liveMode: false };
  assert.equal(matchesHistoricalOrderA("A", order, hold, event), true);
  assert.equal(matchesHistoricalOrderA("B", order, hold, event), false);
  assert.equal(matchesHistoricalOrderA("A", { ...order, orderNumber: 1003 }, hold, event), false);
  assert.equal(matchesHistoricalOrderA("A", order, { ...hold, status: "HELD" }, event), false);
  assert.equal(matchesHistoricalOrderA("A", order, { ...hold, id: "other-hold" }, event), false);
  assert.equal(matchesHistoricalOrderA("A", order, hold, { ...event, objectId: "cs_test_other" }), false);
  assert.equal(matchesHistoricalOrderA("A", order, hold, { ...event, stripeEventId: "wrong-event" }), false);
  assert.equal(matchesHistoricalOrderA("A", order, hold, { ...event, liveMode: true }), false);
  assert.equal(matchesHistoricalOrderA("A", order, hold, { ...event, orderId: "wrong-order" }), false);
  assert.equal(matchesHistoricalOrderA("A", { ...order, riskPolicy: { ...riskPolicy, settlementDays: 16 } }, hold, event), false);
});
