import assert from "node:assert/strict";
import test from "node:test";
import { checkShippoDeliveredFixture, isShippoSandboxTracking } from "../lib/shippo-sandbox.ts";

test("Shippo sandbox blocks live credentials before making a request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  await assert.rejects(checkShippoDeliveredFixture("shippo_live_example"), /test key is required/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Shippo sandbox only requests the synthetic delivery fixture", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.goshippo.com/tracks/");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "ShippoToken shippo_test_example");
    assert.deepEqual(Object.fromEntries(options.body), { carrier: "shippo", tracking_number: "SHIPPO_DELIVERED" });
    return Response.json({ carrier: "shippo", tracking_number: "SHIPPO_DELIVERED", tracking_status: { status: "DELIVERED" } });
  });
  await checkShippoDeliveredFixture("shippo_test_example");
});

test("Shippo sandbox rejects unexpected statuses and provider errors", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ carrier: "shippo", tracking_number: "SHIPPO_DELIVERED", tracking_status: { status: "TRANSIT" } }));
  await assert.rejects(checkShippoDeliveredFixture("shippo_test_example"), /expected delivery fixture/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  await assert.rejects(checkShippoDeliveredFixture("shippo_test_example"), /HTTP 429/);
});

test("the underscored delivery fixture is allowed only for Shippo in enabled Preview", () => {
  const preview = { VERCEL_ENV: "preview", MARKETPLACE_CHECKOUT_SANDBOX: "enabled" };
  assert.equal(isShippoSandboxTracking("shippo", "SHIPPO_DELIVERED", preview), true);
  assert.equal(isShippoSandboxTracking("UPS", "SHIPPO_DELIVERED", preview), false);
  assert.equal(isShippoSandboxTracking("shippo", "OTHER_FIXTURE", preview), false);
  assert.equal(isShippoSandboxTracking("shippo", "SHIPPO_DELIVERED", { ...preview, VERCEL_ENV: "production" }), false);
  assert.equal(isShippoSandboxTracking("shippo", "SHIPPO_DELIVERED", { VERCEL_ENV: "preview" }), false);
});
