import { confirmationWindowMs } from "@/lib/notification-review";
import type Stripe from "stripe";
import { Prisma, type Order } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { allocateMerchandise } from "@/lib/marketplace-finance";
import { checkoutSnapshot, settleHold } from "@/lib/checkout-holds";
import { sealShipping } from "@/lib/shipping-address";
import { sendOrderConfirmationEmail } from "@/lib/emails";

class FulfillmentException extends Error {}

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

async function confirmOrderOnce(order: Order, retryAt?: Date) {
  if (order.status !== "paid" || !order.email || order.confirmationSentAt ||
      (!retryAt && order.confirmationClaimedAt)) return "skipped";
  const claim = await prisma.order.updateMany({
    where: { id: order.id, status: "paid", email: order.email, confirmationSentAt: null,
      confirmationClaimedAt: order.confirmationClaimedAt },
    data: { confirmationClaimedAt: retryAt ?? new Date() },
  });
  if (!claim.count) return "skipped";
  try {
    await sendOrderConfirmationEmail({
      to: order.email,
      orderNumber: `OIAB-${order.orderNumber}`,
      total: new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: order.currency ?? "USD",
      }).format((order.amountTotal ?? 0) / 100),
      idempotencyKey: `order-confirmation/${order.id}`,
    });
    await prisma.order.update({ where: { id: order.id }, data: { confirmationSentAt: new Date() } });
    return "sent";
  } catch {
    console.error("Order confirmation needs review", order.id);
    return "review";
  }
}

// Keep the retry horizon anchored to order creation, even when a response is lost.
export async function retryPreviewConfirmations(now = new Date()) {
  const outcomes = { sent: 0, review: 0, skipped: 0 };
  if (process.env.VERCEL_ENV !== "preview" || process.env.MARKETPLACE_CONFIRMATION_RETRIES !== "enabled" ||
      !process.env.RESEND_API_KEY) return outcomes;
  const cutoff = new Date(now.getTime() - confirmationWindowMs);
  const rows = await prisma.order.findMany({
    where: { status: "paid", checkoutHoldId: { not: null }, stripeSessionId: { startsWith: "cs_test_" },
      email: { not: null }, confirmationSentAt: null, createdAt: { gt: cutoff },
      confirmationClaimedAt: { lte: new Date(now.getTime() - 15 * 60_000) } },
    orderBy: { confirmationClaimedAt: "asc" }, take: 5,
  });
  for (const row of rows) {
    outcomes[await confirmOrderOnce(row, now)]++;
  }
  return outcomes;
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
  // A concurrent webhook can commit after the first lookup but before the payment lookup.
  const existing = await sessionOrder() ?? (paymentId
    ? await prisma.order.findFirst({ where: { stripePaymentId: paymentId } })
    : null);
  if (existing) {
    if (existing.stripeSessionId !== session.id) {
      throw new Error("Payment already belongs to a different checkout.");
    }
    if (event) await recordPaymentEvent(event, existing.id);
    if (existing.checkoutHoldId) await confirmOrderOnce(existing);
    return existing;
  }

  const holdId = session.metadata?.holdId;
  const hold = holdId ? await prisma.checkoutHold.findUnique({ where: { id: holdId } }) : null;
  let shippingAddressEncrypted: string | null = null;
  const identity = {
    stripeSessionId: session.id,
    stripePaymentId: paymentId,
    paymentKey,
    email: session.customer_details?.email || session.customer_email,
    clerkUserId: session.metadata?.userId || null,
    amountTotal: session.amount_total,
    currency: session.currency,
  };

  async function noteException(code: string) {
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          ...identity,
          shippingAddressEncrypted,
          status: "paid_exception",
          exceptionCode: code,
        },
      });
      if (hold && hold.userId === identity.clerkUserId) {
        const claimed = await tx.checkoutHold.updateMany({
          where: { id: hold.id, status: "HELD", OR: [{ stripeSessionId: session.id }, { stripeSessionId: null }] },
          data: { status: "EXCEPTION", activeUserId: null, stripeSessionId: session.id },
        });
        if (claimed.count) await settleHold(tx, hold, false);
      }
      if (event) await tx.paymentEvent.create({ data: { ...event, orderId: order.id } });
      return order;
    });
  }

  try {
    if (holdId) {
      if (!hold || hold.userId !== identity.clerkUserId) throw new FulfillmentException("HOLD_NOT_FOUND");
      shippingAddressEncrypted = sealShipping(session);
      if (!shippingAddressEncrypted) throw new FulfillmentException("SHIPPING_ADDRESS_MISSING");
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
        throw new FulfillmentException("INVALID_PAYMENT_LINE");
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
    if (!lines.length) throw new FulfillmentException("NO_PAYMENT_LINES");

    const financials = allocateMerchandise(lines.map((line) => ({ ...line, id: line.stripeLineItemId })));
    const discountCents = lines.reduce((total, line) => total + line.discountCents, 0);
    const shippingCents = session.total_details?.amount_shipping ?? 0;
    const taxCents = session.total_details?.amount_tax ?? 0;
    if (
      discountCents !== (session.total_details?.amount_discount ?? 0) ||
      financials.merchandiseCents + shippingCents + taxCents !== session.amount_total
    ) {
      throw new FulfillmentException("PAYMENT_TOTAL_MISMATCH");
    }

    const snapshot = hold && checkoutSnapshot(hold);
    if (snapshot && (
      snapshot.lines.length !== lines.length ||
      discountCents !== (snapshot.promo?.discount ?? 0) ||
      lines.some((line) => !snapshot.lines.some((entry) =>
        entry.bundleId === line.bundleId && entry.vendorId === line.vendorId &&
        entry.quantity === line.quantity && entry.price === line.unitPrice
      ) || (line.discountCents > 0 && snapshot.promo?.vendorId && snapshot.promo.vendorId !== line.vendorId)) ||
      new Set(lines.map((line) => line.bundleId)).size !== snapshot.lines.length
    )) throw new FulfillmentException("CHECKOUT_SNAPSHOT_MISMATCH");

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
        image: snapshot?.lines.find((entry) => entry.bundleId === line.bundleId)?.image ?? line.image,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        stripeLineItemId: line.stripeLineItemId,
        discountCents: line.discountCents,
        merchandiseCents: allocation.merchandiseCents,
        commissionCents: allocation.commissionCents,
        vendorPayoutCents: allocation.vendorCents,
      };
    });

    const order = await prisma.$transaction(async (tx) => {
        // Claim the checkout before changing stock. All effects roll back if any line fails.
        const created = await tx.order.create({
          data: {
            ...identity,
            checkoutHoldId: hold?.id,
            shippingAddressEncrypted,
            financialVersion: 1,
          riskPolicy: snapshot?.riskPolicy,
            settlementType,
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

        if (hold) {
          const claim = await tx.checkoutHold.updateMany({
            where: { id: hold.id, status: "HELD", OR: [{ stripeSessionId: session.id }, { stripeSessionId: null }] },
            data: { status: "CONSUMED", activeUserId: null, stripeSessionId: session.id },
          });
          if (!claim.count) throw new FulfillmentException("HOLD_ALREADY_CLOSED");
          await settleHold(tx, hold, true);
        }

        for (const line of [...lines].sort((a, b) => a.bundleId.localeCompare(b.bundleId))) {
          if (!hold) {
            const stock = await tx.$executeRaw`
              UPDATE "Bundle" SET stock = stock - ${line.quantity}
              WHERE id = ${line.bundleId} AND "vendorId" = ${line.vendorId}
                AND stock - "reservedStock" >= ${line.quantity}
            `;
            if (!stock) throw new FulfillmentException("LEGACY_STOCK_UNAVAILABLE");
          }

          const cartId = snapshot?.cartId ?? session.metadata?.cartId;
          const userId = identity.clerkUserId;
          const cartLine = snapshot?.lines.find((entry) => entry.bundleId === line.bundleId) ?? line;
          if (cartId && userId && cartLine.cartItemId && cartLine.cartItemUpdatedAt) {
            await tx.cartItem.deleteMany({
              where: {
                id: cartLine.cartItemId,
                cartId,
                cart: { userId },
                bundleId: line.bundleId,
                quantity: line.quantity,
                updatedAt: new Date(cartLine.cartItemUpdatedAt),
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
    await confirmOrderOnce(order);
    return order;
  } catch (failure) {
    let error = failure;
    if (failure instanceof FulfillmentException) {
      try {
        return await noteException(failure.message);
      } catch (exceptionWriteError) {
        error = exceptionWriteError;
      }
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await sessionOrder();
      if (winner) {
        if (event) await recordPaymentEvent(event, winner.id);
        if (winner.checkoutHoldId) await confirmOrderOnce(winner);
        return winner;
      }
      if (hold && await prisma.order.findUnique({ where: { checkoutHoldId: hold.id } })) {
        return noteException("HOLD_ALREADY_USED_BY_ANOTHER_PAYMENT");
      }
    }
    throw error;
  }
}
