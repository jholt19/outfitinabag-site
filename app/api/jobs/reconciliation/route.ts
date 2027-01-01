import { monitorJob } from "@/lib/job-monitor";
import { createHash, timingSafeEqual } from "node:crypto";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function GET(req: Request) {
  return monitorJob("reconciliation", () => run(req));
}

async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const stripe = checkoutSandbox();
  if (!stripe) return Response.json({ error: "Sandbox unavailable" }, { status: 503 });
  const rows = await prisma.order.findMany({
    where: { status: "paid", checkoutHoldId: { not: null }, settlementType: "PLATFORM", stripePaymentId: { not: null },
      stripeFeeObservedAt: null, OR: [
        { stripeFeeCheckedAt: null }, { stripeFeeCheckedAt: { lte: new Date(Date.now() - 60 * 60_000) } },
      ] },
    orderBy: { stripeFeeCheckedAt: { sort: "asc", nulls: "first" } }, take: 10,
    select: { id: true, checkoutHoldId: true, currency: true, stripePaymentId: true, amountTotal: true },
  });
  let observed = 0;
  for (const row of rows) {
    if (!row.stripePaymentId) continue;
    await prisma.order.update({ where: { id: row.id }, data: { stripeFeeCheckedAt: new Date() } });
    try {
      const payment = await stripe.paymentIntents.retrieve(row.stripePaymentId, { expand: ["latest_charge.balance_transaction"] });
      const charge = payment.latest_charge;
      if (payment.livemode || payment.status !== "succeeded" || payment.metadata.holdId !== row.checkoutHoldId ||
          payment.transfer_data?.destination || !charge || typeof charge === "string" || charge.livemode ||
          !charge.paid || !charge.captured || charge.amount_captured !== row.amountTotal || charge.currency !== row.currency) continue;
      const balance = charge.balance_transaction;
      if (!balance || typeof balance === "string" || balance.currency !== row.currency) continue;
      await prisma.order.updateMany({ where: { id: row.id, stripePaymentId: payment.id },
        data: { stripeFeeCents: balance.fee, stripeFeeObservedAt: new Date() } });
      observed++;
    } catch {
      // The exception remains visible and can be retried once the provider is available.
    }
  }
  return Response.json({ checked: rows.length, observed, unmatched: rows.length - observed });
}
