import { spawnSync } from "node:child_process";
import { previewDatabaseTarget, requirePreviewDatabase } from "../lib/preview-isolation.ts";

if (process.argv[2] === "--fingerprint") {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  console.log(previewDatabaseTarget(input.trim()));
} else {
  if (process.env.VERCEL_ENV !== "preview") throw new Error("Set VERCEL_ENV=preview for this operation.");
  requirePreviewDatabase(process.env);
  if (process.argv[2] === "--migrate") {
    const result = spawnSync("./node_modules/.bin/prisma", ["migrate", "deploy"], { stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } else {
    console.log("Pooled and direct database targets match the approved Preview identity.");
  }
}
