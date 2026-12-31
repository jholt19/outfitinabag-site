import type Stripe from "stripe";

export type FeeOrder = {
  orderNumber: number | null;
  stripePaymentId: string | null;
  checkoutHoldId: string | null;
  amountTotal: number | null;
  currency: string | null;
  stripeFeeObservedAt: Date | null;
  stripeFeeCents: number;
};

export function verifyFee(row: FeeOrder, payment: Stripe.PaymentIntent) {
  const amount = row.orderNumber === 1001 ? 7200 : row.orderNumber === 1003 ? 6000 : null;
  const charge = payment.latest_charge;
  if (!amount || row.amountTotal !== amount || row.currency !== "usd" ||
      !row.checkoutHoldId || payment.metadata.holdId !== row.checkoutHoldId ||
      !row.stripePaymentId || payment.id !== row.stripePaymentId ||
      payment.livemode !== false || payment.status !== "succeeded" ||
      payment.amount_received !== amount || payment.currency !== "usd" || payment.transfer_data ||
      !charge || typeof charge === "string" || charge.payment_intent !== payment.id ||
      charge.livemode !== false || !charge.paid || !charge.captured || charge.transfer_data ||
      charge.amount_captured !== amount || charge.currency !== "usd") return null;
  const balance = charge.balance_transaction;
  if (!balance || typeof balance === "string" || balance.source !== charge.id ||
      balance.currency !== "usd" || balance.amount !== amount ||
      !Number.isSafeInteger(balance.fee) || balance.fee < 0 || balance.fee > amount ||
      balance.net !== amount - balance.fee) return null;
  return balance.fee;
}

export async function checkPreviewFees(stripe: Stripe, rows: FeeOrder[]) {
  if ((await stripe.accounts.retrieve()).id !== "acct_1SnmMsDGcGBkKPiV") {
    throw new Error("Unexpected sandbox");
  }
  return Promise.all([1001, 1003].map(async number => {
    const row = rows.find(order => order.orderNumber === number);
    if (!row?.stripePaymentId) return { number, fee: null, state: "Order unavailable" };
    try {
      const payment = await stripe.paymentIntents.retrieve(row.stripePaymentId,
        { expand: ["latest_charge.balance_transaction"] });
      const fee = verifyFee(row, payment);
      const state = fee === null ? "Could not verify fee"
        : row.stripeFeeObservedAt === null && row.stripeFeeCents === 0 ? "Verified in Stripe, unrecorded"
        : row.stripeFeeObservedAt && row.stripeFeeCents === fee ? "Already matched" : "Review database mismatch";
      return { number, fee, state };
    } catch {
      return { number, fee: null, state: "Stripe lookup unavailable" };
    }
  }));
}
