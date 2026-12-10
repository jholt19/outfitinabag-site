import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const approvedPolicy = {
  returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90,
};

export type PurchaseRiskPolicy = typeof approvedPolicy & { version: 1; reserveEnabled: false };

export async function purchasePolicy(): Promise<PurchaseRiskPolicy> {
  const row = await prisma.financialControl.findUnique({ where: { id: "marketplace" } });
  return row
    ? { returnDays: row.returnDays, returnShipDays: row.returnShipDays, settlementDays: row.settlementDays,
        reserveBps: row.reserveBps, reserveDays: row.reserveDays, version: 1, reserveEnabled: false }
    : { ...approvedPolicy, version: 1, reserveEnabled: false };
}

export function recordedPolicy(value: Prisma.JsonValue | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1 ||
      value.reserveEnabled !== false) return null;
  const { returnDays, returnShipDays, settlementDays, reserveBps, reserveDays } = value;
  if (typeof returnDays !== "number" || typeof returnShipDays !== "number" ||
      typeof settlementDays !== "number" || typeof reserveBps !== "number" || typeof reserveDays !== "number" ||
      ![returnDays, returnShipDays, settlementDays, reserveBps, reserveDays].every(Number.isSafeInteger) ||
      returnDays < 1 || returnShipDays < 1 || settlementDays <= returnDays ||
      reserveBps < 0 || reserveBps > 10_000 || reserveDays < 1) return null;
  return value as unknown as PurchaseRiskPolicy;
}

// Until the owner approves a market time zone, calendar-day offsets use UTC.
export function addCalendarDays(date: Date, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function canRequestReturn(deliveredAt: Date, requestedAt: Date, days: number) {
  return requestedAt >= deliveredAt && requestedAt < addCalendarDays(deliveredAt, days + 1)
    && (requestedAt.toISOString().slice(0, 10) <= addCalendarDays(deliveredAt, days).toISOString().slice(0, 10));
}

export function reserveLiability(cents: number, basisPoints: number, days: number, earnedAt: Date) {
  return {
    amountCents: Math.floor(cents * basisPoints / 10_000),
    releaseAt: addCalendarDays(earnedAt, days),
  };
}

export async function transfersSuspended(vendorId: string) {
  const [control, vendor] = await Promise.all([
    prisma.financialControl.findUnique({ where: { id: "marketplace" }, select: { transfersSuspended: true } }),
    prisma.vendor.findUnique({ where: { id: vendorId }, select: { settlementSuspended: true } }),
  ]);
  return Boolean(control?.transfersSuspended || !vendor || vendor.settlementSuspended);
}

export async function hasOpenReturn(orderId: string, vendorId: string) {
  return Boolean(await prisma.returnRequest.findFirst({
    where: {
      orderId, status: { notIn: ["REJECTED", "CANCELLED", "CLOSED", "REFUNDED"] },
      OR: [
        { lines: { none: {} } },
        { lines: { some: { shipmentLine: { orderItem: { vendorId } } } } },
      ],
    },
    select: { id: true },
  }));
}
