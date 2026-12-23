import { getAdmin } from "@/lib/admin";
import { shippingEncryptionReady } from "@/lib/shipping-address";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getAdmin())) return Response.json({ error: "Forbidden" }, { status: 403 });
  const key = process.env.STRIPE_SECRET_KEY || "";

  let stripeMode = "unknown";

  if (key.startsWith("sk_live_")) {
    stripeMode = "live";
  }

  if (key.startsWith("sk_test_")) {
    stripeMode = "test";
  }

  return Response.json({
    stripeMode,
    keyPresent: Boolean(key),
    ...(process.env.VERCEL_ENV === "preview" && {
      previewShippingKeyVerified: shippingEncryptionReady(),
    }),
    vercelEnvironment: process.env.VERCEL_ENV || null,
    deploymentUrl: process.env.VERCEL_URL || null,
  });
}