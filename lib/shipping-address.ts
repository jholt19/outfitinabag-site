import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type Stripe from "stripe";

function shippingKey(env = process.env) {
  const encoded = env.MARKETPLACE_SHIPPING_KEY;
  const key = Buffer.from(encoded ?? "", "base64");
  if (key.length !== 32) throw new Error("Shipping encryption is unavailable.");
  if (env.VERCEL_ENV === "preview") {
    const approved = env.MARKETPLACE_PREVIEW_SHIPPING_KEY_FINGERPRINT;
    const fingerprint = createHash("sha256").update(key).digest("hex");
    if (fingerprint !== approved) throw new Error("Preview shipping encryption is not verified.");
  }
  return key;
}

export function shippingEncryptionReady(env = process.env) {
  try {
    shippingKey(env);
    return true;
  } catch {
    return false;
  }
}

export function sealShipping(session: Stripe.Checkout.Session) {
  const shipping = session.collected_information?.shipping_details;
  if (!shipping?.name || !shipping.address?.line1 || !shipping.address.country) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", shippingKey(), nonce);
  cipher.setAAD(Buffer.from(session.id));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(shipping), "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
}

export function openShipping(envelope: string, sessionId: string) {
  const [version, nonce, tag, ciphertext] = envelope.split(".");
  if (version !== "v1") throw new Error("Unsupported shipping encryption version.");
  const decipher = createDecipheriv("aes-256-gcm", shippingKey(), Buffer.from(nonce, "base64"));
  decipher.setAAD(Buffer.from(sessionId));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")), decipher.final(),
  ]).toString("utf8")) as { name: string; address: Stripe.Address };
}
