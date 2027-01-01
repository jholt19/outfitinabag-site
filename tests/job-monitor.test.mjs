import test from "node:test";
import assert from "node:assert/strict";
import { monitorJob } from "../lib/job-monitor.ts";
import { checkoutSandbox } from "../lib/checkout-sandbox.ts";

test("monitor reports incomplete jobs without logging provider content", async t => {
  const log = t.mock.method(console, "info", () => {});
  for (const [payload, expected] of [[{checked:1}, false], [{unmatched:1}, true],
    [{confirmations:{review:1}}, true], [{outcomes:{refund_retry:1}}, true], [{transfers:"policy_disabled"}, true]]) {
    const response = await monitorJob("checkout", async () => Response.json({...payload, details:"private"}));
    assert.equal((await response.json()).details, "private");
    const line = log.mock.calls.at(-1).arguments[0];
    assert.equal(JSON.parse(line).attention, expected);
    assert.ok(!line.includes("private"));
  }
  await assert.rejects(monitorJob("returns", async () => { throw Error("fixture"); }));
  assert.equal(JSON.parse(log.mock.calls.at(-1).arguments[0]).status, 500);
  const n = log.mock.callCount();
  await monitorJob("returns", async () => new Response(null, {status:401}));
  assert.equal(log.mock.callCount(), n);
});

test("sandbox gateway refuses production even with sandbox flags", () => {
  const env = process.env;
  try {
    process.env = {VERCEL_ENV:"production", STRIPE_SECRET_KEY:"sk_test_fixture", MARKETPLACE_CHECKOUT_SANDBOX:"enabled"};
    assert.equal(checkoutSandbox(), null);
    process.env.VERCEL_ENV = "preview";
    assert.ok(checkoutSandbox());
    process.env.STRIPE_SECRET_KEY = "sk_live_fixture";
    assert.equal(checkoutSandbox(), null);
  } finally { process.env = env; }
});
