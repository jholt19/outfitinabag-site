import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ownedVendor } from "@/lib/authorization";
import { isSupportedImage, previewImageUpload, isPreviewImageUpload } from "@/lib/image-upload";
import { auth } from "@clerk/nextjs/server";
import { v2 as cloudinary } from "cloudinary";

if (!isPreviewImageUpload()) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

export async function POST(req: Request) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      );
    }

    const vendor = await prisma.vendor.findFirst({
      where: ownedVendor(userId),
      select: { id: true },
    });
    if (!vendor) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const formData = await req.formData();

    const file = formData.get("file");

    if (!file || !(file instanceof File) || !isSupportedImage(file)) {
      return NextResponse.json(
        { error: "Choose a JPEG, PNG, WebP, or AVIF image no larger than 5 MB" },
        { status: 400 }
      );
    }

    if (isPreviewImageUpload()) {
      return NextResponse.json({ url: previewImageUpload.secure_url });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    const uploadResult = await new Promise<{ secure_url: string }>(
      (resolve, reject) => {
        cloudinary.uploader
          .upload_stream(
            {
              folder: "outfitinabag/vendor-profiles",
              resource_type: "image",
            },
            (error, result) => {
              if (error || !result) {
                reject(error);
                return;
              }

              resolve({
                secure_url: result.secure_url,
              });
            }
          )
          .end(buffer);
      }
    );

    return NextResponse.json({
      url: uploadResult.secure_url,
    });
  } catch (error) {
    console.error("[VENDOR_PROFILE_UPLOAD_ERROR]", error);

    return NextResponse.json(
      { error: "Upload failed" },
      { status: 500 }
    );
  }
}