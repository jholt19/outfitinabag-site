import { getAdmin } from "@/lib/admin";
import { isBundleUploadSource, previewImageUpload, isPreviewImageUpload } from "@/lib/image-upload";
import { NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";

if (!isPreviewImageUpload()) {
  cloudinary.config({
    cloudinary_url: process.env.CLOUDINARY_URL,
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

export async function POST(req: Request) {
  if (!(await getAdmin())) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  try {
    const body = await req.json();
    const imageUrl = String(body.imageUrl || "").trim();

    if (!isBundleUploadSource(imageUrl)) {
      return NextResponse.json(
        { error: isPreviewImageUpload()
          ? `Use the Preview fixture ${previewImageUpload.secure_url}`
          : "Expected an image in the configured Cloudinary account" },
        { status: 400 }
      );
    }

    const uploaded = isPreviewImageUpload()
      ? previewImageUpload
      : await cloudinary.uploader.upload(imageUrl, { folder: "outfitinabag/bundles" });

    return NextResponse.json({
      ok: true,
      secure_url: uploaded.secure_url,
      public_id: uploaded.public_id,
    });
  } catch (error) {
    console.error("Image upload failed:", error);
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
