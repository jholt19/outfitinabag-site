import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import Stripe from "stripe";

const received = [];
const releases = [];
const signingStripe = new Stripe("sk_test_mock_only");
const session = {
  id: "cs_test_mock", status: "complete", payment_status: "unpaid",
  metadata: { holdId: "hold_mock" },
};
globalThis.marketplaceWebhookTest = {
  stripe: {
    webhooks: signingStripe.webhooks,
    checkout: { sessions: { retrieve: async () => session } },
  },
  releaseCheckout: async (...args) => { releases.push(args); },
  recordPaymentEvent: async (event) => { received.push(event); },
  isFulfillable: () => false,
  finalizeOrder: () => { throw new Error("Unexpected finalization"); },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const mocks = {
      "@/lib/checkout-sandbox": "export const checkoutSandbox = () => globalThis.marketplaceWebhookTest.stripe;",
      "@/lib/checkout-holds": "export const releaseCheckout = globalThis.marketplaceWebhookTest.releaseCheckout;",
      "next/server": "export const NextResponse = Response;",
      "@/lib/finalize-order": "export const { recordPaymentEvent, isFulfillable, finalizeOrder } = globalThis.marketplaceWebhookTest;",
    };
    if (specifier.startsWith("@/") && !mocks[specifier]) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return mocks[specifier]
      ? { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});

test("Stripe webhook rejects unsigned events and records a correctly signed failure event", async () => {
  process.env.MARKETPLACE_CHECKOUT_SANDBOX = "enabled";
  process.env.STRIPE_SECRET_KEY = "sk_test_mock_only";
  const webhookSecret = "whsec_mock_only";
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  const { POST } = await import("../app/api/stripe/webhook/route.ts");

  const payload = JSON.stringify({
    id: "evt_mock",
    type: "checkout.session.async_payment_failed",
    livemode: false,
    data: { object: session },
  });
  const signature = signingStripe.webhooks.generateTestHeaderString({
    payload,
    secret: webhookSecret,
  });
  const request = (headers) => new Request("http://localhost/api/stripe/webhook", {
    method: "POST", headers, body: payload,
  });

  assert.equal((await POST(request({}))).status, 400);
  assert.deepEqual(received, []);
  assert.deepEqual(releases, []);
  assert.equal((await POST(request({ "stripe-signature": signature }))).status, 200);
  assert.deepEqual(releases, [["hold_mock", "cs_test_mock"]]);
  assert.deepEqual(received, [{
    stripeEventId: "evt_mock",
    objectId: "cs_test_mock",
    type: "checkout.session.async_payment_failed",
    liveMode: false,
  }]);
});
