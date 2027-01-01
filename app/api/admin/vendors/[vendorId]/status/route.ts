import { setVendorStatus } from "@/lib/vendor-notifications";
import { NextResponse } from "next/server";
import { sendDueNotices } from "@/lib/fulfillment-notices";


import { requireAdmin } from "@/lib/admin";

type RouteContext = {
  params: Promise<{
    vendorId: string;
  }>;
};

const VALID_STATUSES = ["approved", "pending", "rejected"];

export async function POST(req: Request, { params }: RouteContext) {
  await requireAdmin();

  const { vendorId } = await params;

  const formData = await req.formData();
  const status = String(formData.get("status") || "").toLowerCase();

  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.redirect(
      new URL("/admin/vendors?error=invalid-status", req.url)
    );
  }

  const key = await setVendorStatus(vendorId, status);
  if (key) {
    // The decision is already committed. A failed send remains in the outbox.
    await sendDueNotices(new Date(), key).catch(() => console.error("Vendor notification pending"));
  }

  return NextResponse.redirect(
    new URL("/admin/vendors?success=status-updated", req.url), 303
  );
}
