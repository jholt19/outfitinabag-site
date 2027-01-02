import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

import { createHash } from "node:crypto";
const calls = [];
globalThis.FakeProvider = class {
  constructor(key) {
    this.emails = {send: async (message, options) => {
      calls.push({key,message,options});
      return {data:{id:"private-id"}};
    }};
  }
};
registerHooks({ load(url, context, next) {
  if (!url.endsWith("/shipping-sample/route.ts")) return next(url, context);
  const digest = createHash("sha256").update("test@yahoo.invalid").digest("hex");
  return {shortCircuit:true,format:"module-typescript",source:readFileSync(new URL(url),"utf8").replace(/const approved = "[a-f0-9]{64}"/, `const approved = "${digest}"`)};
}, resolve(name, context, resolve) {
  if (name === "resend") return {shortCircuit:true,url:"data:text/javascript,export const Resend=globalThis.FakeProvider"};
  if (name.startsWith("@/")) return resolve(new URL("../"+name.slice(2)+".ts",import.meta.url).href,context);
  return resolve(/^(\.\.?\/)+(lib\/)?notification-(config|probe)$/.test(name) ? name + ".ts" : name, context);
}});
const { POST } = await import("../app/api/shipping-sample/route.ts");
const request = () => new Request("https://internal.invalid", { method: "POST", headers: {
  "ce-specversion":"1.0", "ce-type":"com.vercel.schedule.v1beta", "ce-source":"fixture",
  "ce-id":"fixture", "ce-vssscheduledat":"2027-01-02T17:00:00Z", "ce-vssscheduleid":"fixture",
  "ce-vssschedulename":"shipping-sample", "ce-vssnamespace":"fixture",
  "ce-vssschedulesource":"static", "ce-vssexpression":"*/15 * * * *",
}});

test("scheduled shipping uses a fixed recipient, body and key within one Preview window", async t => {
  const original = process.env;
  t.after(() => {process.env = original;});
  const clock = t.mock.method(Date,"now",()=> Date.parse("2027-01-02T17:01:00Z"));
  const log = t.mock.method(console,"info",()=>{});
  const fixture = { VERCEL_ENV:"preview", VERCEL_GIT_COMMIT_REF:"codex/marketplace-launch-reconciliation",
    NOTIFICATION_JOB_SECRET:"a".repeat(64), RESEND_API_KEY:"re_normal",
    MARKETPLACE_PREVIEW_TEST_EMAIL_KEY:"re_test", MARKETPLACE_PREVIEW_TEST_INBOX:"test@yahoo.invalid" };
  for (const change of [{VERCEL_ENV:"production"},{VERCEL_GIT_COMMIT_REF:"main"},
    {MARKETPLACE_PREVIEW_TEST_INBOX:"other@yahoo.invalid"},{MARKETPLACE_NOTIFICATION_JOB:"enabled"},
    {MARKETPLACE_CONFIRMATION_RETRIES:"enabled"},{NOTIFICATION_JOB_SECRET:""},
    {MARKETPLACE_PREVIEW_TEST_EMAIL_KEY:"re_normal"}]) {
    process.env = {...fixture,...change};
    await assert.rejects(POST(request()));
  }
  process.env = fixture;
  for (const [key,value] of [["ce-vssscheduledat","2027-01-01T00:00:00Z"],["ce-vssschedulename","notification-check"]]) {
    const req = request();
    req.headers.set(key,value);
    await assert.rejects(POST(req));
  }
  assert.equal(calls.length,0);
  const second = request();
  second.headers.set("ce-id","later");
  second.headers.set("ce-vssscheduledat","2027-01-02T17:15:00Z");
  await Promise.all([POST(request()),POST(second)]);
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0].key,"re_test");
  assert.equal(calls[0].message.to,fixture.MARKETPLACE_PREVIEW_TEST_INBOX);
  assert.equal(calls[0].options.idempotencyKey,"oiab-scheduled-shipping-20270102");
  assert.doesNotMatch(log.mock.calls[0].arguments[0],/private-id|@|re_test/);
  clock.mock.mockImplementation(()=>Date.parse("2027-01-03T00:00:00Z"));
  await assert.rejects(POST(request()));
  assert.equal(calls.length,2);
});
