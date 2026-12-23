import "server-only";

/**
 * Public site address for page metadata, the sitemap, robots.txt and structured data.
 * Server only: it must never reach browser code (see docs/ci.md, "Site URL check").
 */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.APP_BASE_URL?.trim() || "").replace(/\/+$/, "");
