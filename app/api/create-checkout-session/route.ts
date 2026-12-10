import { auth, currentUser } from "@clerk/nextjs/server";
import type Stripe from "stripe";
import { CheckoutUnavailable, createHeldSession, reserveCheckout } from "@/lib/checkout-holds";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { reconcileCheckout } from "@/lib/reconcile-checkout";
import { shippingEncryptionReady } from "@/lib/shipping-address";

export const runtime = "nodejs";

function baseUrl() {
  return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");
}

export async function POST(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const stripe = checkoutSandbox();
  const countries = (process.env.MARKETPLACE_SHIPPING_COUNTRIES ?? "")
    .split(",").map((country) => country.trim().toUpperCase()).filter(Boolean);
  const shippingRates = (process.env.MARKETPLACE_STRIPE_SHIPPING_RATES ?? "")
    .split(",").map((rate) => rate.trim()).filter(Boolean);
  if (shippingRates.length > 5 || shippingRates.some((rate) => !/^shr_[a-zA-Z0-9]+$/.test(rate))) {
    return Response.json({ error: "Sandbox shipping is unavailable." }, { status: 503 });
  }
  if (!stripe || !shippingEncryptionReady() || !countries.length || countries.some((country) => !/^[A-Z]{2}$/.test(country))) {
    return Response.json({ error: "Sandbox checkout is unavailable." }, { status: 503 });
  }

  const { userId } = await auth();
  if (!userId) return Response.redirect(`${baseUrl()}/account`, 303);

  try {
    const form = await req.formData();
    const bundleId = form.get("cart") === "true" ? null : String(form.get("bundleId") ?? "");
    if (bundleId === "") return Response.json({ error: "Choose an outfit first." }, { status: 400 });
    const user = await currentUser();
    const input = {
      userId, bundleId,
      promoCode: String(form.get("promo") ?? "").trim().toUpperCase(),
      email: user?.primaryEmailAddress?.emailAddress,
      baseUrl: baseUrl(),
      shippingRates,
      countries: countries as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[],
    };
    let hold = await reserveCheckout(input);
    if (hold.expiresAt <= new Date() && await reconcileCheckout(stripe, hold.id) === "released") {
      hold = await reserveCheckout(input);
    }
    const session = await createHeldSession(stripe, hold);
    if (session.status === "complete") {
      return Response.redirect(`${baseUrl()}/success?session_id=${encodeURIComponent(session.id)}`, 303);
    }
    if (session.status !== "open" || !session.url) {
      return Response.redirect(`${baseUrl()}/bag?cartError=expired`, 303);
    }
    return Response.redirect(session.url, 303);
  } catch (error) {
    if (error instanceof CheckoutUnavailable) {
      return Response.redirect(`${baseUrl()}/bag?cartError=reservation`, 303);
    }
    console.error("Sandbox checkout could not be started");
    return Response.json({ error: "Checkout failed. Please retry shortly." }, { status: 503 });
  }
}

export async function GET() {
  return Response.redirect(`${baseUrl()}/bag`, 303);
}
