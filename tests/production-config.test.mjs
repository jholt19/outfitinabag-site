import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { spawnSync } from "node:child_process";
import { checkProductionConfig } from "../scripts/check-production-config.mjs";
import { previewDatabaseTarget } from "../lib/preview-isolation.ts";

const direct = "postgresql://fixture:private@ep-fake.region.neon.tech/app?sslmode=require";
const fixture = {
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main", NEXT_PUBLIC_SITE_URL: "https://outfitinabag.com",
  DATABASE_URL: direct.replace("ep-fake.", "ep-fake-pooler."), DATABASE_URL_UNPOOLED: direct,
  AUDIT_PRODUCTION_DATABASE_TARGET: previewDatabaseTarget(direct), AUDIT_PREVIEW_DATABASE_TARGET: "b".repeat(64),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_fixture", CLERK_SECRET_KEY: "sk_live_clerkFixture",
  ADMIN_EMAILS: "ops@fixture.invalid", STRIPE_SECRET_KEY: "sk_live_stripeFixture",
  STRIPE_WEBHOOK_SECRET: "whsec_platformFixture", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connectFixture",
  CRON_SECRET: "schedulerFixtureOnly", MARKETPLACE_CARRIER_WEBHOOK_SECRET: "carrierFixtureOnly",
  MARKETPLACE_SHIPPING_KEY: Buffer.from(Array.from({length:32}, (_,i) => i)).toString("base64"),
  MARKETPLACE_CONNECT_COUNTRY: "US", MARKETPLACE_SHIPPING_COUNTRIES: "US, CA",
  MARKETPLACE_MARKET_TIME_ZONE: "America/Chicago", MARKETPLACE_SETTLEMENT_ANCHOR: "delivery",
  MARKETPLACE_SETTLEMENT_DELAY_HOURS: "360", MARKETPLACE_SETTLEMENT_PROCESSING_FEES: "platform",
  MARKETPLACE_SETTLEMENT_SHIPPING_PROCEEDS: "hold", MARKETPLACE_NEGATIVE_BALANCE_RECOVERY: "manual",
  CLOUDINARY_CLOUD_NAME:"fixture", CLOUDINARY_API_KEY:"1234", CLOUDINARY_API_SECRET:"fixture-secret",
  RESEND_API_KEY: "re_fixture", EMAIL_FROM: "Orders <orders@outfitinabag.com>",
};

test("complete fixture never enables payments and every required input is checked", () => {
  assert.deepEqual(checkProductionConfig(fixture), { issues: [], liveTransactionsEnabled: false });
  for (const name of Object.keys(fixture)) {
    assert.ok(checkProductionConfig({...fixture,[name]:undefined}).issues.length, name);
  }
});

test("rejects crossed environments, weak TLS, incorrect routing and shared credentials", () => {
  for (const [name,value] of Object.entries({
    MARKETPLACE_PREVIEW_CHECKOUT_COMMIT: "fixture", MARKETPLACE_CHECKOUT_SANDBOX: "enabled",
    MARKETPLACE_CONFIRMATION_RETRIES: "enabled", SHIPPO_API_KEY:"shippo_test_fixture",
    STRIPE_SECRET_KEY: "sk_test_fixture", NEXT_PUBLIC_SITE_URL:"https://outfitinabag.com.invalid",
    DATABASE_URL: fixture.DATABASE_URL + "&sslmode=disable", DATABASE_URL_UNPOOLED:direct.replace("app?", "other?"),
    AUDIT_PREVIEW_DATABASE_TARGET:fixture.AUDIT_PRODUCTION_DATABASE_TARGET,
    CLOUDINARY_URL:"cloudinary://1234:fixture-secret@other", NEXT_PUBLIC_COPY:fixture.CRON_SECRET,
    CRON_SECRET:fixture.MARKETPLACE_CARRIER_WEBHOOK_SECRET, NEXT_PUBLIC_TEST:fixture.STRIPE_SECRET_KEY,
    STRIPE_CONNECT_WEBHOOK_SECRET:fixture.STRIPE_WEBHOOK_SECRET, EMAIL_FROM:"onboarding@resend.dev",
  })) assert.ok(checkProductionConfig({...fixture,[name]:value}).issues.length, name);
});

test("CLI fails without disclosing malformed URLs, keys or addresses", () => {
  const run = spawnSync(process.execPath, ["scripts/check-production-config.mjs"], {
    env:{...fixture, DATABASE_URL:"not-a-url-secret-canary", NEXT_PUBLIC_API_KEY:"secret-canary"}, encoding:"utf8",
  });
  assert.equal(run.status,1);
  assert.match(run.stdout,/REVIEW Neon/);
  assert.doesNotMatch(run.stdout + run.stderr,/secret-canary|fixture.invalid|sk_live_|postgresql:|whsec_/);
});

test("production rejects sandbox carrier callbacks before reading a body", async () => {
  const hooks = registerHooks({resolve(name,context,next) {
    if (name === "@/lib/shipment-workflow") return {url:"data:text/javascript,export function verifyDelivery(){throw Error()}",shortCircuit:true};
    return next(name,context);
  }});
  const env = process.env;
  try {
    process.env = {...fixture,MARKETPLACE_CHECKOUT_SANDBOX:"enabled"};
    const {POST} = await import("../app/api/carrier/delivery/route.ts");
    const request = new Request("https://fixture.invalid", {method:"POST",body:"fixture",
      headers:{"x-carrier-signature":"a".repeat(64)}});
    assert.equal((await POST(request)).status,404);
    assert.equal(request.bodyUsed,false);
  } finally {
    process.env = env;
    hooks.deregister();
  }
});
