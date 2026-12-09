const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export function isSupportedImage(file: File) {
  return file.size > 0 && file.size <= MAX_IMAGE_BYTES && IMAGE_TYPES.has(file.type);
}

export function isOwnedCloudinaryImage(input: string, cloudName?: string) {
  if (!cloudName) return false;
  try {
    const url = new URL(input);
    return url.origin === "https://res.cloudinary.com" &&
      !url.username && !url.password &&
      url.pathname.startsWith(`/${cloudName}/image/upload/`) &&
      !/%(?:2e|2f|5c)/i.test(url.pathname);
  } catch {
    return false;
  }
}
