import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import Stripe from "stripe";

const stripe = new Stripe("sk_test_mock");
const refreshed = [];
globalThis.testConnectWebhook = {
  stripe,
  vendor: { findUnique: async ({ where }) => where.stripeAccountId === "acct_fixture" ? { id: "vendor" } : null },
  refresh: async (_stripe, id) => { refreshed.push(id); },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const mocks = {
      "@/lib/checkout-sandbox": "export const checkoutSandbox = () => globalThis.testConnectWebhook.stripe;",
      "@/lib/connect-capabilities": "export const refreshConnectCapabilities = globalThis.testConnectWebhook.refresh;",
      "@/lib/prisma": "export const prisma = { vendor: globalThis.testConnectWebhook.vendor };",
    };
    return mocks[specifier]
      ? { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});

test("Connect uses its own signature and refreshes only the matching sandbox account", async () => {
  const secret = "whsec_connect_mock";
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET = secret;
  const { POST } = await import("../app/api/stripe/connect-webhook/route.ts");
  async function send(event, key = secret) {
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: key });
    return POST(new Request("http://localhost/api/stripe/connect-webhook", {
      method: "POST", body: payload, headers: { "stripe-signature": signature },
    }));
  }
  const event = {
    id: "evt_connect", type: "capability.updated", account: "acct_fixture", livemode: false,
    data: { object: { account: "acct_fixture" } },
  };
  assert.equal((await send(event, "whsec_wrong")).status, 400);
  assert.equal((await send({ ...event, livemode: true })).status, 400);
  assert.equal((await send({ ...event, account: "acct_other" })).status, 400);
  assert.deepEqual(refreshed, []);
  assert.equal((await send(event)).status, 200);
  assert.equal((await send(event)).status, 200);
  assert.deepEqual(refreshed, ["acct_fixture", "acct_fixture"]);
});

test("readiness flags preserve independent Stripe capabilities", async () => {
  const { connectCapabilityFlags } = await import("../lib/connect-capabilities.ts");
  assert.deepEqual(connectCapabilityFlags({
    details_submitted: true,
    charges_enabled: false,
    payouts_enabled: false,
    capabilities: { transfers: "active" },
  }), {
    stripeTransfersActive: true,
    stripeChargesEnabled: false,
    stripePayoutsEnabled: false,
    stripeOnboardingDone: true,
  });
});
