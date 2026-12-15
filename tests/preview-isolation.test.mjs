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
