import { requireDelivery, deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { v2 as cloudinary, type UploadApiOptions, type UploadResponseCallback } from "cloudinary";

let configured = false;

function configureCloudinary() {
  if (configured) return;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
  configured = true;
}

export function uploadCloudinaryStream(options: UploadApiOptions, callback: UploadResponseCallback) {
  requireDelivery("cloudinary");
  configureCloudinary();
  return cloudinary.uploader.upload_stream(options, callback);
}

export async function destroyCloudinaryImage(publicId: string, options: { resource_type: "image"; invalidate: boolean }) {
  if (!deliveryAllowed("cloudinary")) {
    console.info("[integrations] cloudinary cleanup suppressed");
    return { suppressed: true as const };
  }
  configureCloudinary();
  return cloudinary.uploader.destroy(publicId, options);
}
