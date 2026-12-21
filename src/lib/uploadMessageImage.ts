import { requireDelivery } from "@/lib/externalDeliveryPolicy.server";
import sharp from "sharp";
import { randomUUID } from "crypto";
import { uploadCloudinaryStream } from "@/lib/cloudinary";

/** Resize an attached image and store it under the given Cloudinary folder. */
export async function uploadMessageImage(
  file: File,
  folder: "messages" | "bug-reports" = "messages",
): Promise<{ imageUrl: string; imagePublicId: string }> {
  requireDelivery("cloudinary");
  const image = await sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer();
  return new Promise((resolve, reject) => {
    const stream = uploadCloudinaryStream(
      { public_id: `${folder}/${randomUUID()}`, resource_type: "image" },
      (error, result) => {
        if (error || !result) return reject(error ?? new Error("Image upload failed"));
        resolve({ imageUrl: result.secure_url, imagePublicId: result.public_id });
      },
    );
    stream.end(image);
  });
}
