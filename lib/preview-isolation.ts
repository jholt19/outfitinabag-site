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
