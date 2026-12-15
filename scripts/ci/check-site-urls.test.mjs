import { describe, expect, it } from "vitest";
import { buildProblems, sourceProblems } from "./check-site-urls.mjs";

describe("site URL check", () => {
  it("allows NEXT_PUBLIC_SITE_URL only in the metadata files", () => {
    const text = "const url = process.env.NEXT_PUBLIC_SITE_URL;";
    expect(sourceProblems([{ path: "src/app/layout.tsx", text }, { path: "src/app/sitemap.ts", text }])).toEqual([]);
    expect(sourceProblems([{ path: "src/app/api/leads/route.ts", text }])).toEqual([
      "src/app/api/leads/route.ts reads NEXT_PUBLIC_SITE_URL. Use a runtime value such as APP_BASE_URL.",
    ]);
    expect(sourceProblems([{ path: "src/lib/x.ts", text: 'const u = process.env["NEXT_PUBLIC_API"];' }])).toHaveLength(1);
    // A comment that names the variable is not a read.
    expect(sourceProblems([{ path: "src/lib/x.ts", text: "// Do not use NEXT_PUBLIC_SITE_URL here." }])).toEqual([]);
  });

  it("refuses fixed production URLs but allows email addresses and tests", () => {
    expect(sourceProblems([{ path: "src/lib/x.ts", text: 'fetch("https://myteam7.com/api/x")' }])).toHaveLength(1);
    expect(sourceProblems([{ path: "src/lib/x.ts", text: 'const u = "//www.myteam7.com/";' }])).toHaveLength(1);
    expect(sourceProblems([{ path: "src/app/page.tsx", text: '<a href="mailto:office@myteam7.com">' }])).toEqual([]);
    expect(sourceProblems([{ path: "src/lib/x.test.ts", text: 'vi.stubEnv("APP_BASE_URL", "https://myteam7.com")' }])).toEqual([]);
  });

  it("refuses the production URL in browser code", () => {
    expect(buildProblems([
      { path: ".next/static/chunks/a.js", text: 'fetch("https://myteam7.com/api")' },
      { path: ".next/static/chunks/b.js", text: '"mailto:office@myteam7.com"' },
    ])).toEqual([".next/static/chunks/a.js (browser code) contains the production URL."]);
  });
});
