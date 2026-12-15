"use server";

import { requireAdmin } from "@/lib/admin";
import { isBundleUploadSource, previewImageUpload, isPreviewImageUpload } from "@/lib/image-upload";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { v2 as cloudinary } from "cloudinary";

if (!isPreviewImageUpload()) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME!,
    api_key: process.env.CLOUDINARY_API_KEY!,
    api_secret: process.env.CLOUDINARY_API_SECRET!,
  });
}

export async function uploadCloudinaryImage(formData: FormData) {
  await requireAdmin();
  const bundleId = String(formData.get("bundleId") || "");
  const imageUrl = String(formData.get("imageUrl") || "").trim();

  try {
    if (!bundleId) throw new Error("Missing bundle ID");
    if (!isBundleUploadSource(imageUrl)) throw new Error("Missing image URL");

    const uploaded = isPreviewImageUpload()
      ? previewImageUpload
      : await cloudinary.uploader.upload(imageUrl, { folder: "outfitinabag/bundles" });

    await prisma.bundle.update({
      where: { id: bundleId },
      data: {
        image: uploaded.secure_url,
      },
    });

    revalidatePath("/admin/bundles");
  } catch (error) {
    console.error("Cloudinary bundle upload failed:", error);
    redirect("/admin/bundles?upload=failed");
  }

  redirect("/admin/bundles?upload=success");
}