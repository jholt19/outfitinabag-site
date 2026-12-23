import { auth } from "@clerk/nextjs/server";
import Stripe from "stripe";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { finalizeOrder, isFulfillable } from "@/lib/finalize-order";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

function orderStatus(order: { id: string; orderNumber: number | null; status: string | null }) {
  if (order.status === "paid" || order.status === "paid_exception") {
    return Response.json({
      ok: true, orderId: order.id, orderNumber: order.orderNumber, needsReview: order.status === "paid_exception",
    });
  }
  return Response.json({ pending: true }, { status: 202 });
}

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const sessionId = body && typeof body === "object" && "session_id" in body
    ? body.session_id : null;
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 255) {
    return Response.json({ error: "Missing or invalid checkout session" }, { status: 400 });
  }

  try {
    const existing = await prisma.order.findFirst({
      where: { stripeSessionId: sessionId, clerkUserId: userId },
      select: { id: true, orderNumber: true, status: true },
    });
    if (existing) return orderStatus(existing);

    const stripe = checkoutSandbox();
    if (!stripe) return Response.json({ error: "Checkout is unavailable" }, { status: 503 });

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });
    if (session.metadata?.userId !== userId) {
      return Response.json({ error: "Checkout not found" }, { status: 404 });
    }
    if (!isFulfillable(session)) {
      return Response.json({ pending: true }, { status: 202 });
    }

    const order = await finalizeOrder(stripe, session);
    return orderStatus(order);
  } catch (error) {
    if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing") {
      return Response.json({ error: "Checkout not found" }, { status: 404 });
    }
    console.error("Order finalization failed");
    return Response.json({ error: "Unable to confirm the order" }, { status: 500 });
  }
}
