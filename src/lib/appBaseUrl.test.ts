import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resolveAppBaseUrl } from "./appBaseUrl";

const request = new NextRequest("https://staging.myteam7.com/api/leads", { method: "POST" });

describe("resolveAppBaseUrl", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses APP_BASE_URL when it is set, as production does", () => {
    vi.stubEnv("APP_BASE_URL", "https://myteam7.com");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://other.example");
    expect(resolveAppBaseUrl(request)).toBe("https://myteam7.com");
  });

  it("removes trailing slashes", () => {
    vi.stubEnv("APP_BASE_URL", " https://myteam7.com/ ");
    expect(resolveAppBaseUrl(request)).toBe("https://myteam7.com");
  });

  it("never falls back to the build-time NEXT_PUBLIC_SITE_URL", () => {
    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://myteam7.com");
    expect(resolveAppBaseUrl(request)).toBe("https://staging.myteam7.com");
  });

  it("uses the request origin when APP_BASE_URL is missing", () => {
    vi.stubEnv("APP_BASE_URL", undefined);
    expect(resolveAppBaseUrl(request)).toBe("https://staging.myteam7.com");
  });
});
