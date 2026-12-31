import SubmitButton from "@/app/components/SubmitButton";
import { showReturnInstructions } from "@/lib/buyer-payments";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { recordedPolicy, canRequestReturn, marketDate, marketDayStart } from "@/lib/financial-policy";
import { requestShipmentReturn } from "@/lib/return-foundation";
import { updateReturn } from "@/lib/return-management";

async function customer() {
  const { userId } = await auth();
  if (!userId) redirect("/account");
  return userId;
}

async function requestReturn(form: FormData) {
  "use server";
  const userId = await customer();
  let saved;
  try {
    const file = form.get("evidence");
    let evidence;
    if (file instanceof File && file.size) {
      if (file.size > 512 * 1024) throw new Error("Photo too large.");
      const bytes = Buffer.from(await file.arrayBuffer());
      const jpeg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
      const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      if (!jpeg && !png) throw new Error("Use a JPEG or PNG photo.");
      evidence = { bytes, type: jpeg ? "image/jpeg" : "image/png" };
    }
    saved = await requestShipmentReturn({
      userId, shipmentId: String(form.get("shipmentId")), orderItemId: String(form.get("orderItemId")),
      priorCount: Number(form.get("priorCount") ?? -1), confirmAdditional: form.get("additional") === "yes",
      quantity: Number(form.get("quantity")), reason: String(form.get("reason")), evidence,
    });
  } catch {
    redirect("/account/returns?error=request");
  }
  revalidatePath("/account/returns");
  redirect(`/account/returns?submitted=${encodeURIComponent(saved.id)}#return-confirmation`);
}

async function saveTracking(form: FormData) {
  "use server";
  const actorId = await customer();
  try {
    await updateReturn({ id: String(form.get("id")), actorId, role: "customer", event: "TRACK", detail: String(form.get("tracking")) });
  } catch {
    redirect("/account/returns?error=tracking");
  }
  revalidatePath("/account/returns");
}

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ error?: string; submitted?: string }> }) {
  const userId = await customer();
  const { error, submitted } = await searchParams;
  const [shipments, requests] = await Promise.all([
    prisma.shipment.findMany({ where: { order: { clerkUserId: userId, status: "paid" } },
      include: { order: true, lines: { include: { orderItem: true, returnLines: { include: { request: true } } } } },
      orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.returnRequest.findMany({ where: { order: { clerkUserId: userId } },
      select: { id: true, order: { select: { orderNumber: true } }, reason: true, status: true, shipBy: true, instructions: true, returnTracking: true, decisionReason: true,
        lines: { select: { quantity: true, shipmentLine: { select: { orderItem: { select: { title: true } } } } } },
        refunds: { select: { status: true, merchandiseCents: true, shippingCents: true, taxCents: true, currency: true } } },
      orderBy: { requestedAt: "desc" }, take: 100 }),
  ]);
  const receipt = requests.find(row => row.id === submitted);
  const now = new Date();
  return <main className="mx-auto max-w-5xl space-y-8 px-4 py-10">
    <Link href="/account" className="underline">My account</Link>
    <h1 className="text-3xl font-semibold">Shipments and returns</h1>
    {receipt && <div id="return-confirmation" role="status" className="scroll-mt-24 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-950">
      <strong>Return request received for order #{receipt.order.orderNumber}</strong>
      {receipt.lines.map(line => <p key={line.shipmentLine.orderItem.title}>{line.quantity} × {line.shipmentLine.orderItem.title}</p>)}
      <a href="#requests" className="underline">View return requests</a>
    </div>}
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4">We couldn’t save your update. Check your return requests below before trying again. Contact support if you need help.</p>}
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">Your shipments</h2>
      {!shipments.length && <p>There are no tracked shipments yet.</p>}
      {shipments.map((shipment) => {
        const terms = recordedPolicy(shipment.order.riskPolicy);
        const delivered = shipment.carrierVerifiedAt && shipment.deliveredAt;
        const eligible = delivered && terms && canRequestReturn(delivered, now, terms.returnDays, terms.marketTimeZone);
        return <article key={shipment.id} className="space-y-3 rounded-2xl border p-5">
          <h3 className="font-semibold">Order {shipment.order.orderNumber}</h3>
          <p>{shipment.status} · {shipment.carrier} {shipment.trackingNumber}</p>
          {delivered && terms && <p>Standard return deadline: {marketDate(marketDayStart(delivered, terms.returnDays, terms.marketTimeZone), terms.marketTimeZone)} ({terms.marketTimeZone ?? "UTC"}, end of day)</p>}
          {!terms && <p>Contact support to confirm the return terms for this order.</p>}
          {shipment.lines.map((line) => {
            const remaining = line.quantity - line.returnLines.filter(({ request }) => !["REJECTED", "CANCELLED"].includes(request.status))
              .reduce((sum, entry) => sum + entry.quantity, 0);
            return <div key={line.orderItemId} className="space-y-2 border-t pt-3">
              <strong>{line.orderItem.title}</strong>
              {line.returnLines.filter(({ request }) => request.status === "REQUESTED").map(({ request, quantity }) =>
                <p key={request.id} className="font-medium text-emerald-800">Return requested for {quantity} of {line.quantity} · Awaiting review</p>)}
              {eligible && remaining > 0 && <form action={requestReturn} className="grid max-w-lg gap-3">
                <input type="hidden" name="priorCount" value={line.returnLines.length} />
                {remaining < line.quantity && <label>
                  <input type="checkbox" name="additional" value="yes" required /> I want to return additional units of this item.
                </label>}
                <input type="hidden" name="shipmentId" value={shipment.id} /><input type="hidden" name="orderItemId" value={line.orderItemId} />
                <label>Quantity <input type="number" name="quantity" min="1" max={remaining} defaultValue={1} required /></label>
                <label>Reason <select name="reason" required defaultValue="">
                  <option value="" disabled>Choose a reason</option>
                  <option value="PREFERENCE">Changed my mind</option><option value="SIZING">Sizing</option>
                  <option value="DAMAGED">Damaged</option><option value="DEFECTIVE">Defective</option><option value="INCORRECT">Incorrect item</option>
                </select></label>
                <label>Supporting photo (optional, JPEG or PNG, up to 512 KB) <input name="evidence" type="file" accept="image/jpeg,image/png" /></label>
                <SubmitButton className="bg-black px-4 py-2 text-white" pendingLabel="Submitting…">Request return</SubmitButton>
              </form>}
            </div>;
          })}
        </article>;
      })}
    </section>
    <section className="space-y-4">
      <h2 id="requests" className="scroll-mt-24 text-xl font-semibold">Your return requests</h2>
      {!requests.length && <p>You haven’t requested a return.</p>}
      {requests.map((row) => <article className="space-y-2 rounded-2xl border p-5" key={row.id}>
        <h3 className="font-semibold">Order #{row.order.orderNumber} · {row.lines.map((line) => `${line.quantity} × ${line.shipmentLine.orderItem.title}`).join(", ")}</h3>
        <p>{row.status.replaceAll("_", " ").toLowerCase()} · {row.reason?.toLowerCase()}</p>
        {showReturnInstructions(row) && row.instructions && <p className="whitespace-pre-wrap">{row.instructions}</p>}
        {row.decisionReason && <p>{row.decisionReason}</p>}
        {showReturnInstructions(row) && row.shipBy && <p>Ship before {row.shipBy.toISOString()} (UTC)</p>}
        {row.returnTracking && <p>Return tracking: {row.returnTracking}</p>}
        {row.refunds.map((refund, i) => <p key={i}>Refund: {refund.status.toLowerCase()} · {new Intl.NumberFormat("en-US", { style: "currency", currency: refund.currency.toUpperCase() }).format((refund.merchandiseCents + refund.shippingCents + refund.taxCents) / 100)}</p>)}
        {showReturnInstructions(row) && row.shipBy && row.shipBy > now && <form action={saveTracking} className="flex flex-wrap gap-2">
          <input type="hidden" name="id" value={row.id} />
          <label>Return tracking <input className="rounded border px-2" name="tracking" required /></label>
          <SubmitButton>Save tracking</SubmitButton>
        </form>}
      </article>)}
    </section>
  </main>;
}
