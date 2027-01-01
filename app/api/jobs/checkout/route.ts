import { monitorJob } from "@/lib/job-monitor";
import { retryPreviewConfirmations } from "@/lib/finalize-order";
import { createHash, timingSafeEqual } from "node:crypto";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";
import { reconcileCheckout } from "@/lib/reconcile-checkout";

export const dynamic = "force-dynamic";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function GET(req: Request) {
  return monitorJob("checkout", () => run(req));
}

async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = req.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(supplied), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const stripe = checkoutSandbox();
  if (!stripe) return Response.json({ error: "Sandbox checkout is unavailable." }, { status: 503 });

  const holds = await prisma.checkoutHold.findMany({
    where: { status: "HELD", expiresAt: { lte: new Date() } },
    orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
    select: { id: true },
    take: 15,
  });
  const outcomes: Record<string, number> = {};
  for (const { id } of holds) {
    await prisma.checkoutHold.update({ where: { id }, data: { lastCheckedAt: new Date() } });
    const outcome = await reconcileCheckout(stripe, id).catch(() => "retry");
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  const confirmations = await retryPreviewConfirmations();
  return Response.json({ ...outcomes, confirmations });
}
