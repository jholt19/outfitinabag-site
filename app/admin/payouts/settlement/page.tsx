import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";
import { recheckPayable, stageMerchandiseRefund } from "@/lib/settlement-adjustments";
import { randomUUID } from "node:crypto";

async function recheck(form: FormData) {
  "use server";
  await requireAdmin();
  const stripe = checkoutSandbox();
  if (!stripe) throw new Error("Settlement sandbox unavailable.");
  await recheckPayable(stripe, String(form.get("transferId") ?? ""));
  revalidatePath("/admin/payouts/settlement");
}

async function stageRefund(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  if (!checkoutSandbox()) throw new Error("Settlement sandbox unavailable.");
  const requestKey = String(form.get("requestKey") ?? "");
  if (!/^[a-f0-9-]{36}$/.test(requestKey)) throw new Error("Invalid refund request.");
  await stageMerchandiseRefund({
    orderId: String(form.get("orderId") ?? ""),
    orderItemId: String(form.get("orderItemId") ?? ""),
    quantity: Number(form.get("quantity")),
    requestKey,
    actorId: userId,
  });
  revalidatePath("/admin/payouts/settlement");
}

export default async function SettlementAdmin({ searchParams }: {
  searchParams: Promise<{ order?: string; item?: string }>;
}) {
  await requireAdmin();
  const selected = await searchParams;
  const now = new Date();
  const [transfers, risks, refunds, reversals, uncertainAccounts] = await Promise.all([
    prisma.vendorTransfer.findMany({
      where: { OR: [
        { status: { in: ["REVIEW", "BLOCKED", "RETRY", "REVERSED", "PARTIAL_REVERSAL"] } },
        { stripeTransferId: null, order: { checkoutHoldId: null } },
      ] },
      include: { vendor: { select: { name: true } }, order: { select: { orderNumber: true } } },
      orderBy: { updatedAt: "desc" }, take: 100,
    }),
    prisma.order.findMany({
      where: { settlementRisk: { not: null } },
      select: { id: true, orderNumber: true, settlementRisk: true, stripeRefundedCents: true },
      orderBy: { createdAt: "desc" }, take: 100,
    }),
    prisma.orderRefund.findMany({
      where: { approvedAt: { not: null } },
      select: { id: true, orderId: true, status: true, merchandiseCents: true, currency: true },
      orderBy: { createdAt: "desc" }, take: 100,
    }),
    prisma.transferReversal.findMany({ where: { status: "REVIEW" }, select: { id: true, refundId: true, amountCents: true }, take: 100 }),
    prisma.vendor.findMany({
      where: { stripeAccountId: null, stripeOnboardingStartedAt: { lte: new Date(now.getTime() - 20 * 60 * 60_000) } },
      select: { id: true, name: true }, take: 100,
    }),
  ]);
  return (
    <main className="mx-auto max-w-5xl space-y-8 px-4 py-10">
      <Link href="/admin/payouts" className="underline">Back to payouts</Link>
      <Link href="/admin/payouts/protection" className="ml-4 underline">Financial protection</Link>
      <h1 className="text-3xl font-semibold">Settlement review</h1>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Transfer exceptions</h2>
        {!transfers.length && <p>No transfer exceptions.</p>}
        {transfers.map((row) => (
          <form key={row.id} action={recheck} className="flex flex-wrap items-center gap-3">
            <Link className="underline" href={`/admin/orders/${row.orderId}`}>Order {row.order.orderNumber}</Link>
            <span>{row.vendor.name} · {row.lastErrorCode ?? (row.transferGroup ? row.status : "Legacy review")}</span>
            {row.reversedCents > 0 && <span>{row.reversedCents} cents reversed</span>}
            {row.transferGroup && <>
              <input type="hidden" name="transferId" value={row.id} />
              <button className="rounded-full border px-3 py-1">Reconcile only</button>
            </>}
          </form>
        ))}
      </section>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Account and payment risks</h2>
        {uncertainAccounts.map((vendor) => <p key={vendor.id}>{vendor.name} · Onboarding attempt needs reconciliation</p>)}
        {risks.map((order) => (
          <p key={order.id}><Link className="underline" href={`/admin/orders/${order.id}`}>Order {order.orderNumber}</Link>
            {" · "}{order.settlementRisk} · Refunded cents {order.stripeRefundedCents}</p>
        ))}
        {!risks.length && !uncertainAccounts.length && <p>No accounts or payments awaiting review.</p>}
      </section>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Stage a merchandise refund</h2>
        <p>Use an eligible order and item ID from the order detail. Staging records the approval and places settlement on hold. It does not issue a refund.</p>
        <form action={stageRefund} className="grid max-w-md gap-3">
          <input type="hidden" name="requestKey" value={randomUUID()} />
          <label>Order ID <input className="w-full rounded-lg border p-2" name="orderId" defaultValue={selected.order} required /></label>
          <label>Order item ID <input className="w-full rounded-lg border p-2" name="orderItemId" defaultValue={selected.item} required /></label>
          <label>Quantity <input className="w-full rounded-lg border p-2" name="quantity" type="number" min="1" required /></label>
          <button className="rounded-full border px-3 py-1">Stage refund</button>
        </form>
        {refunds.map((refund) => (
          <p key={refund.id}>Refund {refund.id} · {refund.status} · {refund.merchandiseCents} {refund.currency} cents</p>
        ))}
        {reversals.map((reversal) => (
          <p key={reversal.id}>Reversal {reversal.id} · Refund {reversal.refundId} · {reversal.amountCents} cents awaiting review</p>
        ))}
      </section>
    </main>
  );
}
