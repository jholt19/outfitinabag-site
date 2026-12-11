import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const approvedPolicy = {
  returnDays: 14, returnShipDays: 7, settlementDays: 15, reserveBps: 1000, reserveDays: 90,
};

export type MarketTimeZone = "UTC" | "America/Chicago";
export type PurchaseRiskPolicy = typeof approvedPolicy & { version: 1; reserveEnabled: false; marketTimeZone?: MarketTimeZone };

export async function purchasePolicy(): Promise<PurchaseRiskPolicy> {
  const row = await prisma.financialControl.findUnique({ where: { id: "marketplace" } });
  const marketTimeZone = process.env.MARKETPLACE_MARKET_TIME_ZONE === "America/Chicago" ? "America/Chicago" : "UTC";
  return row
    ? { returnDays: row.returnDays, returnShipDays: row.returnShipDays, settlementDays: row.settlementDays,
        reserveBps: row.reserveBps, reserveDays: row.reserveDays, version: 1, reserveEnabled: false, marketTimeZone }
    : { ...approvedPolicy, version: 1, reserveEnabled: false, marketTimeZone };
}

export function recordedPolicy(value: Prisma.JsonValue | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1 ||
      value.reserveEnabled !== false ||
      (value.marketTimeZone !== undefined && value.marketTimeZone !== "UTC" && value.marketTimeZone !== "America/Chicago")) return null;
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

export function marketDate(date: Date, zone: MarketTimeZone = "UTC") {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return `${read("year")}-${read("month")}-${read("day")}`;
}

export function marketDayStart(date: Date, offset: number, zone: MarketTimeZone = "UTC") {
  const target = addCalendarDays(new Date(`${marketDate(date, zone)}T00:00:00Z`), offset);
  if (zone === "UTC") return target;
  // For Chicago a local midnight falls between 05:00 and 06:00 UTC, including DST transitions.
  const key = target.toISOString().slice(0, 10);
  const afterFive = new Date(target.getTime() + 5 * 60 * 60_000);
  return marketDate(afterFive, zone) === key ? afterFive : new Date(target.getTime() + 6 * 60 * 60_000);
}

export function canRequestReturn(deliveredAt: Date, requestedAt: Date, days: number, zone?: MarketTimeZone) {
  return requestedAt >= deliveredAt && requestedAt < marketDayStart(deliveredAt, days + 1, zone);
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
