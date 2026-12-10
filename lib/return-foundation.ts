import { prisma } from "@/lib/prisma";
import { addCalendarDays, canRequestReturn, recordedPolicy } from "@/lib/financial-policy";

export async function requestShipmentReturn(input: {
  userId: string; shipmentId: string; orderItemId: string; quantity: number; reason: string;
  now?: Date;
}) {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) throw new Error("Invalid quantity.");
  if (!["PREFERENCE", "SIZING", "DAMAGED", "DEFECTIVE", "INCORRECT"].includes(input.reason)) {
    throw new Error("Invalid return reason.");
  }
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const line = await tx.shipmentLine.findFirst({
      where: { shipmentId: input.shipmentId, orderItemId: input.orderItemId, shipment: { order: { clerkUserId: input.userId } } },
      include: { shipment: { include: { order: true } } },
    });
    if (!line) throw new Error("Shipment item not found.");
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${line.shipment.orderId} FOR UPDATE`;
    const terms = recordedPolicy(line.shipment.order.riskPolicy);
    if (!terms || !line.shipment.deliveredAt || !line.shipment.carrierVerifiedAt ||
        !canRequestReturn(line.shipment.deliveredAt, now, terms.returnDays)) {
      throw new Error("Return requires manual policy or eligibility review.");
    }
    const prior = await tx.returnLine.aggregate({
      where: { shipmentId: input.shipmentId, orderItemId: input.orderItemId,
        request: { status: { notIn: ["CANCELLED", "REJECTED"] } } },
      _sum: { quantity: true },
    });
    if ((prior._sum.quantity ?? 0) + input.quantity > line.quantity) throw new Error("Quantity already requested.");
    const request = await tx.returnRequest.create({
      data: { orderId: line.shipment.orderId, requestedAt: now, reason: input.reason,
        lines: { create: { orderItemId: input.orderItemId, shipmentId: input.shipmentId, quantity: input.quantity } } },
    });
    await tx.financialAudit.create({ data: {
      actorId: input.userId, kind: "RETURN_REQUESTED", subjectId: request.id,
      detail: { shipmentId: input.shipmentId, quantity: input.quantity, reason: input.reason },
    } });
    return request;
  });
}

export async function approveShipmentReturn(id: string, actorId: string, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const request = await tx.returnRequest.findUniqueOrThrow({ where: { id }, include: { order: true } });
    const terms = recordedPolicy(request.order.riskPolicy);
    if (!terms) throw new Error("Historical terms require review.");
    const shipBy = addCalendarDays(now, terms.returnShipDays + 1);
    shipBy.setUTCHours(0, 0, 0, 0);
    const changed = await tx.returnRequest.updateMany({
      where: { id, status: "REQUESTED" },
      data: { status: "APPROVED", approvedAt: now, shipBy },
    });
    if (!changed.count) return;
    await tx.financialAudit.create({ data: {
      actorId, kind: "RETURN_APPROVED", subjectId: id, detail: { shipByExclusive: shipBy.toISOString() },
    } });
  });
}
