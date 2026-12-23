import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { openShipping, sealShipping, shippingEncryptionReady } from "../lib/shipping-address.ts";

test("Preview requires the same pinned shipping key for checkout and address encryption", () => {
  const key = Buffer.alloc(32, 42);
  process.env.VERCEL_ENV = "preview";
  process.env.MARKETPLACE_SHIPPING_KEY = key.toString("base64");
  delete process.env.MARKETPLACE_PREVIEW_SHIPPING_KEY_FINGERPRINT;

  const details = { name: "Synthetic Buyer", address: { line1: "1 Test Street", country: "US" } };
  const session = { id: "cs_test_shipping_fixture", collected_information: { shipping_details: details } };

  assert.equal(shippingEncryptionReady(), false);
  assert.throws(() => sealShipping(session), /not verified/);

  process.env.MARKETPLACE_PREVIEW_SHIPPING_KEY_FINGERPRINT = createHash("sha256").update(key).digest("hex");
  assert.equal(shippingEncryptionReady(), true);
  const encrypted = sealShipping(session);
  assert.deepEqual(openShipping(encrypted, session.id), details);

  process.env.MARKETPLACE_SHIPPING_KEY = Buffer.alloc(32, 24).toString("base64");
  assert.equal(shippingEncryptionReady(), false);
  assert.throws(() => openShipping(encrypted, session.id), /not verified/);

  process.env.VERCEL_ENV = "production";
  assert.equal(shippingEncryptionReady(), true);
});
