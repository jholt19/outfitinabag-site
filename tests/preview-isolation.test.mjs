import assert from "node:assert/strict";
import { test } from "node:test";
import { previewDatabaseTarget, requirePreviewDatabase } from "../lib/preview-isolation.ts";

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
