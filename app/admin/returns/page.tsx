import Link from "next/link";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { approveShipmentReturn } from "@/lib/return-foundation";
import { updateReturn } from "@/lib/return-management";
import { verifyDelivery } from "@/lib/shipment-workflow";
import { RefundStagingForm } from "./refund-staging-form";

async function manageReturn(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  const id = String(form.get("id"));
  const operation = form.get("operation");
  const detail = String(form.get("detail") ?? "").trim();
  if (!detail || detail.length > 1200) throw new Error("A documented decision is required.");
  if (operation === "APPROVE") await approveShipmentReturn(id, userId, new Date(), detail);
  if (operation === "DENY" || operation === "RESOLVE" || operation === "CLOSE") {
    await updateReturn({ id, actorId: userId, role: "admin", event: operation, detail });
  }
  revalidatePath("/admin/returns");
}

async function deliveryException(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  await verifyDelivery({ shipmentId: String(form.get("shipment")), deliveredAt: new Date(String(form.get("deliveredAt"))),
    evidence: String(form.get("evidence")), eventId: `admin:${randomUUID()}`, actorId: userId });
  revalidatePath("/admin/returns");
}

async function releaseHold(form: FormData) {
  "use server";
  const { userId } = await requireAdmin();
  const orderId = String(form.get("order"));
  const reason = String(form.get("reason")).trim();
  if (!reason || reason.length > 500) throw new Error("Document the reason.");
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const changed = await tx.order.updateMany({
      where: { id: orderId, settlementRisk: { in: ["DELIVERY_ISSUE", "MANUAL_FINANCIAL_REVIEW", "MANUAL_FRAUD_REVIEW"] },
        stripeRefundedCents: 0, disputes: { none: {} },
        returnRequests: { none: { status: { notIn: ["CLOSED", "CANCELLED", "REJECTED", "REFUNDED"] } } } },
      data: { settlementRisk: null },
    });
    if (changed.count) {
      await tx.financialAudit.create({ data: { actorId: userId, kind: "ORDER_HOLD_RELEASED", subjectId: orderId, detail: { reason } } });
      await tx.vendorTransfer.updateMany({
        where: { orderId, attempts: 0, stripeTransferId: null, status: "REVIEW", lastErrorCode: "ORDER_HAS_FINANCIAL_RISK" },
        data: { status: "PENDING", nextAttemptAt: null, lastErrorCode: null },
      });
    }
  });
  revalidatePath("/admin/returns");
}

export default async function AdminReturns({ searchParams }: { searchParams: Promise<{ stagedRefund?: string }> }) {
  await requireAdmin();
  const { stagedRefund } = await searchParams;
  const receipt = typeof stagedRefund === "string" && /^[a-z0-9_-]{1,80}$/i.test(stagedRefund)
    ? await prisma.orderRefund.findFirst({
      where: { id: stagedRefund, returnRequestId: { not: null }, status: "APPROVED", stripeRefundId: null, executionApproved: true },
      select: { id: true, merchandiseCents: true, shippingCents: true, taxCents: true, currency: true },
    }) : null;
  const now = new Date();
  const [rows, shipments, recovery, ledger, notes] = await Promise.all([
    prisma.returnRequest.findMany({ orderBy: { requestedAt: "desc" }, take: 100, select: {
      id: true, requestedAt: true, order: { select: { orderNumber: true } }, orderId: true, status: true, reason: true, shipBy: true, evidenceType: true, inspection: true,
      instructions: true, decisionReason: true, returnTracking: true,
      lines: { select: { orderItemId: true, quantity: true, shipmentLine: { select: { orderItem: { select: { title: true } } } } } },
      refunds: { select: { status: true, failureCode: true } },
    } }),
    prisma.shipment.findMany({ where: { status: "SHIPPED", carrierVerifiedAt: null }, take: 30,
      select: { id: true, carrier: true, trackingNumber: true, orderId: true } }),
    prisma.vendorRecovery.groupBy({ by: ["currency"], where: { status: "OUTSTANDING" }, _sum: { amountCents: true } }),
    prisma.returnLedgerEntry.groupBy({ by: ["kind", "currency"], _sum: { amountCents: true } }),
    prisma.fulfillmentNotice.count({ where: { needsReview: true } }),
  ]);
  const audits = await prisma.financialAudit.findMany({
    where: { subjectId: { in: rows.map(({ id }) => id) } }, orderBy: { createdAt: "asc" },
  });
  return <main className="mx-auto max-w-5xl space-y-7 px-4 py-10">
    <Link href="/admin/orders" className="underline">Admin orders</Link>
    <h1 className="text-3xl font-semibold">Returns administration</h1>
    {receipt && <p role="status" className="rounded-xl bg-emerald-50 p-4">
      Sandbox refund staged: {receipt.id} · {new Intl.NumberFormat("en-US", {
        style: "currency", currency: receipt.currency.toUpperCase(),
      }).format((receipt.merchandiseCents + receipt.shippingCents + receipt.taxCents) / 100)}. Stripe refund has not been issued.
    </p>}
    <section className="space-y-2 rounded-xl border p-4">
      <h2 className="text-xl font-semibold">Refund and recovery records</h2>
      {ledger.map((total) => <p key={`${total.kind}-${total.currency}`}>{total.kind} · {total._sum.amountCents} {total.currency} cents</p>)}
      {[...new Set(ledger.map(({ currency }) => currency))].map((currency) => {
        const amounts = new Map(ledger.filter((row) => row.currency === currency).map((row) => [row.kind, row._sum.amountCents ?? 0]));
        return <p key={currency}>Net refund cash outflow after recorded reversals ·
          {" "}{(amounts.get("CUSTOMER_REFUND") ?? 0) - (amounts.get("VENDOR_RECOVERED") ?? 0)} {currency} cents</p>;
      })}
      {recovery.map((total) => <p key={total.currency}>Outstanding vendor recovery · {total._sum.amountCents} {total.currency} cents</p>)}
      <p>Notifications needing review: {notes}</p>
    </section>
    <form action={releaseHold} className="flex flex-wrap gap-2 rounded-xl border p-4">
      <h2 className="w-full font-semibold">Release a resolved manual hold</h2>
      <label>Order ID <input name="order" required /></label>
      <label>Reason <input name="reason" required /></label>
      <button className="rounded-full border px-3">Release hold</button>
    </form>
    <section className="space-y-3"><h2 className="text-xl font-semibold">Delivery verification exceptions</h2>
      {shipments.map((shipment) => <form key={shipment.id} action={deliveryException} className="grid gap-2 rounded-xl border p-4">
        <p>{shipment.carrier} · {shipment.trackingNumber} · <Link href={`/admin/orders/${shipment.orderId}`} className="underline">Order</Link></p>
        <input type="hidden" name="shipment" value={shipment.id} />
        <label>Verified delivery time with offset <input required name="deliveredAt" placeholder="2026-12-11T18:30:00Z" /></label>
        <label>Carrier evidence and reason <input required name="evidence" /></label>
        <button className="w-fit rounded-full border px-3">Record verified exception</button>
      </form>)}
    </section>
    <section className="space-y-4"><h2 className="text-xl font-semibold">Return cases</h2>
      {rows.map((row) => <article key={row.id} className="space-y-3 rounded-xl border p-4">
        <Link href={`/admin/orders/${row.orderId}`} className="underline">Order #{row.order.orderNumber} details</Link>
        <p className="break-all text-sm">Request <code>{row.id}</code> · <time dateTime={row.requestedAt.toISOString()}>{row.requestedAt.toISOString()}</time></p>
        <p>{row.status} · {row.reason} · {row.lines.map((line) => `${line.quantity} × ${line.shipmentLine.orderItem.title}`).join(", ")}</p>
        {row.shipBy && <p>Ship before {row.shipBy.toISOString()}</p>}
        {row.instructions && <p>Instructions: {row.instructions}</p>}
        {row.returnTracking && <p>Return tracking: {row.returnTracking}</p>}
        {row.decisionReason && <p>Decision: {row.decisionReason}</p>}
        {row.evidenceType && <a href={`/api/returns/evidence/${row.id}`} className="underline">Download supporting photo</a>}
        {row.inspection && <p>Inspection: {row.inspection}</p>}
        {row.refunds.map((refund, i) => <p key={i}>Refund: {refund.status} {refund.failureCode}</p>)}
        {(["REQUESTED", "ESCALATED", "INSPECTED"].includes(row.status) ||
          (row.status === "APPROVED" && row.shipBy && row.shipBy <= now)) && <form action={manageReturn} className="grid gap-2">
          <input type="hidden" name="id" value={row.id} />
          <label>Decision <select name="operation" required defaultValue=""><option value="" disabled>Choose a decision</option>{row.status === "REQUESTED" ? <>
            <option value="APPROVE">Approve with return instructions</option><option value="DENY">Deny with reason</option>
          </> : <>
            {row.status === "ESCALATED" && <option value="RESOLVE">Resolve escalation</option>}
            <option value="CLOSE">Close with documented decision</option>
          </>}</select></label>
          <textarea name="detail" required aria-label="Decision or instructions" className="rounded border p-2" />
          <button className="w-fit rounded-full border px-3">Save decision</button>
        </form>}
        {row.status === "INSPECTED" && row.lines.length === 1 && (
          <RefundStagingForm returnId={row.id} itemId={row.lines[0].orderItemId} quantity={row.lines[0].quantity}
            allowShipping={process.env.MARKETPLACE_REFUND_SHIPPING === "admin"}
            allowTax={process.env.MARKETPLACE_REFUND_TAX === "admin"} />
        )}
        <details><summary>Audit history</summary>
          {audits.filter((entry) => entry.subjectId === row.id).map((entry) => <p key={entry.id}>{entry.createdAt.toISOString()} · {entry.kind} · {entry.actorId} · {JSON.stringify(entry.detail)}</p>)}
        </details>
      </article>)}
    </section>
  </main>;
}
