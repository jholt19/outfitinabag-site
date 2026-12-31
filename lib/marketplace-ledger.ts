import { prisma } from "@/lib/prisma";

type Total = { kind: string; currency: string; cents: bigint };

export async function marketplaceTotals() {
  const rows = await prisma.$queryRaw<Total[]>`
    SELECT kind, currency, SUM("amountCents")::bigint AS cents
    FROM "MarketplaceJournal" GROUP BY kind, currency ORDER BY currency, kind
  `;
  return [...new Set(rows.map(({ currency }) => currency))].map((currency) => {
    const totals = new Map(rows.filter((row) => row.currency === currency).map((row) => [row.kind, row.cents]));
    const cents = (kind: string) => totals.get(kind) ?? BigInt(0);
    return {
      currency, totals,
      netTransferred: cents("TRANSFER_COMPLETED") - cents("TRANSFER_REVERSED"),
      netRecordedRevenue: cents("PLATFORM_COMMISSION") - cents("COMMISSION_REFUNDED") - cents("PROCESSING_FEE"),
    };
  });
}

export function centsLabel(amount: bigint, currency: string) {
  const magnitude = amount < 0 ? -amount : amount;
  return `${amount < 0 ? "-" : ""}${magnitude / BigInt(100)}.${String(magnitude % BigInt(100)).padStart(2, "0")} ${currency.toUpperCase()}`;
}

export async function reconciliationExceptions() {
  return prisma.$queryRaw<{ orderId: string; orderNumber: number | null; code: string }[]>`
    SELECT DISTINCT "orderId", "orderNumber", code FROM "MarketplaceReconciliationException"
    ORDER BY "orderNumber" DESC NULLS LAST, code LIMIT 250
  `;
}
