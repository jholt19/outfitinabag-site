import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkShippoDeliveredFixture, shippoDeliveredFixture } from "@/lib/shippo-sandbox";
import { verifyDelivery } from "@/lib/shipment-workflow";

export function shippoPreviewEnabled(env = process.env) {
  return env.VERCEL_ENV === "preview" && env.MARKETPLACE_CHECKOUT_SANDBOX === "enabled";
}

export function shippoRehearsalEnabled(env = process.env) {
  return shippoPreviewEnabled(env) &&
    env.VERCEL_GIT_COMMIT_REF === "codex/marketplace-launch-reconciliation";
}

export const shippoRehearsal = {
  orderNumber: 1001,
  shipments: {
    cmy0bjrhj0002e2508befe8ie: "acct_1Un0A0D7dkWOv5rY",
    cmy0bdyth0002jtyni99odoqh: "acct_1UpfFeD4pKUBxMnK",
  },
} as const;

export function shippoRehearsalShipment(orderId: string, shipmentId: string): Prisma.ShipmentWhereInput | null {
  if (!Object.hasOwn(shippoRehearsal.shipments, shipmentId)) return null;
  const account = shippoRehearsal.shipments[shipmentId as keyof typeof shippoRehearsal.shipments];
  return {
    id: shipmentId,
    order: { id: orderId, orderNumber: shippoRehearsal.orderNumber, status: "paid" },
    vendor: { stripeAccountId: account },
  };
}

export async function applyShippoSandboxDelivery(scope: Prisma.ShipmentWhereInput, actorId: string) {
  if (!shippoPreviewEnabled()) return "not-found";
  const shipment = await prisma.shipment.findFirst({
    where: {
      AND: [scope, { carrier: "shippo", trackingNumber: shippoDeliveredFixture, shippedAt: { not: null } }],
    },
    select: { id: true, carrierVerifiedAt: true },
  });
  if (!shipment) return "not-found";
  if (shipment.carrierVerifiedAt) return "already-verified";

  try {
    await checkShippoDeliveredFixture(process.env.SHIPPO_API_KEY);
  } catch {
    return "provider-unavailable";
  }

  const applied = await verifyDelivery({
    eventId: `shippo-sandbox:${shipment.id}:delivered`,
    shipmentId: shipment.id,
    carrier: "shippo",
    trackingNumber: shippoDeliveredFixture,
    // The sandbox fixture timestamp is historical. The rehearsal simulates delivery now.
    deliveredAt: new Date(),
    actorId,
    evidence: "Simulated delivery confirmed by Shippo test tracking.",
  });
  return applied ? "verified" : "already-verified";
}
