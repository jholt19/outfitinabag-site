import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { queueNotice } from "@/lib/fulfillment-notices";
import { marketplaceSiteOrigin } from "@/lib/preview-isolation";

export async function setVendorStatus(id: string, status: string) {
  if (!["approved", "pending", "rejected"].includes(status)) throw new Error("Invalid status");
  return prisma.$transaction(async tx => {
    const changed = await tx.vendor.updateMany({ where: { id, status: { not: status } }, data: { status } });
    if (!changed.count) return null;
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id }, select: { email: true } });
    const prefix = "vendor:" + Buffer.from(id).toString("hex") + ":";
    // Suppress stale retries after a newer decision.
    await tx.fulfillmentNotice.updateMany({
      where: { key: { startsWith: prefix }, sentAt: null },
      data: { needsReview: true, nextAttemptAt: null, leaseUntil: null },
    });
    if (!vendor.email || status === "pending") return null;
    const key = prefix + randomUUID();
    const message = status === "approved"
      ? "Your OutfitInABag vendor account has been approved. Open your dashboard to manage your bundles and inventory.\n" +
        marketplaceSiteOrigin("https://www.outfitinabag.com") + "/vendor/dashboard"
      : "Thank you for applying to OutfitInABag. Your application was not approved at this time. You are welcome to reapply.";
    await queueNotice(tx, key, vendor.email, message);
    return key;
  });
}
