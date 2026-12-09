import Stripe from "stripe";
import { auth, currentUser } from "@clerk/nextjs/server";

import { merchandiseDiscount, platformCommission } from "@/lib/marketplace-finance";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

function getBaseUrl() {
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
  }

  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }

  return "http://localhost:3000";
}

export async function POST(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const key = process.env.STRIPE_SECRET_KEY;

    if (!key) {
      return Response.json(
        { ok: false, error: "Checkout is unavailable." },
        { status: 500 }
      );
    }

    const stripe = new Stripe(key, {
      apiVersion: "2026-01-28.clover",
    });

    const form = await req.formData();
    const baseUrl = getBaseUrl();

    const bundleId = String(form.get("bundleId") || "");
    const cartCheckout = form.get("cart") === "true";

    const promoCodeInput = String(
      form.get("promo") ||
        form.get("promoCode") ||
        form.get("discount") ||
        ""
    )
      .trim()
      .toUpperCase();

    const { userId } = await auth();
    if (!userId) return Response.redirect(`${baseUrl}/account`, 303);
    const user = await currentUser();

    const userEmail = user?.primaryEmailAddress?.emailAddress || undefined;

    if (cartCheckout) {
      const cart = await prisma.cart.findUnique({
        where: { userId },
        include: {
          items: {
            include: {
              bundle: {
                include: {
                  vendor: true,
                },
              },
            },
          },
        },
      });

      const items = cart?.items ?? [];

      if (items.length === 0) {
        return Response.json(
          { ok: false, error: "Your cart is empty." },
          { status: 400 }
        );
      }

      for (const item of items) {
        const bundle = item.bundle;

        if (!bundle) {
          return Response.redirect(
            `${baseUrl}/bag?cartError=missingBundle`,
            303
          );
        }

        if (!bundle.published || !bundle.isActive) {
          return Response.redirect(
            `${baseUrl}/bag?cartError=unavailable`,
            303
          );
        }

        if (bundle.stock <= 0) {
          return Response.redirect(`${baseUrl}/bag?cartError=soldOut`, 303);
        }

        if (item.quantity > bundle.stock) {
          await prisma.cartItem.update({
            where: { id: item.id },
            data: { quantity: bundle.stock },
          });

          return Response.redirect(
            `${baseUrl}/bag?cartError=stockAdjusted`,
            303
          );
        }
      }

      const subtotal = items.reduce((sum, item) => {
        return sum + item.bundle.price * item.quantity;
      }, 0);

      const vendorIds = Array.from(
        new Set(items.map((item) => item.bundle.vendorId))
      );

      const singleVendor =
        vendorIds.length === 1 ? items[0]?.bundle.vendor : null;

      let promo = null;

      if (promoCodeInput) {
        promo = await prisma.promoCode.findFirst({
          where: {
            code: promoCodeInput,
            isActive: true,
          },
        });

        if (!promo) {
          return Response.redirect(`${baseUrl}/bag?promoError=invalid`, 303);
        }

        if (!promo.percentOff && !promo.amountOffCents) {
          return Response.redirect(
            `${baseUrl}/bag?promoError=missingDiscount`,
            303
          );
        }

        if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) {
          return Response.redirect(`${baseUrl}/bag?promoError=maxUses`, 303);
        }

        if (promo.startsAt && new Date() < promo.startsAt) {
          return Response.redirect(`${baseUrl}/bag?promoError=notStarted`, 303);
        }

        if (promo.expiresAt && new Date() > promo.expiresAt) {
          return Response.redirect(`${baseUrl}/bag?promoError=expired`, 303);
        }

        if (promo.vendorId && !vendorIds.includes(promo.vendorId)) {
          return Response.redirect(
            `${baseUrl}/bag?promoError=wrongVendor`,
            303
          );
        }
      }

      const eligibleSubtotal = promo?.vendorId
        ? items.reduce((sum, item) =>
            sum + (item.bundle.vendorId === promo.vendorId ? item.bundle.price * item.quantity : 0), 0)
        : subtotal;
      const discountCents = promo ? merchandiseDiscount(eligibleSubtotal, promo) : 0;
      const platformFeeCents = platformCommission(subtotal - discountCents);
      const scopedProductIds: string[] = [];
      const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];

      for (const item of items) {
        const product = {
          name: item.bundle.title,
          images: item.bundle.image?.startsWith("https://") ? [item.bundle.image] : [],
          metadata: {
            bundleId: item.bundle.id,
            vendorId: item.bundle.vendorId,
            cartItemId: item.id,
            cartItemUpdatedAt: item.updatedAt.toISOString(),
          },
        };
        const price = { currency: "usd", unit_amount: item.bundle.price };
        const needsScopedProduct = discountCents > 0 && promo?.vendorId === item.bundle.vendorId &&
          vendorIds.length > 1;
        if (needsScopedProduct) {
          const scoped = await stripe.products.create(product);
          scopedProductIds.push(scoped.id);
          line_items.push({ quantity: item.quantity, price_data: { ...price, product: scoped.id } });
        } else {
          line_items.push({ quantity: item.quantity, price_data: { ...price, product_data: product } });
        }
      }

      const sessionParams: Stripe.Checkout.SessionCreateParams = {
        mode: "payment",
        payment_method_types: ["card"],
        customer_email: userEmail,
        line_items,
        success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/bag`,
        metadata: {
          checkoutType: "cart",
          cartId: cart?.id ?? "",
          userId,
          promoCode: promo?.code || "",
          promoId: promo?.id || "",
          promoVendorId: promo?.vendorId || "",
          discountAmount: String(discountCents),
          platformFeeCents: String(platformFeeCents),
        },
      };

      if (promo && discountCents > 0) {
        const coupon = await stripe.coupons.create({
          duration: "once",
          name: promo.code,
          amount_off: discountCents,
          currency: "usd",
          ...(scopedProductIds.length ? { applies_to: { products: scopedProductIds } } : {}),
        });
        sessionParams.discounts = [{ coupon: coupon.id }];
      }

      if (singleVendor?.stripeAccountId) {
        sessionParams.payment_intent_data = {
          application_fee_amount: platformFeeCents,
          transfer_data: {
            destination: singleVendor.stripeAccountId,
          },
          metadata: {
            checkoutType: "cart",
            cartId: cart?.id ?? "",
            userId,
            vendorId: singleVendor.id,
            promoCode: promo?.code || "",
            promoId: promo?.id || "",
            promoVendorId: promo?.vendorId || "",
            discountAmount: String(discountCents),
            platformFeeCents: String(platformFeeCents),
          },
        };
      }

      const session = await stripe.checkout.sessions.create(sessionParams);

      if (!session.url) {
        throw new Error("Stripe did not return a checkout URL.");
      }

      if (promo) {
        await prisma.promoCode.update({
          where: { id: promo.id },
          data: {
            usedCount: {
              increment: 1,
            },
          },
        });
      }

      return Response.redirect(session.url, 303);
    }

    if (!bundleId) {
      return Response.json(
        { ok: false, error: "Missing bundleId." },
        { status: 400 }
      );
    }

    const bundle = await prisma.bundle.findUnique({
      where: { id: bundleId },
      include: { vendor: true },
    });

    if (!bundle) {
      return Response.json(
        { ok: false, error: "Bundle not found." },
        { status: 404 }
      );
    }

    if (!bundle.published || !bundle.isActive) {
      return Response.json(
        { ok: false, error: "This outfit is currently unavailable." },
        { status: 400 }
      );
    }

    if (bundle.stock <= 0) {
      return Response.json(
        { ok: false, error: "This outfit is sold out." },
        { status: 400 }
      );
    }

    if (!bundle.vendor?.stripeAccountId) {
      return Response.json(
        { ok: false, error: "This vendor has not connected Stripe yet." },
        { status: 400 }
      );
    }

    const platformFeeCents = platformCommission(bundle.price);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: userEmail,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: bundle.price,
            product_data: {
              name: bundle.title,
              images:
                bundle.image && bundle.image.startsWith("http")
                  ? [bundle.image]
                  : [],
              metadata: {
                bundleId: bundle.id,
                vendorId: bundle.vendorId,
              },
            },
          },
        },
      ],
      payment_intent_data: {
        application_fee_amount: platformFeeCents,
        transfer_data: {
          destination: bundle.vendor.stripeAccountId,
        },
        metadata: {
          checkoutType: "single",
        userId,
          bundleId: bundle.id,
          vendorId: bundle.vendorId,
          platformFeeCents: String(platformFeeCents),
        },
      },
      metadata: {
        checkoutType: "single",
        userId,
        bundleId: bundle.id,
        vendorId: bundle.vendorId,
        platformFeeCents: String(platformFeeCents),
      },
      success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/bag`,
    });

    if (!session.url) {
      throw new Error("Stripe did not return a checkout URL.");
    }

    return Response.redirect(session.url, 303);
  } catch (error) {
    console.error("create-checkout-session GET error:", error);

    return Response.json(
      {
        ok: false,
        error: "Checkout failed.",
      },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  const bundleId = new URL(req.url).searchParams.get("bundleId");
  const path = bundleId ? `/outfits/${encodeURIComponent(bundleId)}` : "/bag";
  return Response.redirect(new URL(path, getBaseUrl()), 303);
}
