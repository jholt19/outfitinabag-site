import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { refreshConnectCapabilities } from "@/lib/connect-capabilities";
import { prisma } from "@/lib/prisma";

export async function POST(req: Request) {
  const stripe = checkoutSandbox();
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!stripe || !secret) return Response.json({ error: "Sandbox webhook unavailable" }, { status: 503 });
  const signature = req.headers.get("stripe-signature");
  if (!signature) return Response.json({ error: "Missing signature" }, { status: 400 });

  let event;
  try {
    event = stripe.webhooks.constructEvent(await req.text(), signature, secret);
  } catch {
    return Response.json({ error: "Invalid signature" }, { status: 400 });
  }
  if (event.livemode) return Response.json({ error: "Sandbox events only" }, { status: 400 });

  if (event.type === "account.updated" || event.type === "capability.updated") {
    const accountId = event.type === "account.updated" ? event.data.object.id
      : typeof event.data.object.account === "string" ? event.data.object.account : event.data.object.account.id;
    if (event.account && event.account !== accountId) return Response.json({ error: "Invalid account" }, { status: 400 });
    try {
      if (await prisma.vendor.findUnique({ where: { stripeAccountId: accountId }, select: { id: true } })) {
        await refreshConnectCapabilities(stripe, accountId);
      }
    } catch {
      return Response.json({ error: "Capability sync failed" }, { status: 503 });
    }
  }
  return Response.json({ received: true });
}
