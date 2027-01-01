import { pathToFileURL } from "node:url";
import { previewDatabaseTarget } from "../lib/preview-isolation.ts";

function databaseTarget(value, pooled) {
  try {
    const url = new URL(value);
    const tls = url.searchParams.getAll("sslmode");
    if (!url.hostname.endsWith(".neon.tech") || url.hostname.split(".")[0].endsWith("-pooler") !== pooled ||
        !url.username || !url.password || !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
        tls.length !== 1 || !["require", "verify-full"].includes(tls[0]) ||
        [...url.searchParams.keys()].some(k => !["sslmode", "channel_binding", "connection_limit", "pool_timeout", "connect_timeout", "pgbouncer"].includes(k))) return null;
    return previewDatabaseTarget(value);
  } catch {
    return null;
  }
}

function imageAccount(env) {
  const { CLOUDINARY_URL: value, CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_API_KEY: key, CLOUDINARY_API_SECRET: secret } = env;
  if (!cloud?.trim() || !key?.trim() || !secret?.trim()) return false;
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "cloudinary:" && url.hostname === cloud &&
      decodeURIComponent(url.username) === key && decodeURIComponent(url.password) === secret;
  } catch {
    return false;
  }
}

// Offline inventory only. Fixed labels keep malformed values and credentials out of logs.
export function checkProductionConfig(env) {
  const issues = [];
  const check = (ok, label) => { if (!ok) issues.push(label); };
  const has = (name, pattern) => pattern.test(env[name] ?? "");
  check(env.VERCEL_ENV === "production" && env.VERCEL_GIT_COMMIT_REF === "main", "Production scope and main branch");
  check(has("NEXT_PUBLIC_SITE_URL", /^https:\/\/(www\.)?outfitinabag\.com\/?$/i), "Canonical HTTPS storefront");
  check(!Object.keys(env).some(k => k.startsWith("MARKETPLACE_PREVIEW_") && env[k]) &&
    env.MARKETPLACE_CHECKOUT_SANDBOX !== "enabled" && env.MARKETPLACE_CONFIRMATION_RETRIES !== "enabled" &&
    !env.SHIPPO_API_KEY?.startsWith("shippo_test_"), "Remove Preview settings and sandbox flags");
  const pooled = databaseTarget(env.DATABASE_URL, true);
  const direct = databaseTarget(env.DATABASE_URL_UNPOOLED, false);
  check(pooled && pooled === direct && direct === env.AUDIT_PRODUCTION_DATABASE_TARGET &&
    has("AUDIT_PREVIEW_DATABASE_TARGET", /^[a-f0-9]{64}$/) && direct !== env.AUDIT_PREVIEW_DATABASE_TARGET,
    "Neon TLS, pooled/direct pairing and independent production and Preview pins");
  check(has("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", /^pk_live_\S+$/) && has("CLERK_SECRET_KEY", /^sk_live_\S+$/),
    "Clerk production key formats");
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  check(env.ADMIN_EMAILS?.split(",").every(v => email.test(v.trim()) && !/clerk_test|@example\.com$/i.test(v.trim())),
    "Administrator allowlist");
  check(has("STRIPE_SECRET_KEY", /^(sk|rk)_live_\S+$/) && env.STRIPE_SECRET_KEY !== env.CLERK_SECRET_KEY,
    "Stripe production key format and separation");
  check(has("STRIPE_WEBHOOK_SECRET", /^whsec_\S+$/) && has("STRIPE_CONNECT_WEBHOOK_SECRET", /^whsec_\S+$/) &&
    env.STRIPE_WEBHOOK_SECRET !== env.STRIPE_CONNECT_WEBHOOK_SECRET, "Separate Stripe platform and Connect signing secrets");
  check(has("CRON_SECRET", /^\S{16,}$/) && has("MARKETPLACE_CARRIER_WEBHOOK_SECRET", /^\S{16,}$/) &&
    new Set([env.CRON_SECRET, env.MARKETPLACE_CARRIER_WEBHOOK_SECRET, env.STRIPE_WEBHOOK_SECRET,
      env.STRIPE_CONNECT_WEBHOOK_SECRET]).size === 4, "Distinct scheduler and carrier secrets");
  const key = Buffer.from(env.MARKETPLACE_SHIPPING_KEY ?? "", "base64");
  check(key.length === 32 && key.toString("base64") === env.MARKETPLACE_SHIPPING_KEY && new Set(key).size > 1,
    "Shipping encryption key format");
  check(has("MARKETPLACE_CONNECT_COUNTRY", /^[A-Z]{2}$/) &&
    has("MARKETPLACE_SHIPPING_COUNTRIES", /^[A-Z]{2}(,\s*[A-Z]{2})*$/) &&
    ["America/Chicago", "UTC"].includes(env.MARKETPLACE_MARKET_TIME_ZONE), "Country codes and explicit market timezone");
  check(env.MARKETPLACE_SETTLEMENT_ANCHOR === "delivery" && has("MARKETPLACE_SETTLEMENT_DELAY_HOURS", /^\d{1,4}$/) &&
    env.MARKETPLACE_SETTLEMENT_PROCESSING_FEES === "platform" && env.MARKETPLACE_SETTLEMENT_SHIPPING_PROCEEDS === "hold" &&
    env.MARKETPLACE_NEGATIVE_BALANCE_RECOVERY === "manual", "Delivery settlement and recovery policy");
  check(has("RESEND_API_KEY", /^re_\S+$/) && has("EMAIL_FROM", /^[^\r\n]*?[^\s@<>]+@([a-z0-9-]+\.)*outfitinabag\.com>?$/i),
    "Resend key format and branded sender");
  check(imageAccount(env), "Cloudinary account and upload credentials");
  const privateValues = new Set(Object.entries(env).filter(([k,v]) =>
    v && !k.startsWith("NEXT_PUBLIC_") && /SECRET|DATABASE_URL|SHIPPING_KEY|API_KEY|CLOUDINARY_URL/.test(k)).map(([,v]) => v));
  check(!Object.keys(env).some(k => k.startsWith("NEXT_PUBLIC_") && env[k] &&
    (privateValues.has(env[k]) || /SECRET|DATABASE_URL|PRIVATE_KEY|SHIPPING_KEY|API_KEY/.test(k) || /^(sk_|rk_|whsec_|postgres(ql)?:\/\/|shippo_live_)/i.test(env[k]))),
    "Private configuration in public variables");
  return { issues, liveTransactionsEnabled: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { issues } = checkProductionConfig(process.env);
  for (const issue of issues) console.log("REVIEW", issue);
  console.log("Offline configuration checks only. Live integration unavailable in this branch.");
  process.exitCode = issues.length ? 1 : 0;
}
