import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";

const target = new URL(process.env.MARKETPLACE_BROWSER_URL ?? "http://127.0.0.1:3105");
if (!["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)) {
  throw new Error("Run the browser smoke test against a local sandbox server.");
}
const staticOnly = process.env.MARKETPLACE_BROWSER_STATIC === "1";
const profile = mkdtempSync(join(tmpdir(), "oiab-browser-"));
try {
  const browser = process.env.MARKETPLACE_CHROMIUM ?? "chromium";
  const dom = execFileSync(browser, [
    "--headless", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
    "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    `--user-data-dir=${profile}`, "--dump-dom",
    staticOnly ? pathToFileURL(resolve(".next/server/app/sell.html")).href : new URL("/sell", target).href,
  ], { encoding: "utf8", timeout: 25_000, stdio: ["ignore", "pipe", "ignore"] });
  assert.match(dom, /Become a founding vendor/i);
  if (!staticOnly) {
    const unauthenticated = await fetch(new URL("/api/save-order", target), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(unauthenticated.status, 401);
  }
  console.log(staticOnly ? "Chromium rendered the built public storefront page." : "Chromium storefront render and signed-out order write restriction passed.");
} finally {
  rmSync(profile, { recursive: true, force: true });
}
