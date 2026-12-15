import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { isAdminIdentity, ownedOrder, ownedVendor, verifiedPrimaryEmail } from "../lib/authorization.ts";
import { isOwnedCloudinaryImage, isSupportedImage } from "../lib/image-upload.ts";

const principal = {
  primaryEmailAddressId: "primary",
  emailAddresses: [
    { id: "secondary", emailAddress: "owner@example.com", verification: { status: "verified" } },
    { id: "primary", emailAddress: "Vendor@example.com", verification: { status: "verified" } },
  ],
};

test("admin requires the verified primary identity on the allowlist", () => {
  assert.equal(isAdminIdentity(null, "owner@example.com"), false);
  assert.equal(isAdminIdentity(principal, "owner@example.com"), false);
  assert.equal(isAdminIdentity(principal, " VENDOR@example.com "), true);
  const unverified = {
    ...principal,
    emailAddresses: [{ ...principal.emailAddresses[1], verification: { status: "unverified" } }],
  };
  assert.equal(verifiedPrimaryEmail(unverified), null);
  assert.equal(isAdminIdentity(unverified, "vendor@example.com"), false);
});

test("explicit object IDs stay scoped to the signed-in owner", () => {
  assert.deepEqual(ownedVendor("vendor-a-clerk", "vendor-b"), {
    id: "vendor-b", clerkUserId: "vendor-a-clerk", status: { equals: "approved", mode: "insensitive" },
  });
  assert.deepEqual(ownedOrder("customer-a", "order-b"), {
    id: "order-b", clerkUserId: "customer-a",
  });
});

test("uploads enforce an image type, size limit, and Cloudinary account boundary", () => {
  assert.equal(isSupportedImage(new File(["image"], "x.png", { type: "image/png" })), true);
  assert.equal(isSupportedImage(new File(["svg"], "x.svg", { type: "image/svg+xml" })), false);
  assert.equal(isSupportedImage(new File([new Uint8Array(6 * 1024 * 1024)], "x.png", { type: "image/png" })), false);
  assert.equal(isOwnedCloudinaryImage("https://res.cloudinary.com/example/image/upload/x.png", "example"), true);
  assert.equal(isOwnedCloudinaryImage("https://res.cloudinary.com/other/image/upload/x.png", "example"), false);
  assert.equal(isOwnedCloudinaryImage("https://example.com/image.png", "example"), false);
});

test("admin pages and exported actions call the server authorization guard", () => {
  const files = readdirSync("app/admin", { recursive: true, encoding: "utf8" });
  for (const file of files.filter((file) => file.endsWith("page.tsx") || file.includes("actions") && file.endsWith(".ts"))) {
    const source = readFileSync(`app/admin/${file}`, "utf8");
    const guardedEntryPoints = source.match(/await requireAdmin\(\)/g) ?? [];
    const handlers = source.match(/export (?:default )?async function|^  "use server";/gm) ?? [];
    assert.ok(handlers.length && handlers.length === guardedEntryPoints.length, file);
  }
});
