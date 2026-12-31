export const buyerRefunds = {
  where: { status: "SUCCEEDED" },
  select: { status: true, merchandiseCents: true, shippingCents: true, taxCents: true, currency: true },
} as const;

export type BuyerOrder = {
  status: string | null;
  amountTotal: number | null;
  stripeRefundedCents: number;
  currency: string | null;
  refunds: {
    status: string;
    merchandiseCents: number;
    shippingCents: number;
    taxCents: number;
    currency: string;
  }[];
};

export function buyerPayment(order: BuyerOrder) {
  const original = order.amountTotal;
  const currency = (order.currency || "USD").toUpperCase();
  const succeeded = order.refunds.filter(row => row.status === "SUCCEEDED");
  const refunded = succeeded.reduce((sum, row) =>
    sum + row.merchandiseCents + row.shippingCents + row.taxCents, 0);
  // Charge and refund webhooks can arrive separately. Never add their totals together.
  if (refunded !== order.stripeRefundedCents || refunded < 0 ||
      refunded > (original ?? 0) || succeeded.some(row => row.currency.toUpperCase() !== currency)) {
    return { status: "Refund under review", original, currency, refunded: null, net: null };
  }
  const status = refunded === 0 ? order.status || "Processing"
    : refunded === original ? "Fully refunded" : "Partially refunded";
  return { status, original, currency, refunded, net: original === null ? null : original - refunded };
}

export function recentSpend(orders: BuyerOrder[]) {
  let cents = 0;
  for (const order of orders) {
    if (order.status?.toLowerCase() !== "paid") continue;
    const { net, currency } = buyerPayment(order);
    if (net === null || currency !== "USD") return null;
    cents += net;
  }
  return cents;
}

export function showReturnInstructions(row: { status: string; refunds: { status: string }[] }) {
  return row.status === "APPROVED" && !row.refunds.some(refund => refund.status === "SUCCEEDED");
}
