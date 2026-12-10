import { auth } from "@clerk/nextjs/server";
import { ownedVendor } from "@/lib/authorization";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { refreshConnectCapabilities } from "@/lib/connect-capabilities";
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
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  try {
    if (req.headers.get("sec-fetch-site") === "cross-site") {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    const stripe = checkoutSandbox();
    if (!stripe) return Response.json({ error: "Sandbox onboarding is unavailable." }, { status: 503 });

    const url = new URL(req.url);
    const vendorId = url.searchParams.get("vendorId");

    if (!vendorId) {
      return Response.json(
        { error: "Missing vendorId in URL." },
        { status: 400 }
      );
    }

    const vendor = await prisma.vendor.findFirst({
      where: ownedVendor(userId, vendorId),
    });

    if (!vendor) {
      return Response.json({ error: "Vendor not found." }, { status: 404 });
    }

    if (vendor.status.toLowerCase() !== "approved") {
      return Response.json({ error: "Vendor approval required." }, { status: 403 });
    }

    let stripeAccountId = vendor.stripeAccountId;
    if (!stripeAccountId) {
      const country = process.env.MARKETPLACE_CONNECT_COUNTRY?.trim().toUpperCase();
      if (!country || !/^[A-Z]{2}$/.test(country)) {
        return Response.json({ error: "Sandbox Connect country is not configured." }, { status: 503 });
      }
      const now = new Date();
      await prisma.vendor.updateMany({
        where: { id: vendor.id, stripeAccountId: null, stripeOnboardingStartedAt: null },
        data: { stripeOnboardingStartedAt: now },
      });
      const current = await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } });
      stripeAccountId = current.stripeAccountId;
      if (!stripeAccountId) {
        if (!current.stripeOnboardingStartedAt ||
            now.getTime() - current.stripeOnboardingStartedAt.getTime() >= 20 * 60 * 60_000) {
          return Response.json({ error: "An earlier onboarding attempt needs administrator review." }, { status: 409 });
        }
        const account = await stripe.accounts.create({
          type: "express",
          country,
          capabilities: { transfers: { requested: true } },
          metadata: { vendorId: vendor.id },
        }, { idempotencyKey: `vendor-connect:${vendor.id}` });
        await prisma.vendor.updateMany({
          where: { id: vendor.id, stripeAccountId: null },
          data: { stripeAccountId: account.id },
        });
        stripeAccountId = (await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).stripeAccountId;
      }
    }
    if (!stripeAccountId) throw new Error("Account could not be attached.");
    await refreshConnectCapabilities(stripe, stripeAccountId);

    const baseUrl = getBaseUrl();

    const accountLink = await stripe.accountLinks.create({
      account: stripeAccountId,
      refresh_url: `${baseUrl}/vendor/connect?vendorId=${vendor.id}`,
      return_url: `${baseUrl}/vendor/dashboard?vendorId=${vendor.id}&stripe=connected`,
      type: "account_onboarding",
    });

    return Response.redirect(accountLink.url, 303);
  } catch {
    console.error("Stripe Connect onboarding failed");

    return Response.json(
      {
        error: "Failed to create Stripe Connect account.",
      },
      { status: 500 }
    );
  }
}