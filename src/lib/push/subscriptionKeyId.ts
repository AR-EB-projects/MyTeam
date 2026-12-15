import { createHash, ECDH } from "node:crypto";

// Record the server key at row creation. This cannot prove which device
// registered the endpoint. Never refresh it on an update or reactivation.
export function subscriptionKeyId(publicKey = process.env.VAPID_PUBLIC_KEY): string | null {
  const value = publicKey?.trim();
  if (!value || !/^[A-Za-z0-9_-]{87}=?$/.test(value)) return null;

  const bytes = Buffer.from(value, "base64url");
  if (bytes[0] !== 4 || bytes.toString("base64url") !== value.replace(/=$/, "")) return null;
  try {
    ECDH.convertKey(bytes, "prime256v1");
  } catch {
    // Invalid configuration must not interrupt a subscription save.
    return null;
  }
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}
