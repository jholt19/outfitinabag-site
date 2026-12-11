import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { marketplaceTotals, centsLabel, reconciliationExceptions } from "@/lib/marketplace-ledger";
import { planRecovery } from "@/lib/recovery-planning";
import { prisma } from "@/lib/prisma";

async function propose(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  if (!checkoutSandbox()) throw new Error("Recovery planning requires the sandbox.");
  await planRecovery({ recoveryId: String(form.get("recovery")), payableId: String(form.get("payable")),
    cents: Number(form.get("cents")), actorId: userId });
  revalidatePath("/admin/payouts/reconciliation");
}

const labels: Record<string, string> = {
  MERCHANDISE_GROSS: "Gross merchandise", MERCHANDISE_DISCOUNT: "Merchandise discounts",
  PLATFORM_COMMISSION: "Platform commissions", VENDOR_EARNED: "Vendor merchandise earnings",
  SHIPPING_COLLECTED: "Shipping collected", TAX_COLLECTED: "Tax collected",
  PROCESSING_FEE: "Observed processing fees", TRANSFER_PENDING: "Pending vendor transfers",
  TRANSFER_COMPLETED: "Completed Stripe transfers", TRANSFER_REVERSED: "Transfer reversals",
  CUSTOMER_REFUND: "Customer refunds", COMMISSION_REFUNDED: "Commission refunded",
  VENDOR_ENTITLEMENT_REFUNDED: "Vendor merchandise refunded", SHIPPING_REFUNDED: "Shipping refunded",
  TAX_REFUNDED: "Tax refunded", DISPUTE_OPEN: "Open dispute exposure",
  CHARGEBACK_LOST: "Lost chargebacks", VENDOR_RECOVERY_OUTSTANDING: "Outstanding vendor recovery",
};

export default async function ReconciliationPage() {
  await requireAdmin();
  const [totals, exceptions, plans, balances, payables] = await Promise.all([
    marketplaceTotals(), reconciliationExceptions(),
    prisma.recoveryPlan.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.vendorRecovery.findMany({ where: { status: "OUTSTANDING" }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.vendorTransfer.findMany({ where: { stripeTransferId: null, attempts: 0, order: { checkoutHoldId: { not: null }, settlementType: "PLATFORM" } },
      select: { id: true, vendorId: true, amountCents: true, eligibleAt: true, currency: true }, orderBy: { createdAt: "desc" }, take: 60 }),
  ]);

  return <main className="mx-auto max-w-5xl space-y-6 px-4 py-10">
    <Link href="/admin/payouts/protection" className="underline">Financial protection</Link>
    <h1 className="text-3xl font-semibold">Marketplace reconciliation</h1>
    {!totals.length && <p>No financial activity has been recorded.</p>}
    {totals.map(({ currency, totals: amounts, netRecordedRevenue }) => <section key={currency} className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-xl font-semibold">{currency.toUpperCase()}</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        {Object.entries(labels).map(([kind, label]) => <div key={kind}>
          <dt>{label}</dt><dd className="font-semibold">{centsLabel(amounts.get(kind) ?? BigInt(0), currency)}</dd>
        </div>)}
      </dl>
      <p>Recorded net commission after refund adjustments and observed fees: <strong>{centsLabel(netRecordedRevenue, currency)}</strong></p>
      <p>Open dispute and vendor recovery amounts may overlap. Treat them as separate exposures and review missing fees and historical exceptions before closing the books.</p>
    </section>)}
    <section className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-xl font-semibold">Reconciliation exceptions</h2>
      {!exceptions.length && <p>No exceptions in recorded transactions.</p>}
      {exceptions.map((row) => <p key={`${row.orderId}-${row.code}`}>
        <Link className="underline" href={`/admin/orders/${row.orderId}`}>Order {row.orderNumber ?? row.orderId}</Link> · {row.code}
      </p>)}
    </section>
    <section className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-xl font-semibold">Vendor recovery proposals</h2>
      <p>Proposals record a capped amount and an audit entry. Automatic deductions are disabled.</p>
      {balances.map((balance) => <form key={balance.id} action={propose} className="grid gap-2 border-t pt-3">
        <input type="hidden" name="recovery" value={balance.id} />
        <p>Recovery {balance.id} · {centsLabel(BigInt(balance.amountCents), balance.currency)}</p>
        <label>Future payable <select name="payable" required className="max-w-full rounded border">
          <option value="">Choose a payable</option>
          {payables.filter((row) => row.vendorId === balance.vendorId && row.currency === balance.currency).map((row) =>
            <option key={row.id} value={row.id}>{row.id} · {centsLabel(BigInt(row.amountCents), row.currency)} · {row.eligibleAt?.toISOString() ?? "Awaiting eligibility"}</option>)}
        </select></label>
        <label>Proposed cents <input name="cents" type="number" min="1" max={balance.amountCents} required /></label>
        <button className="w-fit rounded-full border px-3 py-1">Record proposal</button>
      </form>)}
      {plans.map((plan) => <p key={plan.id}>{plan.state} · {centsLabel(BigInt(plan.amountCents), plan.currency)} · {plan.id}</p>)}
    </section>
  </main>;
}
