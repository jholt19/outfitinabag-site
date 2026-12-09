import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

let userId = null;
let privateReads = 0;
const vendor = { id: "vendor-b", clerkUserId: "vendor-b-user" };
globalThis.marketplaceAuthorizationMocks = {
  auth: async () => ({ userId }),
  prisma: {
    vendor: {
      findFirst: async ({ where }) =>
        vendor.id === where.id && vendor.clerkUserId === where.clerkUserId ? vendor : null,
    },
    orderItem: {
      findMany: async () => {
        privateReads++;
        return [{ vendorPayoutCents: 80, payoutStatus: "PENDING" }];
      },
    },
    bundle: {
      updateMany: async ({ where }) => {
        if (where.vendor.clerkUserId === vendor.clerkUserId) privateReads++;
        return { count: Number(where.vendor.clerkUserId === vendor.clerkUserId) };
      },
    },
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubs = {
      "@clerk/nextjs/server": "export const auth = globalThis.marketplaceAuthorizationMocks.auth;",
      "@/lib/prisma": "export const prisma = globalThis.marketplaceAuthorizationMocks.prisma;",
      "next/server": "export const NextResponse = Response;",
      "next/cache": "export const revalidatePath = () => {};",
    };
    if (stubs[specifier]) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

test("earnings route returns amounts only to the owning vendor", async () => {
  const { GET } = await import("../app/api/vendor-earnings/route.ts");
  const request = new Request("http://localhost/api/vendor-earnings?vendorId=vendor-b");

  assert.equal((await GET(request)).status, 401);
  userId = "vendor-a-user";
  assert.equal((await GET(request)).status, 404);
  assert.equal(privateReads, 0);

  userId = vendor.clerkUserId;
  const response = await GET(request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 80, paid: 0, pending: 80, count: 1 });
});

test("bundle submission scopes its write to the signed-in vendor", async () => {
  const { submitBundleForReview } = await import("../app/vendor/bundles/actions/submitForReview.ts");
  const form = new FormData();
  form.set("bundleId", "vendor-b-bundle");
  form.set("vendorId", vendor.id);

  userId = null;
  await assert.rejects(submitBundleForReview(form), /Sign in required/);

  privateReads = 0;
  userId = "vendor-a-user";
  await submitBundleForReview(form);
  assert.equal(privateReads, 0);

  userId = vendor.clerkUserId;
  await submitBundleForReview(form);
  assert.equal(privateReads, 1);
});
