"use server";

import { legacyOrder } from "@/lib/payout-balances";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

export async function markVendorPaid(formData: FormData) {
  await requireAdmin();
  const vendorId = String(formData.get("vendorId") || "");
  if (!vendorId) return;

  // Only legacy payments can be reconciled manually.
  await prisma.orderItem.updateMany({
    where: {
      vendorId,
      payoutStatus: "PENDING",
      order: legacyOrder,
    },
    data: {
      payoutStatus: "PAID",
      paidAt: new Date(),
    },
  });

  // Force UI to refresh
  revalidatePath("/admin/payouts");
  revalidatePath("/admin/metrics");

  // Bounce back so you SEE the update immediately
  redirect("/admin/payouts?marked=1");
}
