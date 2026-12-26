import { isDeepStrictEqual } from "node:util";
import type { CheckoutHold, Order, PaymentEvent } from "@prisma/client";

export const historicalOrderA = {
  orderNumber: 1002,
  holdId: "cmy11rbp6000173qq983zgagv",
  completionEventId: "evt_1Uq3UMDGcGBkKPiV9AmW606u",
} as const;

export function matchesHistoricalOrderA(
  label: string,
  order: Pick<Order, "id" | "orderNumber" | "checkoutHoldId" | "stripeSessionId" | "riskPolicy" | "clerkUserId">,
  hold: Pick<CheckoutHold, "id" | "status" | "stripeSessionId" | "snapshot" | "userId" | "activeUserId">,
  event: Pick<PaymentEvent, "stripeEventId" | "orderId" | "objectId" | "liveMode" | "type"> | null | undefined,
) {
  const snapshot = hold.snapshot;
  const policy = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot.riskPolicy : null;
  return label === "A" && order.orderNumber === historicalOrderA.orderNumber &&
    order.checkoutHoldId === historicalOrderA.holdId && hold.id === historicalOrderA.holdId &&
    hold.status === "CONSUMED" && hold.activeUserId === null && hold.userId === order.clerkUserId &&
    order.stripeSessionId.startsWith("cs_test_") && hold.stripeSessionId === order.stripeSessionId &&
    event?.stripeEventId === historicalOrderA.completionEventId && event.orderId === order.id &&
    event.objectId === order.stripeSessionId && event.type === "checkout.session.completed" &&
    event.liveMode === false && policy !== null && typeof policy === "object" &&
    !Array.isArray(policy) && policy.marketTimeZone === "UTC" && isDeepStrictEqual(policy, order.riskPolicy);
}
