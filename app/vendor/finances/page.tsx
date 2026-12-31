import { ownedVendor } from "@/lib/authorization";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { centsLabel } from "@/lib/marketplace-ledger";

export default async function VendorFinances() {
  const { userId } = await auth();
  if (!userId) redirect("/account");
  const vendor = await prisma.vendor.findUnique({ where: ownedVendor(userId), select: { id: true } });
  if (!vendor) redirect("/vendor/dashboard");

  const [transfers, recovery] = await Promise.all([
    prisma.vendorTransfer.findMany({ where: { vendorId: vendor.id }, orderBy: { createdAt: "desc" }, take: 100,
      select: { id: true, currency: true, amountCents: true, reversedCents: true, transferAmountCents: true,
        status: true, eligibleAt: true, lastErrorCode: true, order: { select: { orderNumber: true,
          settlementRisk: true, disputes: { select: { status: true } } } } } }),
    prisma.vendorRecovery.groupBy({ by: ["currency"], where: { vendorId: vendor.id, status: "OUTSTANDING" }, _sum: { amountCents: true } }),
  ]);
  return <main className="mx-auto max-w-5xl space-y-6 px-4 py-10">
    <Link href="/vendor/dashboard" className="underline">Vendor dashboard</Link>
    <h1 className="text-3xl font-semibold">Vendor finances</h1>
    <Link href="/vendor/returns" className="underline">Shipments and returns</Link>
    {recovery.map((entry) => <p key={entry.currency}>Outstanding vendor recovery: {centsLabel(BigInt(entry._sum.amountCents ?? 0), entry.currency)}</p>)}
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Recent Stripe transfers</h2>
      {!transfers.length && <p>No vendor transfers recorded.</p>}
      {transfers.map((row) => <article key={row.id} className="space-y-2 rounded-xl border p-4">
        <p>Order {row.order.orderNumber} · {row.status} · {centsLabel(BigInt(row.transferAmountCents ?? row.amountCents), row.currency)}</p>
        <p>Eligible after: {row.eligibleAt?.toISOString() ?? "Awaiting eligibility"}</p>
        {row.reversedCents > 0 && <>
          <p>Reversed: {centsLabel(BigInt(row.reversedCents), row.currency)}</p>
          <p>Net transferred: <strong>{centsLabel(BigInt((row.transferAmountCents ?? row.amountCents) - row.reversedCents), row.currency)}</strong></p>
        </>}
        {(row.order.settlementRisk || row.lastErrorCode || row.order.disputes.length > 0) && <p>This order has a settlement exception or dispute. Contact support for details.</p>}
      </article>)}
    </section>
    <p>Completed transfers reflect the connected Stripe account. Check Stripe for bank payout status.</p>
  </main>;
}
