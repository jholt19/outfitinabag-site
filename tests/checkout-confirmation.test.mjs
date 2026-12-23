import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const order = { id: "order-1001", orderNumber: 1001, status: "paid" };
const state = { userId: "buyer", order, session: { metadata: { userId: "buyer" } }, stripeReads: 0, writes: 0 };
globalThis.checkoutConfirmationTest = {
  auth: async () => ({ userId: state.userId }),
  prisma: { order: { findFirst: async ({ where }) =>
    where.clerkUserId === "buyer" && where.stripeSessionId === "cs_test_fixture" ? state.order : null } },
  stripe: { checkout: { sessions: { retrieve: async () => { state.stripeReads++; return state.session; } } } },
  finalize: async () => { state.writes++; return order; },
};

const mocks = {
  "@clerk/nextjs/server": "export const auth = globalThis.checkoutConfirmationTest.auth;",
  "@/lib/prisma": "export const prisma = globalThis.checkoutConfirmationTest.prisma;",
  "@/lib/checkout-sandbox": "export const checkoutSandbox = () => globalThis.checkoutConfirmationTest.stripe;",
  "@/lib/finalize-order": "export const finalizeOrder = globalThis.checkoutConfirmationTest.finalize; export const isFulfillable = (session) => session.paid === true;",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    return mocks[specifier]
      ? { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
const { POST } = await import("../app/api/save-order/route.ts");
const request = () => new Request("http://localhost/api/save-order", {
  method: "POST", body: JSON.stringify({ session_id: "cs_test_fixture" }),
});

test("the buyer can confirm an order already written by the webhook without another Stripe read", async () => {
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, orderId: order.id, orderNumber: 1001, needsReview: false });
  assert.equal(state.stripeReads, 0);
  assert.equal(state.writes, 0);
});

test("a different Clerk login cannot confirm or finalize the buyer's checkout", async () => {
  state.userId = "other";
  try {
    assert.equal((await POST(request())).status, 404);
    assert.equal(state.writes, 0);
  } finally {
    state.userId = "buyer";
  }
});

test("an owned checkout still pending at Stripe returns a retryable status", async () => {
  state.order = null;
  try {
    const res = await POST(request());
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { pending: true });
    assert.equal(state.writes, 0);
  } finally {
    state.order = order;
  }
});
