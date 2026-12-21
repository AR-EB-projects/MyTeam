import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: {} } }));
import { sanitizeBugReportPageUrl } from "./bugReports";

describe("bug report page address", () => {
  it("hides the member card code", () => {
    expect(sanitizeBugReportPageUrl("/member/ABC123")).toBe("/member/[cardCode]");
    expect(sanitizeBugReportPageUrl("/member/ABC123/receipt?x=1")).toBe("/member/[cardCode]/receipt");
  });

  it("keeps admin paths with their query", () => {
    expect(sanitizeBugReportPageUrl("/admin/members?clubId=1&coachGroupId=2")).toBe("/admin/members?clubId=1&coachGroupId=2");
  });

  it("rejects addresses on other sites", () => {
    expect(sanitizeBugReportPageUrl("https://evil.example/x")).toBeNull();
    expect(sanitizeBugReportPageUrl("//evil.example/x")).toBeNull();
    expect(sanitizeBugReportPageUrl("")).toBeNull();
  });

  it("limits the length", () => {
    expect(sanitizeBugReportPageUrl(`/admin/${"a".repeat(800)}`)?.length).toBe(500);
  });
});
