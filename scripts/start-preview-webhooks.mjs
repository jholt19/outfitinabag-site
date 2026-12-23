import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, openSync, closeSync, readFileSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { requirePreviewDatabase, previewDatabaseTarget } from "../lib/preview-isolation.ts";
import { shippingEncryptionReady } from "../lib/shipping-address.ts";
import { createStripeWebhookRelay } from "./stripe-webhook-relay.mjs";

const directHost = "ep-round-morning-av2tlbca.c-11.us-east-1.aws.neon.tech";
const pooledHost = "ep-round-morning-av2tlbca-pooler.c-11.us-east-1.aws.neon.tech";
const platform = "/api/stripe/webhook";
const connect = "/api/stripe/connect-webhook";
const app = "http://127.0.0.1:3105";
const relay = "http://127.0.0.1:3106";
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TERM: process.env.TERM,
  VERCEL_ENV: "preview",
  MARKETPLACE_CHECKOUT_SANDBOX: "enabled",
  MARKETPLACE_SHIPPING_COUNTRIES: "US",
  NEXT_TELEMETRY_DISABLED: "1",
};

function fail(label) {
  throw new Error(`FAIL ${label}`);
}

function requirePrivate(path, isExpectedType) {
  const stat = lstatSync(path);
  if (!isExpectedType(stat) || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    fail("shipping key directory or file permissions");
  }
}

function loadShippingKey(directory) {
  requirePrivate(directory, (stat) => stat.isDirectory());
  const key = join(directory, "key");
  const pin = join(directory, "fingerprint");
  for (const file of [key, pin]) requirePrivate(file, (stat) => stat.isFile());
  env.MARKETPLACE_SHIPPING_KEY = readFileSync(key, "utf8");
  env.MARKETPLACE_PREVIEW_SHIPPING_KEY_FINGERPRINT = readFileSync(pin, "utf8");
  if (!shippingEncryptionReady(env)) fail("Preview shipping key fingerprint");
  console.log("PASS Preview shipping key fingerprint");
}

function exactDatabaseUrl(value, host) {
  try {
    const url = new URL(value);
    return ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === host &&
      (url.port || "5432") === "5432" && url.pathname === "/neondb" &&
      Boolean(url.username) && Boolean(url.password);
  } catch {
    return false;
  }
}

function clearClipboard() {
  execFileSync("/usr/bin/pbcopy", [], { input: "", stdio: ["pipe", "ignore", "ignore"] });
}

function capture(tty, name, label, valid, differentFrom) {
  for (;;) {
    clearClipboard();
    writeSync(tty, `Copy ${label}, then press Return here without pasting: `);
    const byte = Buffer.alloc(1);
    while (true) {
      if (readSync(tty, byte, 0, 1, null) !== 1) fail("Terminal input closed");
      if (byte[0] === 10 || byte[0] === 13) break;
    }
    let value;
    try {
      value = execFileSync("/usr/bin/pbpaste", {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 65_536,
      });
    } finally {
      clearClipboard();
    }
    if (!value || /[\s\p{Cf}]/u.test(value) || !valid(value) ||
        (differentFrom && value === env[differentFrom])) {
      console.error(`FAIL ${name}`);
      continue;
    }
    env[name] = value;
    console.log(`PASS ${name}`);
    return;
  }
}

function loadCredentials() {
  const tty = openSync("/dev/tty", "r+");
  let mode;
  function restore() {
    if (mode !== undefined) {
      execFileSync("/bin/stty", [mode], { stdio: [tty, "ignore", "ignore"] });
      mode = undefined;
    }
  }
  function cancel() {
    try { restore(); } finally { process.exit(130); }
  }

  try {
    mode = execFileSync("/bin/stty", ["-g"], {
      encoding: "utf8", stdio: [tty, "pipe", "ignore"],
    }).trim();
    execFileSync("/bin/stty", ["-echo"], { stdio: [tty, "ignore", "ignore"] });
    process.prependListener("SIGINT", cancel);
    process.prependListener("SIGTERM", cancel);

    const sandboxKey = (value) => /^sk_test_[A-Za-z0-9_-]+$/.test(value);
    const signingSecret = (value) => /^whsec_[A-Za-z0-9_-]+$/.test(value);
    capture(tty, "DATABASE_URL", "the pooled Preview Neon URL", (value) => exactDatabaseUrl(value, pooledHost));
    capture(tty, "DATABASE_URL_UNPOOLED", "the direct Preview Neon URL", (value) => exactDatabaseUrl(value, directHost));
    env.MARKETPLACE_PREVIEW_DATABASE_TARGET = previewDatabaseTarget(`postgresql://${directHost}:5432/neondb`);
    requirePreviewDatabase(env);
    console.log("PASS Preview database isolation");

    capture(tty, "STRIPE_SECRET_KEY", "the OutfitInABag Stripe sandbox API key", sandboxKey);
    capture(tty, "STRIPE_WEBHOOK_SECRET", "the sandbox platform destination signing secret", signingSecret);
    capture(tty, "STRIPE_CONNECT_WEBHOOK_SECRET", "the sandbox Connect destination signing secret",
      signingSecret, "STRIPE_WEBHOOK_SECRET");
    capture(tty, "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "the Clerk Development publishable key",
      (value) => /^pk_test_[A-Za-z0-9_+/=-]+$/.test(value));
    capture(tty, "CLERK_SECRET_KEY", "the Clerk Development secret key", sandboxKey);
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
    try { restore(); } finally { closeSync(tty); }
  }
}

let child, server;
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  server?.close();
  server?.closeAllConnections();
  if (child?.pid) {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }, 5000);
    timer.unref();
  }
  process.exitCode = code;
}

async function probe(base, path, method = "GET", signature) {
  const reply = await fetch(base + path, {
    method, redirect: "manual",
    body: method === "POST" ? "{}" : undefined,
    headers: signature ? { "stripe-signature": signature } : {},
    signal: AbortSignal.timeout(15_000),
  });
  return [reply.status, await reply.text()];
}

async function checkApp() {
  const deadline = Date.now() + 90_000;
  for (const [path, message] of [
    [platform, "Missing Stripe signature."], [connect, "Missing signature"],
  ]) {
    let response;
    while (!stopping && Date.now() < deadline && !response) {
      try { response = await probe(app, path, "POST"); } catch { await delay(500); }
    }
    if (response?.[0] !== 400 || JSON.parse(response[1]).error !== message) {
      fail(`app unsigned rejection at ${path}`);
    }
    console.log(`PASS app unsigned rejection at ${path}`);
  }
}

async function checkRelay(base, label) {
  const cases = [
    ["/", "GET", 404, "Not found"],
    ["/admin", "GET", 404, "Not found"],
    ["/vendor/dashboard", "GET", 404, "Not found"],
    [platform + "?probe=1", "POST", 404, "Not found"],
    ...[platform, connect].flatMap((path) => [
      [path, "GET", 405, "Method not allowed"],
      [path, "POST", 400, "Invalid webhook"],
      [path, "POST", 400, "Invalid webhook", "invalid"],
    ]),
  ];

  for (const [path, method, status, body, signature] of cases) {
    const result = await probe(base, path, method, signature).catch(() => []);
    if (result[0] !== status || result[1] !== body) fail(`${label} ${method} ${path}`);
  }
  console.log(`PASS ${label} rejection checks (${cases.length}/${cases.length})`);
}

try {
  if (process.platform !== "darwin") fail("launcher requires macOS");
  const [directory, tunnelInput] = process.argv.slice(2);
  if (!directory || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnelInput ?? "")) {
    fail("provide the private shipping key directory and exact Quick Tunnel origin");
  }
  for (const file of [".env", ".env.local", ".env.development", ".env.development.local"]) {
    try {
      lstatSync(file);
      fail("unexpected worktree environment file");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  loadShippingKey(directory);
  loadCredentials();
  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));

  child = spawn("npm", ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", "3105"], {
    env, detached: true, stdio: ["ignore", "inherit", "inherit"],
  });
  child.once("error", () => {
    if (!stopping) console.error("FAIL local app startup");
    stop(1);
  });
  child.once("exit", () => {
    if (!stopping) console.error("FAIL local app exited");
    stop(1);
  });
  await checkApp();

  server = createStripeWebhookRelay({
    platformSecret: env.STRIPE_WEBHOOK_SECRET,
    connectSecret: env.STRIPE_CONNECT_WEBHOOK_SECRET,
  });
  server.listen(3106, "127.0.0.1");
  await once(server, "listening");
  await checkRelay(relay, "local relay");
  await checkRelay(tunnelInput, "public tunnel");
  console.log("Ready: app and relay running. Shipping key and rejection checks passed.");
} catch (error) {
  if (!stopping) {
    console.error(error.message?.startsWith("FAIL ") ? error.message : "FAIL local rehearsal setup");
    stop(1);
  }
}
