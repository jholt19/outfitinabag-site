import { isDeepStrictEqual } from "node:util";
import { Prisma, type CheckoutHold } from "@prisma/client";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { purchasePolicy, type PurchaseRiskPolicy } from "@/lib/financial-policy";
import { merchandiseDiscount } from "@/lib/marketplace-finance";

type CheckoutLine = {
  bundleId: string;
  vendorId: string;
  title: string;
  image: string | null;
  price: number;
  quantity: number;
  cartItemId?: string;
  cartItemUpdatedAt?: string;
};

type Snapshot = {
  riskPolicy?: PurchaseRiskPolicy;
  requestThreeDSecure?: "automatic" | "any";
  lines: CheckoutLine[];
  cartId?: string;
  email?: string;
  baseUrl: string;
  countries: Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[];
  shippingRates?: string[];
  promo?: { id: string; code: string; vendorId: string | null; discount: number };
};

export class CheckoutUnavailable extends Error {}
export class CheckoutPreviewMismatch extends CheckoutUnavailable {}

export function checkoutSnapshot(hold: CheckoutHold) {
  // Only reserveCheckout writes this immutable snapshot.
  return hold.snapshot as unknown as Snapshot;
}

export async function reserveCheckout(input: {
  userId: string;
  bundleId: string | null;
  promoCode: string;
  email?: string;
  baseUrl: string;
  countries: Snapshot["countries"];
  shippingRates?: string[];
  requireMatchingPreviewHold?: boolean;
}) {
  const active = () => prisma.checkoutHold.findUnique({ where: { activeUserId: input.userId } });
  const currentPolicy = input.requireMatchingPreviewHold ? await purchasePolicy() : undefined;
  const reuse = (hold: CheckoutHold) => {
    const snapshot = checkoutSnapshot(hold);
    if (currentPolicy && (snapshot.baseUrl !== input.baseUrl ||
        !isDeepStrictEqual(snapshot.riskPolicy, currentPolicy))) {
      throw new CheckoutPreviewMismatch("An existing checkout uses different Preview settings.");
    }
    return hold;
  };
  const existing = await active();
  if (existing) return reuse(existing);

  const riskPolicy = currentPolicy ?? await purchasePolicy();
  try {
    return await prisma.$transaction(async (tx) => {
      const cart = input.bundleId ? null : await tx.cart.findUnique({
        where: { userId: input.userId },
        include: { items: { include: { bundle: true } } },
      });
      const single = input.bundleId && await tx.bundle.findUnique({ where: { id: input.bundleId } });
      const items = single ? [{ bundle: single, quantity: 1 }] : cart?.items ?? [];
      if (!items.length || items.length > 100) throw new CheckoutUnavailable("Choose between 1 and 100 items.");
      const lines: CheckoutLine[] = items.map(({ bundle, quantity, ...cartLine }) => ({
        bundleId: bundle.id,
        vendorId: bundle.vendorId,
        title: bundle.title,
        image: bundle.image,
        price: bundle.price,
        quantity,
        ...("id" in cartLine ? { cartItemId: cartLine.id, cartItemUpdatedAt: cartLine.updatedAt.toISOString() } : {}),
      })).sort((a, b) => a.bundleId.localeCompare(b.bundleId));

      const now = new Date();
      const code = input.promoCode;
      const promo = code ? await tx.promoCode.findUnique({ where: { code } }) : null;
      const eligibleSubtotal = lines.filter((line) => !promo?.vendorId || line.vendorId === promo.vendorId)
        .reduce((total, line) => total + line.quantity * line.price, 0);
      const discount = promo ? merchandiseDiscount(eligibleSubtotal, promo) : 0;
      if (code && (!promo || !discount)) throw new CheckoutUnavailable("The promo is unavailable for this bag.");

      // Claim the per-customer slot before changing counters.
      const hold = await tx.checkoutHold.create({
        data: {
          userId: input.userId,
          activeUserId: input.userId,
          expiresAt: new Date(now.getTime() + 45 * 60_000),
          snapshot: {
            lines,
            riskPolicy,
            requestThreeDSecure: process.env.MARKETPLACE_RADAR_3DS === "any" ? "any" : "automatic",
            ...(cart ? { cartId: cart.id } : {}),
            ...(input.email ? { email: input.email } : {}),
            baseUrl: input.baseUrl,
            countries: input.countries,
            ...(input.shippingRates?.length ? { shippingRates: input.shippingRates } : {}),
            ...(promo ? { promo: { id: promo.id, code, vendorId: promo.vendorId, discount } } : {}),
          },
        },
      });

      const vendorGross = new Map<string, number>();
      for (const line of lines) {
        vendorGross.set(line.vendorId, (vendorGross.get(line.vendorId) ?? 0) + line.price * line.quantity);
      }
      for (const vendorId of [...vendorGross.keys()].sort()) {
        await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id = ${vendorId} FOR UPDATE`;
        const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: vendorId }, select: { salesLimitCents: true, status: true } });
        if (vendor.status.toLowerCase() !== "approved") {
          throw new CheckoutUnavailable("A vendor cannot accept payments.");
        }
        const grossCents = vendorGross.get(vendorId)!;
        if (vendor.salesLimitCents !== null) {
          const exposure = await tx.checkoutVendorExposure.aggregate({
            where: { vendorId, createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60_000) },
              hold: { status: { in: ["HELD", "CONSUMED"] } } },
            _sum: { grossCents: true },
          });
          if ((exposure._sum.grossCents ?? 0) + grossCents > vendor.salesLimitCents) {
            throw new CheckoutUnavailable("A vendor has reached its sales limit.");
          }
        }
        await tx.checkoutVendorExposure.create({ data: { holdId: hold.id, vendorId, grossCents } });
      }

      if (promo) {
        const count = await tx.$executeRaw`
          UPDATE "PromoCode" SET "reservedUses" = "reservedUses" + 1
          WHERE id = ${promo.id} AND "isActive" AND "updatedAt" = ${promo.updatedAt}
            AND ("startsAt" IS NULL OR "startsAt" <= ${now})
            AND ("expiresAt" IS NULL OR "expiresAt" > ${now})
            AND ("maxUses" IS NULL OR "usedCount" + "reservedUses" < "maxUses")
        `;
        if (!count) throw new CheckoutUnavailable("The promo has expired or reached its usage limit.");
      }

      for (const line of lines) {
        if (!Number.isInteger(line.quantity) || line.quantity <= 0 || line.price <= 0) {
          throw new CheckoutUnavailable("An item is unavailable.");
        }
        const count = await tx.$executeRaw`
          UPDATE "Bundle" SET "reservedStock" = "reservedStock" + ${line.quantity}
          WHERE id = ${line.bundleId} AND "vendorId" = ${line.vendorId} AND price = ${line.price}
            AND published AND "isActive" AND stock - "reservedStock" >= ${line.quantity}
        `;
        if (!count) throw new CheckoutUnavailable("An item is no longer available in that quantity.");
      }
      return hold;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await active();
      if (winner) return reuse(winner);
    }
    throw error;
  }
}

export async function createHeldSession(stripe: Stripe, hold: CheckoutHold) {
  if (hold.stripeSessionId) return stripe.checkout.sessions.retrieve(hold.stripeSessionId);
  // Stripe requires expires_at to be at least 30 minutes away on creation.
  if (hold.expiresAt.getTime() - Date.now() < 32 * 60_000) {
    throw new CheckoutUnavailable("This checkout is closing. Please retry after it expires.");
  }
  const { lines, cartId, promo, email, baseUrl, countries, shippingRates, requestThreeDSecure } = checkoutSnapshot(hold);
  const scoped = promo?.vendorId && lines.some((line) => line.vendorId !== promo.vendorId);
  const products: string[] = [];
  const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
  for (const line of lines) {
    const product = {
      name: line.title,
      images: line.image?.startsWith("https://") ? [line.image] : [],
      metadata: { bundleId: line.bundleId, vendorId: line.vendorId },
    };
    const price = { currency: "usd", unit_amount: line.price };
    if (scoped && line.vendorId === promo?.vendorId) {
      const resource = await stripe.products.create(product, { idempotencyKey: `hold:${hold.id}:product:${line.bundleId}` });
      products.push(resource.id);
      line_items.push({ quantity: line.quantity, price_data: { ...price, product: resource.id } });
    } else {
      line_items.push({ quantity: line.quantity, price_data: { ...price, product_data: product } });
    }
  }
  const coupon = promo && await stripe.coupons.create({
    duration: "once", name: promo.code, amount_off: promo.discount, currency: "usd",
    ...(products.length ? { applies_to: { products } } : {}),
  }, { idempotencyKey: `hold:${hold.id}:coupon` });

  if (hold.expiresAt.getTime() - Date.now() < 32 * 60_000) {
    throw new CheckoutUnavailable("This checkout is closing. Please retry after it expires.");
  }
  const marked = await prisma.checkoutHold.updateMany({
    where: { id: hold.id, status: "HELD", stripeCreateAt: null },
    data: { stripeCreateAt: new Date() },
  });
  if (!marked.count && !await prisma.checkoutHold.findFirst({ where: { id: hold.id, status: "HELD" } })) {
    throw new CheckoutUnavailable("This checkout has closed.");
  }

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    payment_method_types: ["card"],
    ...(requestThreeDSecure ? { payment_method_options: { card: { request_three_d_secure: requestThreeDSecure } } } : {}),
    customer_email: email,
    expires_at: Math.floor(hold.expiresAt.getTime() / 1000),
    shipping_address_collection: { allowed_countries: countries },
    ...(shippingRates?.length ? { shipping_options: shippingRates.map((shipping_rate) => ({ shipping_rate })) } : {}),
    line_items,
    ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
    metadata: { holdId: hold.id, checkoutType: cartId ? "cart" : "single", userId: hold.userId, promoCode: promo?.code ?? "" },
    payment_intent_data: { transfer_group: `hold_${hold.id}`, metadata: { holdId: hold.id } },
    success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/bag`,
  }, { idempotencyKey: `hold:${hold.id}:session` });
  await prisma.checkoutHold.updateMany({
    where: { id: hold.id, status: "HELD", stripeSessionId: null },
    data: { stripeSessionId: session.id },
  });
  return session;
}

export async function settleHold(tx: Prisma.TransactionClient, hold: CheckoutHold, consume: boolean) {
  const { lines, promo } = checkoutSnapshot(hold);
  if (promo) {
    await tx.promoCode.updateMany({
      where: { id: promo.id, reservedUses: { gt: 0 } },
      data: { reservedUses: { decrement: 1 }, ...(consume ? { usedCount: { increment: 1 } } : {}) },
    });
  }
  for (const line of lines) {
    const changed = await tx.bundle.updateMany({
      where: { id: line.bundleId, reservedStock: { gte: line.quantity } },
      data: {
        reservedStock: { decrement: line.quantity },
        ...(consume ? { stock: { decrement: line.quantity } } : {}),
      },
    });
    if (changed.count !== 1) throw new Error("Inventory hold counters do not reconcile.");
  }
}

export async function releaseCheckout(holdId: string, sessionId?: string) {
  return prisma.$transaction(async (tx) => {
    const claim = await tx.checkoutHold.updateMany({
      where: {
        id: holdId, status: "HELD",
        ...(sessionId
          ? { OR: [{ stripeSessionId: sessionId }, { stripeSessionId: null }] }
          : { stripeCreateAt: null, expiresAt: { lte: new Date() } }),
      },
      data: { status: "RELEASED", activeUserId: null, ...(sessionId ? { stripeSessionId: sessionId } : {}) },
    });
    if (!claim.count) return false;
    const hold = await tx.checkoutHold.findUniqueOrThrow({ where: { id: holdId } });
    await settleHold(tx, hold, false);
    return true;
  });
}
