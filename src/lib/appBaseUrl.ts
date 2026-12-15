import type { NextRequest } from "next/server";

/**
 * Public base URL for links that the server writes, for example in emails.
 * It reads APP_BASE_URL at runtime. It does not use NEXT_PUBLIC_SITE_URL,
 * because Next.js puts that value into the build. One build runs on staging
 * and production, so a build-time URL can point to the wrong environment.
 */
export function resolveAppBaseUrl(request: NextRequest): string {
  const configured = process.env.APP_BASE_URL?.trim();
  return (configured || request.nextUrl.origin).replace(/\/+$/, "");
}
