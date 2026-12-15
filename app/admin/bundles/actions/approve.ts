"use server";

import { approvedVendorStatus } from "@/lib/authorization";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function approveBundle(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("bundleId") || "");
  if (!id) return;

  await prisma.bundle.updateMany({
    where: { id, vendor: { status: approvedVendorStatus } },
    data: {
      submittedForReview: false,
      published: true,
    },
  });

  revalidatePath("/admin/bundles");
  revalidatePath("/");
  revalidatePath("/bag");
}
