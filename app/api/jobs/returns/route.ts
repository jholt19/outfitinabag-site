import { monitorJob } from "@/lib/job-monitor";
import { createHash, timingSafeEqual } from "node:crypto";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";
import { executeRefund, executeReversal } from "@/lib/refund-execution";
import { queueNotice, sendDueNotices } from "@/lib/fulfillment-notices";

const digest = (input: string) => createHash("sha256").update(input).digest();
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return monitorJob("returns", () => run(req));
}

async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const stripe = checkoutSandbox();
  if (!stripe) return Response.json({ error: "Sandbox unavailable" }, { status: 503 });
  const now = new Date();
  const due = { AND: [
    { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
  ] };
  const [refunds, reversals, dueReturns] = await Promise.all([
    prisma.orderRefund.findMany({ where: { executionApproved: true, status: { in: ["APPROVED", "RETRY", "SUBMITTED"] }, ...due },
      orderBy: { createdAt: "asc" }, take: 12, select: { id: true } }),
    prisma.transferReversal.findMany({ where: { status: { in: ["REVIEW", "SUBMITTED"] }, refund: { executionApproved: true, status: "SUCCEEDED" }, ...due },
      orderBy: { id: "asc" }, take: 12, select: { id: true } }),
    prisma.returnRequest.findMany({ where: { status: "APPROVED", shipBy: { gt: now, lte: new Date(now.getTime() + 24 * 60 * 60_000) } },
      orderBy: { shipBy: "asc" }, take: 100, select: { id: true, shipBy: true, order: { select: { email: true } } } }),
  ]);
  const outcomes: Record<string, number> = {};
  const count = (key: string) => { outcomes[key] = (outcomes[key] ?? 0) + 1; };
  for (const row of refunds) count(`refund_${await executeRefund(stripe, row.id).catch(() => "retry")}`);
  for (const row of reversals) count(`reversal_${await executeReversal(stripe, row.id).catch(() => "retry")}`);
  for (const row of dueReturns) await prisma.$transaction((tx) =>
    queueNotice(tx, `return-${row.id}-deadline`, row.order.email, `Your return shipping deadline is ${row.shipBy?.toISOString()}.`));
  Object.assign(outcomes, await sendDueNotices());
  return Response.json(outcomes);
}
