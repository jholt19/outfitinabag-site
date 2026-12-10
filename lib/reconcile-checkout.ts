import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { releaseCheckout } from "@/lib/checkout-holds";
import { finalizeOrder, isFulfillable } from "@/lib/finalize-order";

export async function reconcileCheckout(stripe: Stripe, holdId: string) {
  const hold = await prisma.checkoutHold.findUnique({ where: { id: holdId } });
  if (!hold || hold.status !== "HELD" || hold.expiresAt > new Date()) return "unchanged";
  if (!hold.stripeCreateAt) return await releaseCheckout(hold.id) ? "released" : "unchanged";

  let sessionId = hold.stripeSessionId;
  if (!sessionId) {
    // Recover a response lost after creation. Absence in the listing is not proof of expiry.
    const candidates = stripe.checkout.sessions.list({
      created: {
        gte: Math.floor(hold.createdAt.getTime() / 1000) - 60,
        lte: Math.ceil(hold.expiresAt.getTime() / 1000) + 60,
      },
      limit: 100,
    });
    for await (const session of candidates) {
      if (session.metadata?.holdId === hold.id) {
        sessionId = session.id;
        break;
      }
    }
    if (!sessionId) return "needs_review";
  }

  let session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["payment_intent"] });
  if (session.metadata?.holdId !== hold.id || session.livemode) return "needs_review";
  if (session.status === "open") {
    try {
      session = await stripe.checkout.sessions.expire(sessionId);
    } catch {
      // Payment can win the race with expiration. Check canonical state again.
      session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["payment_intent"] });
    }
  }
  if (isFulfillable(session)) {
    await finalizeOrder(stripe, session);
    return "paid";
  }
  if (session.status === "expired" && session.payment_status === "unpaid") {
    return await releaseCheckout(hold.id, session.id) ? "released" : "unchanged";
  }
  return "needs_review";
}
