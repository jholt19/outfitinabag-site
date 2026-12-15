"use server";

import { ownedVendor } from "@/lib/authorization";

import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function submitBundleForReview(formData: FormData) {
  const bundleId = String(formData.get("bundleId") || "");
  const { userId } = await auth();
  if (!userId) throw new Error("Sign in required.");

  if (!bundleId) return;

  await prisma.bundle.updateMany({
    where: { id: bundleId, vendor: ownedVendor(userId) },
    data: { submittedForReview: true },
  });

  revalidatePath("/vendor/dashboard");
  revalidatePath("/admin/bundles");
}
