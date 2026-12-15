import { ownedVendor } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { queueNotice } from "@/lib/fulfillment-notices";

type ReturnEvent = "TRACK" | "RECEIVE" | "INSPECT" | "ESCALATE" | "DENY" | "RESOLVE" | "CLOSE";

export async function updateReturn(input: {
  id: string; actorId: string; role: "customer" | "vendor" | "admin"; event: ReturnEvent; detail: string;
}) {
  const { event, role } = input;
  const detail = input.detail.trim();
  if (!detail || detail.length > 1200) throw new Error("Enter a brief reason or tracking number.");
  const allowed = { customer: ["TRACK"], vendor: ["RECEIVE", "INSPECT", "ESCALATE"], admin: ["DENY", "RESOLVE", "CLOSE"] };
  if (!allowed[role].includes(event)) throw new Error("Action unavailable.");
  return prisma.$transaction(async (tx) => {
    const row = await tx.returnRequest.findFirst({
      where: { id: input.id,
        ...(role === "customer" ? { order: { clerkUserId: input.actorId } } : {}),
        ...(role === "vendor" ? { lines: { some: {}, every: { shipmentLine: { shipment: { vendor: ownedVendor(input.actorId) } } } } } : {}) },
      include: { order: true },
    });
    if (!row) throw new Error("Return not found.");
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${row.orderId} FOR UPDATE`;
    const transitions = {
      TRACK: { from: ["APPROVED"], data: { status: "IN_TRANSIT", returnTracking: detail }, message: "Your return tracking was recorded." },
      RECEIVE: { from: ["APPROVED", "IN_TRANSIT"], data: { status: "RECEIVED" }, message: "Your return was received." },
      INSPECT: { from: ["RECEIVED", "ESCALATED"], data: { status: "INSPECTED", inspection: detail }, message: "Your return inspection is complete." },
      ESCALATE: { from: ["RECEIVED", "INSPECTED"], data: { status: "ESCALATED", inspection: detail }, message: "Your return needs additional review." },
      DENY: { from: ["REQUESTED"], data: { status: "REJECTED", decisionReason: detail }, message: "Your return request decision is available." },
      CLOSE: { from: ["APPROVED", "INSPECTED", "ESCALATED"], data: { status: "CLOSED", decisionReason: detail }, message: "Your return decision is available." },
      RESOLVE: { from: ["ESCALATED"], data: { status: "INSPECTED", decisionReason: detail }, message: "An administrator reviewed your return." },
    } as const;
    const action = transitions[event];
    if (event === "TRACK" && (!/^[a-z0-9 -]{4,100}$/i.test(detail) || !row.shipBy || row.shipBy <= new Date())) {
      throw new Error("Tracking is invalid or the shipping deadline requires administrator review.");
    }
    if (event === "CLOSE" && row.status === "APPROVED" && (!row.shipBy || row.shipBy > new Date())) throw new Error("Return shipping window remains open.");
    const changed = await tx.returnRequest.updateMany({
      where: { id: row.id, status: { in: [...action.from] } }, data: action.data,
    });
    if (!changed.count) return false;
    await tx.financialAudit.create({ data: {
      actorId: input.actorId, kind: `RETURN_${event}`, subjectId: row.id, detail: { detail },
    } });
    await queueNotice(tx, `return-${row.id}-${event}`, row.order.email, action.message);
    return true;
  });
}
