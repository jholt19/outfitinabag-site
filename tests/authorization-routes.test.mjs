import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

let userId = null;
let privateReads = 0;
const applications = [];
const legacyVendors = [];

function isApprovedOwner(where) {
  return vendor.clerkUserId === where.clerkUserId &&
    vendor.status.toLowerCase() === where.status?.equals;
}
const vendor = { id: "vendor-b", clerkUserId: "vendor-b-user", status: "approved" };
globalThis.marketplaceAuthorizationMocks = {
  auth: async () => ({ userId }),
  prisma: {
    vendor: {
      findFirst: async ({ where }) =>
        vendor.id === where.id && isApprovedOwner(where) ? vendor : null,
      findUnique: async () => null,
      create: async ({ data }) => {
        legacyVendors.push(data);
        return { id: "legacy-vendor", ...data };
      },
    },
    vendorApplication: {
      create: async ({ data }) => {
        applications.push(data);
        return { id: "application", ...data };
      },
    },
    vendorTransfer: {
      findMany: async ({ where }) => {
        privateReads++;
        assert.equal(where.vendorId, vendor.id);
        return [];
      },
    },
    orderItem: {
      count: async ({ where }) => {
        assert.equal(where.vendorId, vendor.id);
        return 1;
      },
      findMany: async () => {
        privateReads++;
        return [{ vendorPayoutCents: 80, payoutStatus: "PENDING" }];
      },
    },
    bundle: {
      updateMany: async ({ where }) => {
        if (isApprovedOwner(where.vendor)) privateReads++;
        return { count: Number(isApprovedOwner(where.vendor)) };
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

test("both public application routes persist pending status even if the request supplies approval", async () => {
  const legacy = await import("../app/api/vendor/apply/route.ts");
  const current = await import("../app/api/vendor-applications/route.ts");
  const body = { name: "Synthetic", email: "legacy@example.com", brandName: "Synthetic",
    contactEmail: "current@example.com", products: "Outfits", status: "approved", clerkUserId: "attacker" };
  for (const [path, route] of [["vendor/apply", legacy], ["vendor-applications", current]]) {
    const response = await route.POST(new Request(`http://localhost/api/${path}`, {
      method: "POST", body: JSON.stringify(body),
    }));
    assert.equal(response.status, 200);
  }

  assert.equal(legacyVendors[0].status, "PENDING");
  assert.equal(legacyVendors[0].clerkUserId, undefined);
  assert.equal(applications[0].status, "PENDING");
});

test("previously linked vendors lose earnings and product submission access if unapproved", async () => {
  const { GET } = await import("../app/api/vendor-earnings/route.ts");
  const { submitBundleForReview } = await import("../app/vendor/bundles/actions/submitForReview.ts");
  const form = new FormData();
  form.set("bundleId", "vendor-b-bundle");
  userId = vendor.clerkUserId;
  privateReads = 0;
  try {
    for (const status of ["PENDING", "rejected"]) {
      vendor.status = status;
      assert.equal((await GET(new Request("http://localhost/api/vendor-earnings?vendorId=vendor-b"))).status, 404);
      await submitBundleForReview(form);
    }
    assert.equal(privateReads, 0);
  } finally {
    vendor.status = "approved";
  }
});
