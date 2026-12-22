import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://site.example.invalid/";
});

import sitemap from "../../sitemap";
import robots from "../../robots";
import { GET as llms } from "../../llms.txt/route";
import { FAQ, FEATURES } from "./content";
import { SITE_URL } from "./siteUrl.server";
import { breadcrumbs, pageMeta, siteGraph } from "./seo";

describe("public website SEO", () => {
  it("reads the site address from the configuration, without a trailing slash", () => {
    expect(SITE_URL).toBe("https://site.example.invalid");
  });

  it("gives every page its own canonical address and sharing picture", () => {
    const meta = pageMeta({ title: "T", description: "D", path: "/ceni" });
    expect(meta.alternates?.canonical).toBe(`${SITE_URL}/ceni`);
    expect(meta.openGraph?.url).toBe(`${SITE_URL}/ceni`);
    expect(JSON.stringify(meta.openGraph?.images)).toContain("/site/og.png");
  });

  it("lists only public pages in the sitemap, with absolute addresses", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(urls).toContain(`${SITE_URL}/`);
    expect(urls).toContain(`${SITE_URL}/za-roditeli`);
    expect(urls.every((url) => url.startsWith(SITE_URL))).toBe(true);
    expect(urls.some((url) => /\/(admin|member|api)\b/.test(url))).toBe(false);
  });

  it("keeps the app and children's profiles out of search engines", () => {
    const rules = robots().rules;
    const rule = Array.isArray(rules) ? rules[0] : rules;
    expect(rule.disallow).toEqual(expect.arrayContaining(["/admin/", "/member/", "/api/"]));
    expect(robots().sitemap).toBe(`${SITE_URL}/sitemap.xml`);
  });

  it("describes the company and the website for search engines", () => {
    const types = siteGraph["@graph"].map((node) => node["@type"]);
    expect(types).toEqual(["Organization", "WebSite"]);
    expect(breadcrumbs([{ name: "Цени", path: "/ceni" }]).itemListElement[1]).toMatchObject({ position: 2, name: "Цени", item: `${SITE_URL}/ceni` });
  });

  it("serves a plain-text summary for AI assistants from the same texts", async () => {
    const response = llms();
    expect(response.headers.get("content-type")).toContain("text/plain");
    const text = await response.text();
    expect(text.startsWith("# MyTeam7")).toBe(true);
    for (const feature of FEATURES) expect(text).toContain(feature.title);
    for (const item of FAQ) expect(text).toContain(item.q);
  });

  it("does not promise things the product does not have", () => {
    const all = JSON.stringify({ FEATURES, FAQ });
    expect(all).not.toMatch(/QR|100%|гарантира/);
  });
});
