
import { NextResponse } from "next/server";
import Stripe from "stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripeSecretKey || !webhookSecret) {
    console.error("Stripe webhook configuration is missing.");

    return NextResponse.json(
      { error: "Webhook is not configured." },
      { status: 500 }
    );
  }

  const signature = req.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json(
      { error: "Missing Stripe signature." },
      { status: 400 }
    );
  }

  const rawBody = await req.text();

  const stripe = new Stripe(stripeSecretKey, {
    apiVersion: "2026-01-28.clover",
  });

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      webhookSecret
    );
  } catch (error) {
    console.error("Invalid Stripe webhook signature:", error);

    return NextResponse.json(
      { error: "Invalid webhook signature." },
      { status: 400 }
    );
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;

      console.log("Stripe checkout completed:", {
        sessionId: session.id,
        paymentStatus: session.payment_status,
      });

      // Order creation will be connected here after
      // we safely coordinate with the existing save-order route.
      break;
    }

    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;

      console.log("Stripe asynchronous payment succeeded:", {
        sessionId: session.id,
      });

      break;
    }

    case "checkout.session.async_payment_failed": {
      const session = event.data.object as Stripe.Checkout.Session;

      console.log("Stripe asynchronous payment failed:", {
        sessionId: session.id,
      });

      break;
    }

    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;

      console.log("Stripe charge refund updated:", {
        chargeId: charge.id,
        refunded: charge.refunded,
      });

      // Refund reconciliation will be implemented later.
      break;
    }

    default:
      console.log("Stripe event received:", event.type);
  }

  return NextResponse.json({ received: true });
}
