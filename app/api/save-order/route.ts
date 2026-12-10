import { auth } from "@clerk/nextjs/server";
import Stripe from "stripe";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { finalizeOrder, isFulfillable } from "@/lib/finalize-order";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const sessionId = body && typeof body === "object" && "session_id" in body
    ? body.session_id : null;
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 255) {
    return Response.json({ error: "Missing or invalid checkout session" }, { status: 400 });
  }

  const stripe = checkoutSandbox();
  if (!stripe) return Response.json({ error: "Checkout is unavailable" }, { status: 503 });

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });
    if (session.metadata?.userId !== userId) {
      return Response.json({ error: "Checkout not found" }, { status: 404 });
    }
    if (!isFulfillable(session)) {
      return Response.json({ error: "Payment is pending" }, { status: 409 });
    }

    const order = await finalizeOrder(stripe, session);
    return Response.json({ ok: true, orderId: order.id, orderNumber: order.orderNumber, needsReview: order.status === "paid_exception" });
  } catch (error) {
    if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing") {
      return Response.json({ error: "Checkout not found" }, { status: 404 });
    }
    console.error("Order finalization failed");
    return Response.json({ error: "Unable to confirm the order" }, { status: 500 });
  }
}
