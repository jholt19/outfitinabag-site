import Stripe from "stripe";

// Keep this development branch closed to live charges.
export function checkoutSandbox() {
  if (process.env.VERCEL_ENV === "production") return null;
  const key = process.env.STRIPE_SECRET_KEY;
  return process.env.MARKETPLACE_CHECKOUT_SANDBOX === "enabled" &&
    (key?.startsWith("sk_test_") || key?.startsWith("rk_test_"))
    ? new Stripe(key, { apiVersion: "2026-01-28.clover" })
    : null;
}
