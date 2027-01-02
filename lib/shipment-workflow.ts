import { noticeCopy } from "@/lib/notice-content";
import { ownedVendor } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { queueNotice } from "@/lib/fulfillment-notices";
import { isShippoSandboxTracking } from "@/lib/shippo-sandbox";

export async function shipItem(vendorUserId: string, itemId: string, quantity: number, carrier: string, trackingNumber: string) {
  const validTracking = /^[A-Z0-9-]{4,80}$/i.test(trackingNumber) ||
    isShippoSandboxTracking(carrier, trackingNumber);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || !/^[A-Z0-9 -]{2,35}$/i.test(carrier) ||
      !validTracking) throw new Error("Enter valid shipment details.");
  return prisma.$transaction(async (tx) => {
    const item = await tx.orderItem.findFirst({
      where: { id: itemId, vendor: ownedVendor(vendorUserId), order: { status: "paid" } },
      include: { order: true },
    });
    if (!item) throw new Error("Item not found.");
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${item.orderId} FOR UPDATE`;
    const existing = await tx.shipment.findFirst({
      where: { orderId: item.orderId, vendorId: item.vendorId, carrier, trackingNumber,
        lines: { some: { orderItemId: item.id, quantity } } },
    });
    if (existing) return existing;
    const used = await tx.shipmentLine.aggregate({ where: { orderItemId: item.id }, _sum: { quantity: true } });
    if ((used._sum.quantity ?? 0) + quantity > item.quantity) throw new Error("Quantity already shipped.");
    const shipment = await tx.shipment.create({ data: {
      orderId: item.orderId, vendorId: item.vendorId, carrier, trackingNumber,
      status: "SHIPPED", shippedAt: new Date(), lines: { create: { orderItemId: item.id, quantity } },
    } });
    await queueNotice(tx, `shipment-${shipment.id}-shipped`, item.order.email, noticeCopy.shipping);
    await tx.financialAudit.create({ data: {
      actorId: vendorUserId, kind: "SHIPMENT_CREATED", subjectId: shipment.id, detail: { quantity, itemId },
    } });
    return shipment;
  });
}

export async function verifyDelivery(input: {
  eventId: string; shipmentId: string; deliveredAt: Date;
  actorId: string; evidence: string; carrier?: string; trackingNumber?: string;
}) {
  if (!Number.isFinite(input.deliveredAt.getTime()) || input.deliveredAt > new Date() ||
      !input.evidence.trim() || input.evidence.length > 500) throw new Error("Invalid delivery evidence.");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Shipment" WHERE id = ${input.shipmentId} FOR UPDATE`;
    const shipment = await tx.shipment.findUniqueOrThrow({ where: { id: input.shipmentId }, include: { order: true } });
    if (!shipment.shippedAt || input.deliveredAt < shipment.shippedAt ||
        (input.carrier !== undefined && (shipment.carrier !== input.carrier || shipment.trackingNumber !== input.trackingNumber))) {
      throw new Error("Delivery does not match the shipment.");
    }
    const claimed = await tx.carrierDeliveryEvent.createMany({
      data: { id: input.eventId, shipmentId: shipment.id, deliveredAt: input.deliveredAt }, skipDuplicates: true,
    });
    if (!claimed.count || shipment.carrierVerifiedAt) return false;
    await tx.shipment.update({ where: { id: shipment.id }, data: {
      deliveredAt: input.deliveredAt, carrierVerifiedAt: new Date(), carrierEvidence: input.evidence, status: "DELIVERED",
    } });
    await tx.financialAudit.create({ data: {
      actorId: input.actorId, kind: "DELIVERY_VERIFIED", subjectId: shipment.id,
      detail: { evidence: input.evidence, deliveredAt: input.deliveredAt.toISOString(), eventId: input.eventId },
    } });
    await queueNotice(tx, `shipment-${shipment.id}-delivered`, shipment.order.email, noticeCopy.delivery);
    return true;
  });
}
