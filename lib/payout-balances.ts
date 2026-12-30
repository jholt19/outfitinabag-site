import { prisma } from "@/lib/prisma";

// Manual settlement is limited to unversioned paid orders without a Stripe settlement path.
export const legacyOrder = {
  status: "paid", financialVersion: null, settlementType: null, transfers: { none: {} },
  OR: [{ currency: null }, { currency: "usd" }],
};

export function emptyBalance() {
  return { pending: 0, paid: 0, legacyPending: 0, legacyPaid: 0, count: 0, review: 0 };
}

type Balance = ReturnType<typeof emptyBalance>;
type Entry = Balance & { vendorId: string; orderId: string; createdAt: Date };

export function summarize(rows: Balance[]) {
  const result = emptyBalance();
  for (const row of rows) {
    for (const key of Object.keys(result) as (keyof Balance)[]) result[key] += row[key];
  }
  return result;
}

export function groupBalances(rows: Entry[], key: "vendorId" | "orderId") {
  const result = new Map<string, Balance>();
  for (const row of rows) {
    result.set(row[key], summarize([result.get(row[key]) ?? emptyBalance(), row]));
  }
  return result;
}

export const byVendor = (rows: Entry[]) => groupBalances(rows, "vendorId");

// One Stripe payable per order/vendor, regardless of the number of item lines.
// Pending includes held funds and makes no claim about eligibility or bank payouts.
export async function payoutEntries(scope: { vendorId: string } | { orderId: string } | { all: true }) {
  const filter = "all" in scope ? {} : scope;
  const [legacy, transfers] = await Promise.all([
    prisma.orderItem.findMany({
      where: { ...filter, order: legacyOrder },
      select: { vendorId: true, orderId: true, createdAt: true, vendorPayoutCents: true, payoutStatus: true },
    }),
    prisma.vendorTransfer.findMany({
      where: { ...filter, order: { status: "paid", settlementType: "PLATFORM" } },
      select: { vendorId: true, orderId: true, createdAt: true, currency: true, status: true,
        stripeTransferId: true, amountCents: true, transferAmountCents: true, reversedCents: true },
    }),
  ]);
  const rows: Entry[] = [];
  for (const item of legacy) {
    const { vendorId, orderId, createdAt } = item;
    const row = { ...emptyBalance(), vendorId, orderId, createdAt, count: 1 };
    const cents = item.vendorPayoutCents ?? 0;
    if (item.payoutStatus === "PAID") row.legacyPaid = row.paid = cents;
    else if (item.payoutStatus === "PENDING") row.legacyPending = row.pending = cents;
    else row.review++;
    rows.push(row);
  }
  for (const transfer of transfers) {
    const { vendorId, orderId, createdAt, status, stripeTransferId, reversedCents } = transfer;
    const row = { ...emptyBalance(), vendorId, orderId, createdAt, count: 1 };
    const sent = transfer.transferAmountCents ?? transfer.amountCents;
    const expectedStatus = reversedCents === 0 ? "TRANSFERRED" : reversedCents === sent ? "REVERSED" : "PARTIAL_REVERSAL";
    if (transfer.currency !== "usd" || transfer.amountCents < 0) row.review++;
    else if (stripeTransferId && status === expectedStatus
      && reversedCents >= 0 && reversedCents <= sent) {
      row.paid = sent - reversedCents;
    } else if (!stripeTransferId && !reversedCents && ["PENDING", "RETRY", "BLOCKED"].includes(status)) {
      row.pending = transfer.amountCents;
    } else if (status !== "REFUNDED" || transfer.amountCents || stripeTransferId) row.review++;
    rows.push(row);
  }
  return rows;
}
