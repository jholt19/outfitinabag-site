import { prisma } from "@/lib/prisma";
import { stripeId } from "@/lib/vendor-settlement";
import { NextResponse } from "next/server";
import { reconcileCharge, reconcileDispute, reconcileRefund, reconcileTransfer } from "@/lib/settlement-adjustments";
import type Stripe from "stripe";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { releaseCheckout } from "@/lib/checkout-holds";
import { finalizeOrder, isFulfillable, recordPaymentEvent } from "@/lib/finalize-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const stripe = checkoutSandbox();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripe || !webhookSecret) {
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

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      webhookSecret
    );
  } catch {

    return NextResponse.json(
      { error: "Invalid webhook signature." },
      { status: 400 }
    );
  }

  if (event.livemode) return NextResponse.json({ error: "Sandbox events only." }, { status: 400 });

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
    } else if (
      event.type === "checkout.session.expired" ||
      event.type === "checkout.session.async_payment_failed" ||
      event.type === "charge.refunded"
    ) {
      const object = event.data.object;
      if (event.type !== "charge.refunded") {
        const session = event.data.object;
        const holdId = session.metadata?.holdId;
        if (holdId) {
          if (session.status === "expired" && session.payment_status === "unpaid") {
            await releaseCheckout(holdId, session.id);
          } else if (event.type === "checkout.session.async_payment_failed") {
            const current = await stripe.checkout.sessions.retrieve(session.id, { expand: ["payment_intent"] });
            if (isFulfillable(current)) {
              await finalizeOrder(stripe, current);
            } else if (current.status === "complete" && current.payment_status === "unpaid") {
              await releaseCheckout(holdId, session.id);
            }
          }
        }
      }
      await recordPaymentEvent({
        stripeEventId: event.id,
        type: event.type,
        objectId: object.id,
        liveMode: event.livemode,
      });
    }
    if (event.type === "charge.refunded") {
      const order = await reconcileCharge(stripe, event.data.object.id);
      if (order) await recordPaymentEvent({
        stripeEventId: event.id, type: event.type, objectId: event.data.object.id, liveMode: false,
      }, order.id);
    } else if (
      event.type === "refund.created" || event.type === "refund.updated" || event.type === "refund.failed" ||
      event.type === "charge.dispute.created" || event.type === "charge.dispute.updated" || event.type === "charge.dispute.closed"
    ) {
      const order = event.type.startsWith("refund.")
        ? await reconcileRefund(stripe, event.data.object.id)
        : await reconcileDispute(stripe, event.data.object.id);
      await recordPaymentEvent({
        stripeEventId: event.id, type: event.type, objectId: event.data.object.id, liveMode: false,
      }, order?.id);
    } else if (event.type === "transfer.created" || event.type === "transfer.updated" || event.type === "transfer.reversed") {
      await reconcileTransfer(stripe, event.data.object.id);
      await recordPaymentEvent({
        stripeEventId: event.id, type: event.type, objectId: event.data.object.id, liveMode: false,
      });
    }
    if (event.type === "review.opened" || event.type === "review.closed") {
      const review = event.data.object;
      const chargeId = stripeId(review.charge);
      const paymentId = stripeId(review.payment_intent) ??
        (chargeId ? stripeId((await stripe.charges.retrieve(chargeId)).payment_intent) : null);
      const order = paymentId
        ? await prisma.order.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } })
        : null;
      if (order) await prisma.order.updateMany({
        where: { id: order.id, settlementRisk: null },
        data: { settlementRisk: "FRAUD_REVIEW" },
      });
      await recordPaymentEvent({
        stripeEventId: event.id, type: event.type, objectId: review.id, liveMode: false,
      }, order?.id);
    }
    return NextResponse.json({ received: true });
  } catch {
    console.error("Stripe event processing failed:", event.id);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
