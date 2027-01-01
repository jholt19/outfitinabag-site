import { monitorJob } from "@/lib/job-monitor";
import { createHash, timingSafeEqual } from "node:crypto";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { refreshConnectCapabilities } from "@/lib/connect-capabilities";
import { reconcileTransfer } from "@/lib/settlement-adjustments";
import { prisma } from "@/lib/prisma";
import { processVendorTransfer, settlementPolicy } from "@/lib/vendor-settlement";

export const dynamic = "force-dynamic";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function GET(req: Request) {
  return monitorJob("settlement", () => run(req));
}

async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const stripe = checkoutSandbox();
  if (!stripe) return Response.json({ error: "Settlement sandbox is unavailable" }, { status: 503 });

  const now = new Date();
  const vendors = await prisma.vendor.findMany({
    where: {
      stripeAccountId: { not: null },
      OR: [{ stripeCapabilitiesCheckedAt: null }, { stripeCapabilitiesCheckedAt: { lte: new Date(now.getTime() - 60 * 60_000) } }],
    },
    orderBy: { stripeCapabilitiesCheckedAt: { sort: "asc", nulls: "first" } },
    take: 10,
    select: { id: true, stripeAccountId: true },
  });
  let accountErrors = 0;
  for (const vendor of vendors) {
    if (!vendor.stripeAccountId) continue;
    try {
      await refreshConnectCapabilities(stripe, vendor.stripeAccountId);
    } catch {
      accountErrors++;
      await prisma.vendor.updateMany({
        where: { id: vendor.id, stripeAccountId: vendor.stripeAccountId },
        data: { stripeTransfersActive: false, stripeCapabilitiesCheckedAt: now },
      });
    }
  }

  const settled = await prisma.vendorTransfer.findMany({
    where: {
      stripeTransferId: { not: null },
      OR: [{ lastReconciledAt: null }, { lastReconciledAt: { lte: new Date(now.getTime() - 60 * 60_000) } }],
    },
    orderBy: { lastReconciledAt: { sort: "asc", nulls: "first" } },
    select: { id: true, stripeTransferId: true },
    take: 5,
  });
  let reconciliationErrors = 0;
  for (const row of settled) {
    if (!row.stripeTransferId) continue;
    await prisma.vendorTransfer.update({ where: { id: row.id }, data: { lastReconciledAt: now } });
    try {
      await reconcileTransfer(stripe, row.stripeTransferId);
    } catch {
      reconciliationErrors++;
    }
  }
  const policy = settlementPolicy();
  if (!policy) return Response.json({ transfers: "policy_disabled", accountErrors, reconciliationErrors });
  const rows = await prisma.vendorTransfer.findMany({
    where: {
      status: { in: ["PENDING", "RETRY", "PROCESSING", "BLOCKED"] },
      stripeTransferId: null,
      order: { settlementType: "PLATFORM", checkoutHoldId: { not: null }, status: "paid" },
      AND: [
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: 10,
    select: { id: true },
  });
  const outcomes: Record<string, number> = {};
  for (const row of rows) {
    const outcome = await processVendorTransfer(stripe, row.id, policy).catch(() => "retry");
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  return Response.json({ outcomes, accountErrors, reconciliationErrors });
}
