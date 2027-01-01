import { createHash } from "node:crypto";

export function previewDatabaseTarget(value: string) {
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname === "/") {
    throw new Error("Invalid Preview database target.");
  }
  return createHash("sha256").update(
    `${url.hostname.toLowerCase().replace(/-pooler(?=\.)/, "")}:${url.port || "5432"}${url.pathname}`,
  ).digest("hex");
}

export function requirePreviewDatabase(env: NodeJS.ProcessEnv) {
  if (env.VERCEL_ENV !== "preview") return;
  const approved = env.MARKETPLACE_PREVIEW_DATABASE_TARGET;
  if (!approved || !env.DATABASE_URL || !env.DATABASE_URL_UNPOOLED ||
      previewDatabaseTarget(env.DATABASE_URL) !== approved ||
      previewDatabaseTarget(env.DATABASE_URL_UNPOOLED) !== approved) {
    throw new Error("Preview database target is not verified.");
  }
}

export function marketplaceSiteOrigin(fallback: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.VERCEL_ENV === "preview") {
    const host = env.VERCEL_URL;
    if (!host || !/^[a-z0-9-]+\.vercel\.app$/i.test(host)) {
      throw new Error("Restricted Preview hostname is unavailable.");
    }
    return `https://${host}`;
  }
  return env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || fallback;
}

export function verifiedPreviewCheckoutOrigin(requestUrl: string, env: NodeJS.ProcessEnv = process.env) {
  const origin = marketplaceSiteOrigin("", env);
  if (env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "codex/marketplace-launch-reconciliation" ||
      !/^outfitinabag-site-svnk-[a-z0-9]+-jholt19s-projects\.vercel\.app$/.test(env.VERCEL_URL ?? "") ||
      !/^[a-f0-9]{40}$/.test(env.MARKETPLACE_PREVIEW_CHECKOUT_COMMIT ?? "") ||
      env.VERCEL_GIT_COMMIT_SHA !== env.MARKETPLACE_PREVIEW_CHECKOUT_COMMIT ||
      new URL(requestUrl).origin !== origin ||
      env.MARKETPLACE_MARKET_TIME_ZONE !== "America/Chicago") {
    throw new Error("Restricted Preview checkout configuration is not verified.");
  }
  return origin;
}

export const orderSender = "orders@outfitinabag.com";

export function marketplaceEmailSender(fallback: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.VERCEL_ENV === "preview") return "onboarding@resend.dev";
  if (env.VERCEL_ENV === "production") return orderSender;
  return env.EMAIL_FROM || fallback;
}
