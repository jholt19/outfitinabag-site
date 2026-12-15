import { createHash, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { checkShippoDeliveredFixture, shippoDeliveredFixture } from "@/lib/shippo-sandbox";
import { verifyDelivery } from "@/lib/shipment-workflow";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function POST(req: Request) {
  if (process.env.VERCEL_ENV !== "preview" || process.env.MARKETPLACE_CHECKOUT_SANDBOX !== "enabled") {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const shipmentId = new URL(req.url).searchParams.get("shipmentId");
  if (!shipmentId || !/^[a-z0-9_-]{1,80}$/i.test(shipmentId)) {
    return Response.json({ error: "Invalid shipment ID" }, { status: 400 });
  }
  const shipment = await prisma.shipment.findFirst({
    where: { id: shipmentId, carrier: "shippo", trackingNumber: shippoDeliveredFixture, shippedAt: { not: null } },
    select: { id: true, carrierVerifiedAt: true },
  });
  if (!shipment) return Response.json({ error: "Sandbox shipment not found" }, { status: 404 });
  if (shipment.carrierVerifiedAt) return Response.json({ applied: false });

  try {
    await checkShippoDeliveredFixture(process.env.SHIPPO_API_KEY);
  } catch {
    return Response.json({ error: "Shippo sandbox tracking unavailable" }, { status: 502 });
  }

  const applied = await verifyDelivery({
    eventId: `shippo-sandbox:${shipment.id}:delivered`,
    shipmentId: shipment.id,
    carrier: "shippo",
    trackingNumber: shippoDeliveredFixture,
    // Shippo's fixture supplies a historical date. The rehearsal simulates delivery now.
    deliveredAt: new Date(),
    actorId: "shippo-sandbox",
    evidence: "Simulated delivery confirmed by Shippo test tracking.",
  });
  return Response.json({ applied });
}
