"use server";

import { legacyOrder } from "@/lib/payout-balances";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function markVendorPaidForOrder(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId") || "");
  const vendorId = String(formData.get("vendorId") || "");

  if (!orderId || !vendorId) {
    throw new Error("Missing orderId or vendorId");
  }

  const changed = await prisma.orderItem.updateMany({
    where: {
      orderId,
      vendorId,
      payoutStatus: "PENDING",
      order: legacyOrder,
    },
    data: {
      payoutStatus: "PAID",
      paidAt: new Date(),
    },
  });

  if (!changed.count) return;

  const remainingPendingItems = await prisma.orderItem.count({
    where: {
      orderId,
      payoutStatus: "PENDING",
    },
  });

  await prisma.order.update({
    where: {
      id: orderId,
    },
    data: {
      payoutStatus: remainingPendingItems === 0 ? "PAID" : "PARTIAL",
    },
  });

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/payouts");
  revalidatePath(`/vendor/orders?vendorId=${vendorId}`);
  revalidatePath(`/vendor/dashboard?vendorId=${vendorId}`);
}