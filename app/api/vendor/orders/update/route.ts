import { ownedVendor } from "@/lib/authorization";
import { marketplaceEmailSender, marketplaceSiteOrigin } from "@/lib/preview-isolation";
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { reservedRecipient } from "@/lib/recipient-policy";
import { Resend } from "resend";

import { prisma } from "@/lib/prisma";

const VALID_STATUSES = [
  "PENDING",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
];

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    return null;
  }

  return new Resend(apiKey);
}

function trackingLink(carrier?: string | null, tracking?: string | null) {
  if (!carrier || !tracking) return null;

  const c = carrier.toUpperCase();

  if (c.includes("UPS")) {
    return `https://www.ups.com/track?tracknum=${tracking}`;
  }

  if (c.includes("USPS")) {
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${tracking}`;
  }

  if (c.includes("FEDEX")) {
    return `https://www.fedex.com/fedextrack/?tracknumbers=${tracking}`;
  }

  return null;
}

function reviewLink(vendorId?: string | null) {
  const siteUrl =
    marketplaceSiteOrigin("https://www.outfitinabag.com");

  if (!vendorId) return siteUrl;

  return `${siteUrl}/vendors/${vendorId}`;
}

export async function POST(req: Request) {
  try {

    const { userId } = await auth();

    if (!userId) {
      return NextResponse.redirect(new URL("/sign-in", req.url));
    }

    const vendor = await prisma.vendor.findFirst({
      where: ownedVendor(userId),
    });

    if (!vendor) {
      return NextResponse.redirect(new URL("/vendor/claim", req.url));
    }

    const formData = await req.formData();

    const orderItemId = String(formData.get("orderItemId") || "");

    const fulfillmentStatus = String(
      formData.get("fulfillmentStatus") || "PENDING"
    ).toUpperCase();

    const trackingNumber = String(formData.get("trackingNumber") || "").trim();

    const trackingCarrier = String(formData.get("trackingCarrier") || "").trim();


    if (!VALID_STATUSES.includes(fulfillmentStatus)) {
      return NextResponse.redirect(
        new URL("/vendor/orders?error=invalid-status", req.url)
      );
    }

    const existingItem = await prisma.orderItem.findFirst({
      where: {
        id: orderItemId,
        vendorId: vendor.id,
      },
      include: {
        order: true,
        vendor: true,
      },
    });

    if (!existingItem) {
      return NextResponse.redirect(
        new URL("/vendor/orders?error=not-found", req.url)
      );
    }


    const updatedItem = await prisma.orderItem.update({
      where: {
        id: existingItem.id,
      },
      data: {
        fulfillmentStatus,
        trackingNumber: trackingNumber.length > 0 ? trackingNumber : null,
        trackingCarrier: trackingCarrier.length > 0 ? trackingCarrier : null,
      },
      include: {
        order: true,
        vendor: true,
      },
    });


    const shouldEmailCustomer =
      Boolean(updatedItem.order?.email) &&
      (fulfillmentStatus === "SHIPPED" || fulfillmentStatus === "DELIVERED");


    const resend = getResendClient();

    if (shouldEmailCustomer && resend && !reservedRecipient(updatedItem.order.email!)) {
      const trackUrl = trackingLink(
        updatedItem.trackingCarrier,
        updatedItem.trackingNumber
      );

      const vendorReviewUrl = reviewLink(updatedItem.vendor?.id);


      const deliveredReviewBlock =
        fulfillmentStatus === "DELIVERED"
          ? `
            <hr style="border:none;border-top:1px solid #eee;margin:24px 0;" />
            <h2 style="margin:0 0 8px;">How was your experience?</h2>
            <p>Help other shoppers by leaving a quick review for ${
              updatedItem.vendor?.name || "this vendor"
            }.</p>
            <p>
              <a href="${vendorReviewUrl}" style="display:inline-block;background:#000;color:#fff;padding:12px 18px;border-radius:999px;text-decoration:none;font-weight:bold;">
                Leave a Review
              </a>
            </p>
          `
          : "";

      const result = await resend.emails.send({
        from: marketplaceEmailSender("OutfitInABag <onboarding@resend.dev>"),
        to: updatedItem.order.email!,
        subject:
          fulfillmentStatus === "DELIVERED"
            ? "Your OutfitInABag order was delivered"
            : "Your OutfitInABag order has shipped",
        html: `
          <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
            <h1 style="margin:0 0 16px;">Order Update</h1>
            <p>Your item has been updated:</p>
            <p><strong>${updatedItem.title}</strong></p>
            <p>Status: <strong>${fulfillmentStatus}</strong></p>
            ${
              updatedItem.trackingCarrier
                ? `<p>Carrier: <strong>${updatedItem.trackingCarrier}</strong></p>`
                : ""
            }
            ${
              updatedItem.trackingNumber
                ? `<p>Tracking Number: <strong>${updatedItem.trackingNumber}</strong></p>`
                : ""
            }
            ${
              trackUrl
                ? `<p><a href="${trackUrl}" style="display:inline-block;background:#000;color:#fff;padding:12px 18px;border-radius:999px;text-decoration:none;font-weight:bold;">Track Package</a></p>`
                : ""
            }
            ${deliveredReviewBlock}
            <p>Thank you for shopping with OutfitInABag.</p>
          </div>
        `,
      });
      if (result.error) console.error("Shipment email provider rejected the message", result.error.name);
    }

    return NextResponse.redirect(
      new URL("/vendor/orders?success=updated", req.url)
    );
  } catch (error) {
    console.error("[SHIPMENT_EMAIL] error", error);

    return NextResponse.redirect(
      new URL("/vendor/orders?error=server-error", req.url)
    );
  }
}