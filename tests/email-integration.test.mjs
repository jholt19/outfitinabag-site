import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const sent = [];
let response = { data: { id: "accepted" } };
globalThis.FakeResend = class {
  constructor(key) {
    this.batch = { send: (messages, options) => this.emails.send(messages, options) };
    this.emails = { send: async (message, options) => {
      sent.push({ key, message, options });
      if (response instanceof Error) throw response;
      return response;
    } };
  }
};
registerHooks({
  resolve(name, context, resolve) {
    if (name === "resend") return { shortCircuit: true, url: "data:text/javascript,export const Resend=globalThis.FakeResend" };
    if (name === "@/lib/admin") return { shortCircuit: true, url: "data:text/javascript,export function requireAdmin(){if(!globalThis.admin)throw Error('Denied')}" };
    return resolve(name.startsWith("@/") ? new URL("../" + name.slice(2) + ".ts", import.meta.url).href : name, context);
  },
});
Object.assign(process.env, { VERCEL_ENV: "production", RESEND_API_KEY: "re_fixture" });
const { sendOrderConfirmationEmail } = await import("../lib/emails.ts");
const { testConfirmation } = await import("../app/admin/orders/exceptions/email-action.ts");

test("confirmation requires an acceptance ID and preserves its delivery key", async () => {
  const data = { to: "buyer@example.invalid", orderNumber: "100", total: "$10", idempotencyKey: "order-100" };
  await sendOrderConfirmationEmail(data);
  assert.equal(sent[0].message.from, "orders@outfitinabag.com");
  assert.equal(sent[0].options.idempotencyKey, data.idempotencyKey);
  assert.doesNotMatch(sent[0].message.subject, /TEST/);
  response = {};
  await assert.rejects(sendOrderConfirmationEmail(data), /declined/);
});

test("admin test is restricted to one Preview branch, key and inbox", async () => {
  const config = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation",
    MARKETPLACE_PREVIEW_TEST_INBOX: "owner@example.invalid", MARKETPLACE_PREVIEW_TEST_EMAIL_KEY: "re_test" };
  Object.assign(process.env, config);
  sent.length = 0;
  await assert.rejects(testConfirmation(), /Denied/);
  globalThis.admin = true;
  for (const change of [{ VERCEL_ENV: "production" }, { VERCEL_GIT_COMMIT_REF: "main" },
    { MARKETPLACE_PREVIEW_TEST_EMAIL_KEY: "" }, { MARKETPLACE_PREVIEW_TEST_EMAIL_KEY: "re_fixture" },
    { MARKETPLACE_PREVIEW_TEST_INBOX: "a@example.invalid,b@example.invalid" }]) {
    Object.assign(process.env, config, change);
    assert.match(await testConfirmation(), /disabled/);
  }
  assert.equal(sent.length, 0);
  Object.assign(process.env, config);
  response = { data: { id: "accepted" } };
  assert.match(await testConfirmation(), /accepted/);
  assert.equal(sent[0].key, "re_test");
  assert.equal(sent[0].message.to, config.MARKETPLACE_PREVIEW_TEST_INBOX);
  assert.match(sent[0].message.subject, /^\[TEST\]/);
  assert.match(sent[0].message.html, /No order was placed/);
  for (response of [{ error: "private" }, new Error("private")]) {
    assert.equal(await testConfirmation(), "Acceptance unconfirmed. Check Resend before retrying.");
    assert.equal(sent.at(-1).options.idempotencyKey, sent[0].options.idempotencyKey);
  }
});

test("setup identifies missing settings without disclosing credentials", async () => {
  const { previewEmailSetup } = await import("../lib/email-test.ts");
  const env = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation" };
  assert.match(previewEmailSetup(env).issue, /INBOX.*EMAIL_KEY/);
  env.MARKETPLACE_PREVIEW_TEST_INBOX = "owner@example.invalid";
  env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY = "re_private ";
  assert.match(previewEmailSetup(env).issue, /format/);
  assert.doesNotMatch(JSON.stringify(previewEmailSetup(env)), /private|owner/);
  env.RESEND_API_KEY = env.MARKETPLACE_PREVIEW_TEST_EMAIL_KEY = "re_private";
  assert.match(previewEmailSetup(env).issue, /dedicated/);
  assert.equal(previewEmailSetup({ ...env, VERCEL_ENV: "production" }), null);
});

test("historical Preview confirmations distinguish fixture addresses without reporting delivery", async () => {
  const { confirmationReview } = await import("../lib/notification-review.ts");
  const order = { email: "buyer+clerk_test@example.com", stripeSessionId: "cs_test_fixture", createdAt: new Date(0) };
  const cutoff = new Date(72000000);
  assert.match(confirmationReview(order, cutoff, true), /Reserved example.*window closed/);
  assert.doesNotMatch(confirmationReview(order, new Date(71999999), true), /closed/);
  assert.doesNotMatch(confirmationReview(order, cutoff, false), /Reserved|closed/);
  assert.doesNotMatch(confirmationReview({ ...order, email: "buyer@otherexample.com" }, cutoff, true), /Reserved|buyer/);
});

test("reserved addresses cannot reach the confirmation provider", async () => {
  const count = sent.length;
  for (const to of ["buyer@EXAMPLE.com", "buyer@example.net ", "buyer@sub.example.org"]) {
    await assert.rejects(sendOrderConfirmationEmail({ to }), /unavailable/);
  }
  assert.equal(sent.length, count);
});

test("five samples require admin, Preview, fixed inbox and five distinct receipts", async () => {
  const { testNotifications } = await import("../app/admin/orders/exceptions/email-action.ts");
  const env = process.env;
  try {
    process.env = { ...env, VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation",
      MARKETPLACE_PREVIEW_TEST_INBOX: "owner@example.invalid", MARKETPLACE_PREVIEW_TEST_EMAIL_KEY: "re_test" };
    globalThis.admin = false;
    sent.length = 0;
    await assert.rejects(testNotifications(), /Denied/);
    globalThis.admin = true;
    process.env.VERCEL_ENV = "production";
    assert.match(await testNotifications(), /disabled/);
    assert.equal(sent.length, 0);
    process.env.VERCEL_ENV = "preview";
    response = { data: { data: [1,2,3,4,5].map(id => ({ id: String(id) })) } };
    assert.match(await testNotifications("other@example.invalid"), /accepted five/);
    const { key, message, options } = sent[0];
    assert.equal(key, "re_test");
    assert.equal(message.length, 5);
    assert.equal(new Set(message.map(m => m.subject)).size, 5);
    for (const m of message) {
      assert.equal(m.to, "owner@example.invalid");
      assert.equal(m.from, "orders@outfitinabag.com");
      assert.match(m.subject, /^\[TEST\]/);
      assert.match(m.text, /^Sample only/);
    }
    response.data.data.pop();
    assert.match(await testNotifications(), /unconfirmed/);
    assert.equal(sent[1].options.idempotencyKey, options.idempotencyKey);
  } finally { process.env = env; }
});

test("approval retest sends only the two revised subjects to the configured inbox", async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation",
    MARKETPLACE_PREVIEW_TEST_INBOX: "owner@example.invalid", MARKETPLACE_PREVIEW_TEST_EMAIL_KEY: "re_test" };
  const { testApprovals } = await import("../app/admin/orders/exceptions/email-action.ts");
  globalThis.admin = false;
  await assert.rejects(testApprovals(), /Denied/);
  globalThis.admin = true;
  response = { data: { data: [{id:"one"},{id:"two"}] } };
  assert.match(await testApprovals(), /accepted both/);
  const { message, options } = sent.at(-1);
  assert.equal(options.idempotencyKey, "oiab-preview-approvals-v2");
  assert.equal(message.length, 2);
  assert.match(message[0].subject, /return instructions/);
  assert.match(message[1].subject, /vendor/);
  assert.ok(message.every(m => m.to === "owner@example.invalid" && m.text.includes("The OutfitInABag team")));
});
