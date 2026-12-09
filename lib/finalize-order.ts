import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { allocateMerchandise } from "@/lib/marketplace-finance";
import { sendOrderConfirmationEmail } from "@/lib/emails";

type EventReference = { stripeEventId: string; type: string; objectId: string; liveMode: boolean };

export function isFulfillable(session: Stripe.Checkout.Session) {
  return session.mode === "payment" && session.status === "complete" &&
    (session.payment_status === "paid" || session.payment_status === "no_payment_required") &&
    ["cart", "single"].includes(session.metadata?.checkoutType ?? "");
}

export function recordPaymentEvent(event: EventReference, orderId?: string) {
  return prisma.paymentEvent.upsert({
    where: { stripeEventId: event.stripeEventId },
    create: { ...event, orderId },
    update: orderId ? { orderId } : {},
  });
}

export async function finalizeOrder(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  event?: EventReference,
) {
  if (!isFulfillable(session)) throw new Error("Checkout is not eligible for fulfillment.");

  const paymentIntent = session.payment_intent;
  if (typeof paymentIntent === "string") throw new Error("Expected expanded payment details.");
  const paymentId = paymentIntent?.id;
  if (session.payment_status === "paid" && !paymentId) throw new Error("Missing paid payment identity.");
  const paymentKey = paymentId ?? session.id;
  const sessionOrder = () => prisma.order.findUnique({ where: { stripeSessionId: session.id } });
  const existing = await sessionOrder();
  if (existing) {
    if (event) await recordPaymentEvent(event, existing.id);
    return existing;
  }
  if (paymentId && await prisma.order.findFirst({ where: { stripePaymentId: paymentId }, select: { id: true } })) {
    throw new Error("Payment already belongs to a different checkout.");
  }

  const lines: {
    bundleId: string;
    vendorId: string;
    title: string;
    image?: string;
    quantity: number;
    unitPrice: number;
    cartItemId?: string;
    cartItemUpdatedAt?: string;
    stripeLineItemId: string;
    grossCents: number;
    discountCents: number;
  }[] = [];
  for await (const item of stripe.checkout.sessions.listLineItems(session.id, {
    limit: 100,
    expand: ["data.price.product"],
  })) {
    const product = item.price?.product;
    const metadata = product && typeof product !== "string" && !product.deleted ? product.metadata : null;
    const bundleId = metadata?.bundleId || session.metadata?.bundleId;
    const vendorId = metadata?.vendorId || session.metadata?.vendorId;
    const quantity = item.quantity;
    const unitPrice = item.price?.unit_amount;
    if (!bundleId || !vendorId || !quantity || unitPrice == null || quantity * unitPrice !== item.amount_subtotal) {
      throw new Error("Invalid marketplace line item.");
    }
    lines.push({
      bundleId,
      vendorId,
      title: item.description || "Outfit Bundle",
      image: product && typeof product !== "string" && !product.deleted ? product.images[0] : undefined,
      quantity,
      unitPrice,
      cartItemId: metadata?.cartItemId,
      cartItemUpdatedAt: metadata?.cartItemUpdatedAt,
      stripeLineItemId: item.id,
      grossCents: item.amount_subtotal,
      discountCents: item.amount_discount,
    });
  }
  if (!lines.length) throw new Error("Checkout has no marketplace line items.");

  const financials = allocateMerchandise(lines.map((line) => ({ ...line, id: line.stripeLineItemId })));
  const discountCents = lines.reduce((total, line) => total + line.discountCents, 0);
  const shippingCents = session.total_details?.amount_shipping ?? 0;
  const taxCents = session.total_details?.amount_tax ?? 0;
  if (
    discountCents !== (session.total_details?.amount_discount ?? 0) ||
    financials.merchandiseCents + shippingCents + taxCents !== session.amount_total
  ) {
    throw new Error("Checkout totals do not reconcile.");
  }

  const destination = paymentIntent?.transfer_data?.destination;
  const settlementType = destination ? "DESTINATION" : "PLATFORM";
  const vendorBalances = new Map<string, number>();
  const orderItems = lines.map((line, index) => {
    const allocation = financials.lines[index];
    vendorBalances.set(line.vendorId, (vendorBalances.get(line.vendorId) ?? 0) + allocation.vendorCents);
    return {
      bundleId: line.bundleId,
      outfitId: line.bundleId,
      vendorId: line.vendorId,
      title: line.title,
      image: line.image,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      stripeLineItemId: line.stripeLineItemId,
      discountCents: line.discountCents,
      merchandiseCents: allocation.merchandiseCents,
      commissionCents: allocation.commissionCents,
      vendorPayoutCents: allocation.vendorCents,
    };
  });

  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      // Claim the checkout before changing stock. All effects roll back if any line fails.
      const created = await tx.order.create({
        data: {
          stripeSessionId: session.id,
          stripePaymentId: paymentId,
          paymentKey,
          financialVersion: 1,
          settlementType,
          email: session.customer_details?.email || session.customer_email,
          clerkUserId: session.metadata?.userId || null,
          amountTotal: session.amount_total,
          currency: session.currency,
          status: "paid",
          promoCode: session.metadata?.promoCode || null,
          discountCents,
          merchandiseCents: financials.merchandiseCents,
          shippingCents,
          taxCents,
          gmvCents: financials.merchandiseCents,
          platformFeeCents: financials.commissionCents,
          vendorTotalCents: financials.vendorCents,
          netRevenueCents: financials.commissionCents,
          items: { create: orderItems },
        },
      });

      for (const line of [...lines].sort((a, b) => a.bundleId.localeCompare(b.bundleId))) {
        const stock = await tx.bundle.updateMany({
          where: { id: line.bundleId, vendorId: line.vendorId, stock: { gte: line.quantity } },
          data: { stock: { decrement: line.quantity } },
        });
        if (stock.count !== 1) throw new Error("Purchased merchandise is no longer in stock.");

        const { cartId, userId } = session.metadata ?? {};
        if (cartId && userId && line.cartItemId && line.cartItemUpdatedAt) {
          await tx.cartItem.deleteMany({
            where: {
              id: line.cartItemId,
              cartId,
              cart: { userId },
              bundleId: line.bundleId,
              quantity: line.quantity,
              updatedAt: new Date(line.cartItemUpdatedAt),
            },
          });
        }
      }

      if (settlementType === "PLATFORM") {
        await tx.vendorTransfer.createMany({
          data: [...vendorBalances].filter(([, amountCents]) => amountCents > 0)
            .map(([vendorId, amountCents]) => ({
              orderId: created.id,
              vendorId,
              idempotencyKey: `marketplace-transfer:${created.id}:${vendorId}`,
              amountCents,
              currency: session.currency!,
            })),
        });
      }

      if (event) await tx.paymentEvent.create({ data: { ...event, orderId: created.id } });
      return created;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await sessionOrder();
      if (winner) {
        if (event) await recordPaymentEvent(event, winner.id);
        return winner;
      }
    }
    throw error;
  }

  if (order.email) {
    try {
      await sendOrderConfirmationEmail({
        to: order.email,
        orderNumber: `OIAB-${order.orderNumber}`,
        total: new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: order.currency ?? "USD",
        }).format((order.amountTotal ?? 0) / 100),
      });
    } catch (error) {
      console.error("Order email failed:", error);
    }
  }
  return order;
}
