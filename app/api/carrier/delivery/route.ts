import { createHmac, timingSafeEqual } from "node:crypto";
import { verifyDelivery } from "@/lib/shipment-workflow";

export async function POST(req: Request) {
  if (process.env.VERCEL_ENV === "production") return new Response(null, { status: 404 });
  const secret = process.env.MARKETPLACE_CARRIER_WEBHOOK_SECRET;
  const signature = req.headers.get("x-carrier-signature") ?? "";
  if (process.env.MARKETPLACE_CHECKOUT_SANDBOX !== "enabled" || !secret || !/^[a-f0-9]{64}$/i.test(signature)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const raw = await req.text();
  if (raw.length > 16_384) return Response.json({ error: "Invalid event" }, { status: 400 });
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  let event;
  try {
    event = JSON.parse(raw);
    for (const field of ["id", "shipmentId", "carrier", "trackingNumber", "deliveredAt"]) {
      if (typeof event?.[field] !== "string" || !event[field] || event[field].length > 160) {
        return Response.json({ error: "Invalid event" }, { status: 400 });
      }
    }
  } catch {
    return Response.json({ error: "Invalid event" }, { status: 400 });
  }
  try {
    await verifyDelivery({ eventId: `carrier:${event.id}`, shipmentId: event.shipmentId,
      carrier: event.carrier, trackingNumber: event.trackingNumber, deliveredAt: new Date(event.deliveredAt),
      actorId: "carrier-adapter", evidence: `Carrier event ${event.id}` });
    return Response.json({ received: true });
  } catch {
    return Response.json({ error: "Delivery could not be applied" }, { status: 409 });
  }
}
