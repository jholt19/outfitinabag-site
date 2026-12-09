import { NextResponse } from "next/server";
import Stripe from "stripe";
import { finalizeOrder, isFulfillable, recordPaymentEvent } from "@/lib/finalize-order";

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

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const reference = {
        stripeEventId: event.id,
        type: event.type,
        objectId: event.data.object.id,
        liveMode: event.livemode,
      };

      const checkout = event.data.object;
      if (isFulfillable(checkout)) {
        const session = await stripe.checkout.sessions.retrieve(checkout.id, {
          expand: ["payment_intent"],
        });
        await finalizeOrder(stripe, session, reference);
      } else {
        await recordPaymentEvent(reference);
      }
    } else if (event.type === "checkout.session.async_payment_failed" || event.type === "charge.refunded") {
      await recordPaymentEvent({
        stripeEventId: event.id,
        type: event.type,
        objectId: event.data.object.id,
        liveMode: event.livemode,
      });
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Stripe event processing failed:", { eventId: event.id, error });
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
