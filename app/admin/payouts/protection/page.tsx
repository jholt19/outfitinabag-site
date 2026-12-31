import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { approvedPolicy } from "@/lib/financial-policy";
import { prisma } from "@/lib/prisma";

function value(form: FormData, name: string, max: number, min = 0) {
  const raw = String(form.get(name) ?? "");
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error("Invalid financial configuration.");
  }
  return parsed;
}

async function updatePolicy(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  if (!checkoutSandbox()) throw new Error("Financial controls require sandbox mode.");
  const data = {
    transfersSuspended: form.has("paused"),
    returnDays: value(form, "returnDays", 365, 1),
    returnShipDays: value(form, "returnShipDays", 365, 1),
    settlementDays: value(form, "settlementDays", 730, 1),
    reserveBps: value(form, "reserveBps", 10_000),
    reserveDays: value(form, "reserveDays", 730, 1),
  };
  if (data.settlementDays <= data.returnDays) throw new Error("Settlement must follow the return window.");
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(889714)`;
    const previous = await tx.financialControl.findUnique({ where: { id: "marketplace" } });
    await tx.financialControl.upsert({ where: { id: "marketplace" }, update: data, create: { id: "marketplace", ...data } });
    await tx.financialAudit.create({ data: {
      actorId: userId, kind: "POLICY_CHANGED", subjectId: "marketplace", detail: { previous, next: data },
    } });
  });
  revalidatePath("/admin/payouts/protection");
}

async function updateVendorRisk(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  if (!checkoutSandbox()) throw new Error("Financial controls require sandbox mode.");
  const id = String(form.get("vendorId") ?? "");
  const riskTier = String(form.get("riskTier") ?? "");
  if (!["STANDARD", "NEW", "ELEVATED", "RESTRICTED"].includes(riskTier)) throw new Error("Invalid risk classification.");
  const next = {
    riskTier, settlementSuspended: form.has("paused"),
    salesLimitCents: form.get("salesLimitCents") === "" ? null : value(form, "salesLimitCents", 2_147_483_647),
    proposedReserveBps: form.get("proposedReserveBps") === "" ? null : value(form, "proposedReserveBps", 10_000),
  };
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id = ${id} FOR UPDATE`;
    const previous = await tx.vendor.findUniqueOrThrow({
      where: { id }, select: { riskTier: true, settlementSuspended: true, salesLimitCents: true, proposedReserveBps: true },
    });
    await tx.vendor.update({ where: { id }, data: next });
    await tx.financialAudit.create({ data: {
      actorId: userId, kind: "VENDOR_RISK_CHANGED", subjectId: id, detail: { previous, next },
    } });
  });
  revalidatePath("/admin/payouts/protection");
}

async function placeOrderHold(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  if (!checkoutSandbox()) throw new Error("Financial controls require sandbox mode.");
  const id = String(form.get("orderId") ?? "");
  const reason = String(form.get("reason") ?? "");
  if (!["MANUAL_FRAUD_REVIEW", "DELIVERY_ISSUE", "MANUAL_FINANCIAL_REVIEW"].includes(reason)) throw new Error("Invalid hold reason.");
  await prisma.$transaction(async (tx) => {
    const result = await tx.order.updateMany({ where: { id, settlementRisk: null }, data: { settlementRisk: reason } });
    if (result.count) await tx.financialAudit.create({ data: {
      actorId: userId, kind: "ORDER_HOLD_PLACED", subjectId: id, detail: { reason },
    } });
  });
  revalidatePath("/admin/payouts/protection");
}

const amount = (cents: number | null) => `$${((cents ?? 0) / 100).toFixed(2)}`;

export default async function FinancialProtection() {
  await requireAdmin();
  const now = new Date();
  const [policy, vendors, orders, transfers, due, reserves, refunds, disputes, reversals, audit] = await Promise.all([
    prisma.financialControl.findUnique({ where: { id: "marketplace" } }),
    prisma.vendor.findMany({ take: 100, orderBy: { name: "asc" }, select: {
      id: true, name: true, riskTier: true, settlementSuspended: true, salesLimitCents: true, proposedReserveBps: true,
    } }),
    prisma.order.aggregate({ where: { status: "paid", currency: "usd" }, _sum: { gmvCents: true, discountCents: true, platformFeeCents: true, stripeFeeCents: true } }),
    prisma.vendorTransfer.groupBy({ by: ["status"], where: { currency: "usd" }, _sum: { amountCents: true, reversedCents: true } }),
    prisma.vendorTransfer.aggregate({ where: { currency: "usd", status: "PENDING", eligibleAt: { lte: now }, stripeTransferId: null }, _sum: { amountCents: true } }),
    prisma.vendorReserve.aggregate({ where: { releasedAt: null, currency: "usd" }, _sum: { amountCents: true } }),
    prisma.orderRefund.aggregate({ where: { status: { in: ["PENDING", "APPROVED", "SUBMITTED"] }, currency: "usd" },
      _sum: { merchandiseCents: true, shippingCents: true, taxCents: true } }),
    prisma.paymentDispute.aggregate({ where: { status: { notIn: ["won", "warning_closed"] }, currency: "usd" }, _sum: { amountCents: true } }),
    prisma.transferReversal.aggregate({ where: { status: { in: ["REVIEW", "FAILED", "SUBMITTED"] }, transfer: { currency: "usd" } }, _sum: { amountCents: true } }),
    prisma.financialAudit.findMany({ take: 30, orderBy: { createdAt: "desc" } }),
  ]);
  const terms = policy ?? { ...approvedPolicy, transfersSuspended: false };
  return <main className="mx-auto max-w-5xl space-y-6 px-4 py-10">
    <Link href="/admin/payouts/settlement" className="underline">Settlement exceptions</Link>
    <h1 className="text-3xl font-semibold">Financial protection</h1>
    <Link href="/admin/payouts/reconciliation" className="underline">Marketplace reconciliation</Link>
    <section className="grid gap-2 rounded-xl border p-4 sm:grid-cols-2">
      <p>Recorded gross merchandise {amount((orders._sum.gmvCents ?? 0) + (orders._sum.discountCents ?? 0))}</p>
      <p>Platform commissions before refunds {amount(orders._sum.platformFeeCents)}</p>
      <p>Recorded Stripe fees {amount(orders._sum.stripeFeeCents)} (coverage may be incomplete)</p>
      <p>Scheduled transfers due for checks {amount(due._sum.amountCents)}</p>
      <p>Outstanding refund instructions {amount((refunds._sum.merchandiseCents ?? 0) + (refunds._sum.shippingCents ?? 0) + (refunds._sum.taxCents ?? 0))}</p>
      <p>Disputed exposure {amount(disputes._sum.amountCents)}</p>
      <p>Vendor reserve liabilities {amount(reserves._sum.amountCents)}</p>
      <p>Reversals awaiting recovery {amount(reversals._sum.amountCents)}</p>
      {transfers.map((entry) => <p key={entry.status}>{entry.status} · {amount(entry._sum.amountCents)} · reversed {amount(entry._sum.reversedCents)}</p>)}
    </section>
    <form action={updatePolicy} className="grid gap-3 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Marketplace controls</h2>
      <label><input type="checkbox" name="paused" defaultChecked={terms.transfersSuspended} /> Suspend new transfers</label>
      {(["returnDays", "returnShipDays", "settlementDays", "reserveBps", "reserveDays"] as const).map((field, index) =>
        <label key={field} className="flex flex-wrap gap-2">{["Return window (days)", "Return shipping window (days)", "Settlement delay (days)", "Proposed reserve (basis points)", "Proposed reserve hold (days)"][index]}
          <input className="rounded border px-2" type="number" name={field} defaultValue={terms[field]} required />
        </label>)}
      <p>Purchase terms apply to new checkout reservations. Reserve funding is disabled.</p>
      <button className="w-fit rounded-full border px-4 py-2">Save marketplace controls</button>
    </form>
    <form action={placeOrderHold} className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
      <h2 className="w-full text-xl font-semibold">Hold an order</h2>
      <label>Order ID <input required name="orderId" className="rounded border px-2" /></label>
      <label>Reason <select name="reason">
        <option value="MANUAL_FRAUD_REVIEW">Fraud investigation</option>
        <option value="DELIVERY_ISSUE">Unresolved delivery</option>
        <option value="MANUAL_FINANCIAL_REVIEW">Financial review</option>
      </select></label>
      <button className="rounded-full border px-4 py-2">Place hold</button>
    </form>
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Vendor risk</h2>
      {vendors.map((vendor) => <form key={vendor.id} action={updateVendorRisk} className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
        <input type="hidden" name="vendorId" value={vendor.id} />
        <strong className="w-full">{vendor.name}</strong>
        <label>Risk <select name="riskTier" defaultValue={vendor.riskTier}>
          {["STANDARD", "NEW", "ELEVATED", "RESTRICTED"].map((tier) => <option key={tier}>{tier}</option>)}
        </select></label>
        <label><input name="paused" type="checkbox" defaultChecked={vendor.settlementSuspended} /> Suspend transfers</label>
        <label>24-hour sales cap (cents) <input name="salesLimitCents" type="number" defaultValue={vendor.salesLimitCents ?? ""} /></label>
        <label>Proposed reserve (bps) <input name="proposedReserveBps" type="number" defaultValue={vendor.proposedReserveBps ?? ""} /></label>
        <button className="rounded-full border px-3 py-1">Save vendor controls</button>
      </form>)}
    </section>
    <section className="space-y-2"><h2 className="text-xl font-semibold">Recent controls and alerts</h2>
      {audit.map((entry) => <p key={entry.id}>{entry.kind} · {entry.subjectId} · {entry.createdAt.toISOString()}</p>)}
    </section>
  </main>;
}
