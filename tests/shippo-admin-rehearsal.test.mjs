import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const fixtures = new Map([
  ["cmy0bjrhj0002e2508befe8ie", { account: "acct_1Un0A0D7dkWOv5rY", verified: false }],
  ["cmy0bdyth0002jtyni99odoqh", { account: "acct_1UpfFeD4pKUBxMnK", verified: false }],
]);
const events = [];
let admin = false;
let lookups = 0;
let providerRequests = 0;
let providerAvailable = true;

globalThis.shippoAdminTest = {
  async requireAdmin() {
    if (!admin) throw new Error("admin required");
    return { userId: "test-admin" };
  },
  prisma: { shipment: { findFirst: async ({ where }) => {
    lookups++;
    const [scope, condition] = where.AND;
    assert.equal(condition.carrier, "shippo");
    assert.equal(condition.trackingNumber, "SHIPPO_DELIVERED");
    assert.deepEqual(condition.shippedAt, { not: null });
    const row = fixtures.get(scope.id);
    if (!row || scope.order.id !== "preview-order" || scope.order.orderNumber !== 1001 ||
        scope.order.status !== "paid" || scope.vendor.stripeAccountId !== row.account) return null;
    return { id: scope.id, carrierVerifiedAt: row.verified ? new Date() : null };
  } } },
  async provider(key) {
    providerRequests++;
    assert.equal(key, "shippo_test_rehearsal");
    if (!providerAvailable) throw new Error("provider failed");
  },
  async verify(input) {
    assert.equal(input.actorId, "shippo-sandbox:test-admin");
    const row = fixtures.get(input.shipmentId);
    if (row.verified) return false;
    events.push(input.eventId);
    row.verified = true;
    return true;
  },
};

let batches = 0;
const mocks = {
  "@/lib/shippo-financial-rehearsal": "export const verifyFinancialRehearsalPackages = globalThis.shippoAdminTest.batch;",

  "@/lib/admin": "export const requireAdmin = globalThis.shippoAdminTest.requireAdmin;",
  "@/lib/prisma": "export const prisma = globalThis.shippoAdminTest.prisma;",
  "@/lib/shipment-workflow": "export const verifyDelivery = globalThis.shippoAdminTest.verify;",
  "@/lib/shippo-sandbox": "export const checkShippoDeliveredFixture = globalThis.shippoAdminTest.provider; export const shippoDeliveredFixture = 'SHIPPO_DELIVERED';",
  "next/navigation": "export function notFound(){throw Error('not found')} export function redirect(url){throw Error(url)}",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier]) return { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true };
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

globalThis.shippoAdminTest.batch = async (actorId) => {
  assert.equal(actorId, "shippo-sandbox:test-admin");
  batches++;
  return "verified";
};

const { verifyShippoSandboxShipment, verifyShippoFinancialRehearsal } = await import("../app/admin/orders/actions/verifyShippoSandboxShipment.ts");
const [first, second] = fixtures.keys();
function form(shipmentId, orderId = "preview-order") {
  const data = new FormData();
  data.set("orderId", orderId);
  data.set("shipmentId", shipmentId);
  return data;
}

test("Shippo admin action rejects unauthorized users, production, and off-scope shipments", async () => {
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_GIT_COMMIT_REF = "codex/marketplace-launch-reconciliation";
  process.env.MARKETPLACE_CHECKOUT_SANDBOX = "enabled";
  await assert.rejects(verifyShippoSandboxShipment(form(first)), /admin required/);

  admin = true;
  process.env.VERCEL_ENV = "production";
  await assert.rejects(verifyShippoSandboxShipment(form(first)), /not found/);
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_GIT_COMMIT_REF = "other-preview";
  await assert.rejects(verifyShippoSandboxShipment(form(first)), /not found/);
  process.env.VERCEL_GIT_COMMIT_REF = "codex/marketplace-launch-reconciliation";
  await assert.rejects(verifyShippoSandboxShipment(form("unrelated")), /not found/);
  assert.equal(lookups, 0);

  await assert.rejects(verifyShippoSandboxShipment(form(first, "different-order")), /not found/);
  const row = fixtures.get(first);
  const account = row.account;
  row.account = "wrong-account";
  try {
    await assert.rejects(verifyShippoSandboxShipment(form(first)), /not found/);
  } finally {
    row.account = account;
  }
  assert.equal(providerRequests, 0);
  assert.deepEqual(events, []);
});

test("shipping verification fails safely and processes each approved delivery only once", async () => {
  process.env.SHIPPO_API_KEY = "shippo_test_rehearsal";
  providerAvailable = false;
  await assert.rejects(verifyShippoSandboxShipment(form(first)), /shippo=provider-unavailable/);
  assert.deepEqual(events, []);
  providerAvailable = true;

  for (const id of [first, second]) {
    await assert.rejects(verifyShippoSandboxShipment(form(id)), /shippo=verified/);
    await assert.rejects(verifyShippoSandboxShipment(form(id)), /shippo=already-verified/);
  }

  assert.equal(providerRequests, 3);
  assert.deepEqual(events, [`shippo-sandbox:${first}:delivered`, `shippo-sandbox:${second}:delivered`]);
});


test("bulk action requires an administrator in the exact sandbox Preview branch", async () => {
  admin = false;
  await assert.rejects(verifyShippoFinancialRehearsal(), /admin required/);
  admin = true;
  process.env.VERCEL_GIT_COMMIT_REF = "other-preview";
  await assert.rejects(verifyShippoFinancialRehearsal(), /not found/);
  process.env.VERCEL_GIT_COMMIT_REF = "codex/marketplace-launch-reconciliation";
  process.env.MARKETPLACE_CHECKOUT_SANDBOX = "disabled";
  await assert.rejects(verifyShippoFinancialRehearsal(), /not found/);
  assert.equal(batches, 0);
  process.env.MARKETPLACE_CHECKOUT_SANDBOX = "enabled";
  await assert.rejects(verifyShippoFinancialRehearsal(), /carrierRehearsal=verified/);
  assert.equal(batches, 1);
});
