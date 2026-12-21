import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire, registerHooks } from "node:module";
import { test } from "node:test";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const require = createRequire(import.meta.url);
const { unstable_doesMiddlewareMatch } = require("next/experimental/testing/server");

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@clerk/nextjs/server") {
      return { url: "data:text/javascript,export const clerkMiddleware = () => () => {};", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

let config;
try {
  ({ config } = await import("../proxy.ts"));
} finally {
  hooks.deregister();
}

test("only the two Stripe webhook routes skip Clerk's proxy", () => {
  for (const url of [
    "/api/stripe/webhook",
    "/api/stripe/connect-webhook",
    "/api/stripe/webhook?test=1",
    "/api/stripe/connect-webhook/",
  ]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url }), false, url);
  }
  for (const url of [
    "/api/stripe/connect",
    "/api/stripe/webhook-extra",
    "/api/stripe/connect-webhook/other",
    "/admin",
    "/vendor/dashboard",
    "/trpc/example",
  ]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url }), true, url);
  }
});
