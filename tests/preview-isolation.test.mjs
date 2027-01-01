import assert from "node:assert/strict";
import { test } from "node:test";
import { marketplaceEmailSender, marketplaceSiteOrigin, previewDatabaseTarget, requirePreviewDatabase } from "../lib/preview-isolation.ts";

test("Preview accepts only the pinned isolated pooled and direct database identity", () => {
  const direct = "postgresql://test:pass@ep-sandbox.example.invalid/market";
  const pooled = "postgresql://other:password@ep-sandbox-pooler.example.invalid/market?sslmode=require";
  const env = { VERCEL_ENV: "preview", DATABASE_URL: pooled, DATABASE_URL_UNPOOLED: direct,
    MARKETPLACE_PREVIEW_DATABASE_TARGET: previewDatabaseTarget(direct) };
  assert.doesNotThrow(() => requirePreviewDatabase(env));
  assert.throws(() => requirePreviewDatabase({ ...env, DATABASE_URL: "postgresql://host.example.invalid/production" }), /not verified/);
  assert.throws(() => requirePreviewDatabase({ ...env, MARKETPLACE_PREVIEW_DATABASE_TARGET: undefined }), /not verified/);
  assert.throws(() => requirePreviewDatabase({ ...env, DATABASE_URL_UNPOOLED: undefined }), /not verified/);
});

test("Preview links and email sender ignore inherited production settings", () => {
  const env = {
    VERCEL_ENV: "preview",
    VERCEL_URL: "outfitinabag-preview.vercel.app",
    NEXT_PUBLIC_SITE_URL: "https://www.outfitinabag.com",
    EMAIL_FROM: "orders@outfitinabag.com",
  };
  assert.equal(marketplaceSiteOrigin("https://www.outfitinabag.com", env), "https://outfitinabag-preview.vercel.app");
  assert.equal(marketplaceEmailSender("default@example.com", env), "onboarding@resend.dev");
  assert.throws(() => marketplaceSiteOrigin("https://www.outfitinabag.com", { ...env, VERCEL_URL: undefined }));
  assert.throws(() => marketplaceSiteOrigin("https://www.outfitinabag.com", { ...env, VERCEL_URL: "www.outfitinabag.com" }));
  assert.equal(marketplaceSiteOrigin("http://localhost:3000", { ...env, VERCEL_ENV: "production" }), env.NEXT_PUBLIC_SITE_URL);
  assert.equal(marketplaceEmailSender("default@example.com", { ...env, VERCEL_ENV: "production" }), env.EMAIL_FROM);
});

test("checkout requires the approved Preview commit, branch, request origin and explicit Chicago timezone", async () => {
  const { verifiedPreviewCheckoutOrigin } = await import("../lib/preview-isolation.ts");
  const host = "outfitinabag-site-svnk-mock123-jholt19s-projects.vercel.app";
  const request = `https://${host}/api/create-checkout-session`;
  const sha = "a".repeat(40);
  const env = {
    VERCEL_ENV: "preview", VERCEL_URL: host,
    VERCEL_GIT_COMMIT_REF: "codex/marketplace-launch-reconciliation",
    VERCEL_GIT_COMMIT_SHA: sha, MARKETPLACE_PREVIEW_CHECKOUT_COMMIT: sha,
    MARKETPLACE_MARKET_TIME_ZONE: "America/Chicago",
  };
  assert.equal(verifiedPreviewCheckoutOrigin(request, env), `https://${host}`);
  for (const overrides of [
    { MARKETPLACE_PREVIEW_CHECKOUT_COMMIT: undefined }, { VERCEL_GIT_COMMIT_SHA: "b".repeat(40) },
    { VERCEL_GIT_COMMIT_REF: "another-branch" }, { MARKETPLACE_MARKET_TIME_ZONE: "UTC" },
    { MARKETPLACE_MARKET_TIME_ZONE: undefined }, { VERCEL_ENV: "production" },
    { VERCEL_URL: "older-preview.vercel.app" },
  ]) assert.throws(() => verifiedPreviewCheckoutOrigin(request, { ...env, ...overrides }), /not verified/);
  assert.throws(() => verifiedPreviewCheckoutOrigin("https://older-preview.vercel.app/api/create-checkout-session", env));
});

test("production sender stays fixed while Preview remains isolated", () => {
  for (const EMAIL_FROM of [undefined, "onboarding@resend.dev", "other@outfitinabag.com"]) {
    assert.equal(marketplaceEmailSender("fallback", {VERCEL_ENV:"production", EMAIL_FROM}), "orders@outfitinabag.com");
    assert.equal(marketplaceEmailSender("fallback", {VERCEL_ENV:"preview", EMAIL_FROM}), "onboarding@resend.dev");
  }
});
