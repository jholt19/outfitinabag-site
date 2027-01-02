import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

registerHooks({ resolve(name, context, resolve) {
  return resolve(/^(\.\.?\/)+(lib\/)?notification-(config|probe)$/.test(name) ? name + ".ts" : name, context);
}});
const { POST } = await import("../app/api/notification-check/route.ts");
const request = () => new Request("https://internal.invalid", { method: "POST", headers: {
  "ce-specversion":"1.0", "ce-type":"com.vercel.schedule.v1beta", "ce-source":"fixture",
  "ce-id":"fixture", "ce-vssscheduledat":"2027-01-01T00:00:00Z", "ce-vssscheduleid":"fixture",
  "ce-vssschedulename":"notification-check", "ce-vssnamespace":"fixture",
  "ce-vssschedulesource":"static", "ce-vssexpression":"*/15 * * * *",
}});

test("private schedule checks Preview only with sending off and no external requests", async t => {
  const config = JSON.parse(readFileSync("vercel.json","utf8"));
  assert.deepEqual(config.schedules, {"shipping-sample": {schedule:"*/15 * * * *",timezone:"UTC",function:"api/shipping-sample"},"notification-check": {schedule:"*/15 * * * *",timezone:"UTC",function:"api/notification-check"}});
  const env = process.env;
  t.after(() => { process.env = env; });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("Network disabled"); });
  const log = t.mock.method(console, "info", () => {});
  const fixture = { VERCEL_ENV:"preview", VERCEL_GIT_COMMIT_REF:"codex/marketplace-launch-reconciliation",
    NOTIFICATION_JOB_SECRET:"a".repeat(64), RESEND_API_KEY:"mock" };
  assert.equal((await POST(new Request("https://internal.invalid"))).status, 400);
  for (const change of [{VERCEL_ENV:"production"}, {VERCEL_GIT_COMMIT_REF:"main"}, {NOTIFICATION_JOB_SECRET:""},
    {MARKETPLACE_NOTIFICATION_JOB:"enabled"}, {MARKETPLACE_CONFIRMATION_RETRIES:"enabled"}]) {
    process.env = {...fixture, ...change};
    await assert.rejects(POST(request()));
  }
  process.env = fixture;
  assert.equal((await POST(request())).status, 200);
  assert.equal(log.mock.callCount(), 1);
  assert.doesNotMatch(log.mock.calls[0].arguments[0], /mock|aaaaa/);
  assert.equal(fetch.mock.callCount(), 0);
});
