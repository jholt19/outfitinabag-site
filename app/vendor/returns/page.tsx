import SubmitButton from "@/app/components/SubmitButton";
import { ownedVendor } from "@/lib/authorization";
import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { shipItem } from "@/lib/shipment-workflow";
import { updateReturn } from "@/lib/return-management";

async function vendorUser() {
  const { userId } = await auth();
  if (!userId || !await prisma.vendor.findUnique({ where: ownedVendor(userId), select: { id: true } })) redirect("/account");
  return userId;
}

async function addShipment(form: FormData) {
  "use server";
  const user = await vendorUser();
  await shipItem(user, String(form.get("item")), Number(form.get("quantity")), String(form.get("carrier")).trim(), String(form.get("tracking")).trim());
  revalidatePath("/vendor/returns");
}

async function recordReturn(form: FormData) {
  "use server";
  const actorId = await vendorUser();
  const event = form.get("event");
  if (event !== "RECEIVE" && event !== "INSPECT" && event !== "ESCALATE") return;
  await updateReturn({ id: String(form.get("id")), actorId, role: "vendor", event, detail: String(form.get("detail")) });
  revalidatePath("/vendor/returns");
}

export default async function VendorReturns() {
  const userId = await vendorUser();
  const [items, returns] = await Promise.all([
    prisma.orderItem.findMany({ where: { vendor: ownedVendor(userId), order: { status: "paid" } },
      select: { id: true, title: true, quantity: true, order: { select: { orderNumber: true } },
        shipmentLines: { select: { quantity: true, shipment: { select: { id: true, status: true, trackingNumber: true } } } } },
      orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.returnRequest.findMany({ where: { lines: { some: {}, every: { shipmentLine: { shipment: { vendor: ownedVendor(userId) } } } } },
      select: { id: true, status: true, reason: true, returnTracking: true, shipBy: true, inspection: true, evidenceType: true,
        lines: { select: { quantity: true, shipmentLine: { select: { orderItem: { select: { title: true } } } } } } },
      orderBy: { requestedAt: "desc" }, take: 100 }),
  ]);
  return <main className="mx-auto max-w-5xl space-y-8 px-4 py-10">
    <Link href="/vendor/dashboard" className="underline">Vendor dashboard</Link>
    <h1 className="text-3xl font-semibold">Shipments and returns</h1>
    <section className="space-y-3"><h2 className="text-xl font-semibold">Outgoing shipments</h2>
      {items.map((item) => {
        const available = item.quantity - item.shipmentLines.reduce((sum, line) => sum + line.quantity, 0);
        return <article key={item.id} className="space-y-2 rounded-xl border p-4">
          <strong>{item.title} · Order {item.order.orderNumber}</strong>
          {item.shipmentLines.map(({ shipment }) => <p key={shipment.id}>{shipment.status} · {shipment.trackingNumber} · {shipment.id}</p>)}
          {available > 0 && <form action={addShipment} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="item" value={item.id} />
            <label>Quantity <input name="quantity" type="number" min="1" max={available} defaultValue={available} required /></label>
            <label>Carrier <input name="carrier" className="rounded border px-2" required /></label>
            <label>Tracking <input name="tracking" className="rounded border px-2" required /></label>
            <SubmitButton>Record shipment</SubmitButton>
          </form>}
        </article>;
      })}
    </section>
    <section className="space-y-3"><h2 className="text-xl font-semibold">Incoming returns</h2>
      {returns.map((row) => <article key={row.id} className="space-y-2 rounded-xl border p-4">
        <strong>{row.lines.map((line) => `${line.quantity} × ${line.shipmentLine.orderItem.title}`).join(", ")}</strong>
        <p>{row.status} · {row.reason} {row.returnTracking && `· ${row.returnTracking}`}</p>
        {row.evidenceType && <a href={`/api/returns/evidence/${row.id}`} className="underline">Download supporting photo</a>}
        {row.shipBy && <p>Return ship-by deadline: {row.shipBy.toISOString()}</p>}
        {row.inspection && <p>{row.inspection}</p>}
        {["APPROVED", "IN_TRANSIT", "RECEIVED", "INSPECTED"].includes(row.status) && <form action={recordReturn} className="grid max-w-lg gap-2">
          <input type="hidden" name="id" value={row.id} />
          <select name="event" aria-label="Return update">
            {["APPROVED", "IN_TRANSIT"].includes(row.status) && <option value="RECEIVE">Confirm receipt</option>}
            {row.status === "RECEIVED" && <option value="INSPECT">Record inspection</option>}
            {["RECEIVED", "INSPECTED"].includes(row.status) && <option value="ESCALATE">Escalate to support</option>}
          </select>
          <textarea name="detail" aria-label="Update notes" required className="rounded border p-2" />
          <SubmitButton>Save update</SubmitButton>
        </form>}
      </article>)}
    </section>
  </main>;
}
