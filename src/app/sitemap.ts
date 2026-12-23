import type { MetadataRoute } from "next";
import { SITE_URL } from "./(site)/_site/siteUrl.server";

/** Public pages only. The app (admin, member profiles, API) is never listed. */
export const PUBLIC_PAGES: { path: string; priority: number; changeFrequency: "weekly" | "monthly" | "yearly" }[] = [
  { path: "/", priority: 1, changeFrequency: "weekly" },
  { path: "/funkcii", priority: 0.9, changeFrequency: "monthly" },
  { path: "/za-roditeli", priority: 0.8, changeFrequency: "monthly" },
  { path: "/ceni", priority: 0.8, changeFrequency: "monthly" },
  { path: "/vaprosi", priority: 0.7, changeFrequency: "monthly" },
  { path: "/zashto", priority: 0.6, changeFrequency: "yearly" },
  { path: "/privacy", priority: 0.2, changeFrequency: "yearly" },
  { path: "/terms", priority: 0.2, changeFrequency: "yearly" },
];

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.map((page) => ({ url: `${SITE_URL}${page.path === "/" ? "/" : page.path}`, changeFrequency: page.changeFrequency, priority: page.priority }));
}
