"use server";

import { ownedVendor } from "@/lib/authorization";

import { auth } from "@clerk/nextjs/server";
import { BundleTier, Occasion } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";

export async function vendorCreateBundle(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Sign in required.");
  const vendor = await prisma.vendor.findUnique({ where: ownedVendor(userId) });
  if (!vendor) throw new Error("Vendor account required.");
  const vendorId = vendor.id;
  const title = String(formData.get("title") || "").trim();
  const occasion = Object.values(Occasion).find((value) => value === String(formData.get("occasion") || "FORMAL").trim());
  const description = String(formData.get("description") || "").trim();
  const price = Number(formData.get("price") || 0);
  const retailValueRaw = String(formData.get("retailValue") || "").trim();
  const retailValue = retailValueRaw ? Number(retailValueRaw) : null;
  const tierRaw = String(formData.get("tier") || "").trim();
  const tier = Object.values(BundleTier).find((value) => value === tierRaw) ?? null;
  const imageRaw = String(formData.get("image") || "").trim();
  const image = imageRaw ? imageRaw : null;

  if (!vendorId || !title || !description || !occasion || (tierRaw && !tier) || !Number.isFinite(price) || price <= 0) {
    throw new Error("Missing required fields");
  }

  await prisma.bundle.create({
    data: {
      vendorId,
      title,
      occasion,
      description,
      price: Math.round(price),
      retailValue: retailValue && Number.isFinite(retailValue) ? Math.round(retailValue) : null,
      tier,
      image,
      isActive: true,
      published: false,
      isFeatured: false,
    },
  });

  redirect("/vendor/dashboard");
}
