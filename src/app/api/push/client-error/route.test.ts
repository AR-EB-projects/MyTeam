import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

function post(body: unknown) {
  return POST(new NextRequest("http://localhost/api/push/client-error", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile",
      "x-forwarded-for": "203.0.113.5",
    },
  }));
}

describe("push client diagnostics", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a lost subscription without the card code or the IP address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await post({
      phase: "lost-subscription",
      cardCode: "SECRET1",
      errorName: "permission-default",
      errorMessage: "not-restored",
      diagnostics: { notificationPermission: "default", permissionApiState: "prompt" },
    });

    expect(response.status).toBe(202);
    expect(warn).toHaveBeenCalledWith("Push subscription lost diagnostic:", expect.objectContaining({
      reason: "permission-default",
      restored: false,
      notificationPermission: "default",
      permissionApiState: "prompt",
      device: "Chrome on Android",
    }));
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain("SECRET1");
    expect(logged).not.toContain("203.0.113.5");
  });

  it("rejects an unknown lost-subscription reason", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await post({ phase: "lost-subscription", errorName: "anything" });

    expect(response.status).toBe(400);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps logging subscribe errors as before", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post({ phase: "subscribe", errorName: "AbortError", errorMessage: "failed" });

    expect(response.status).toBe(202);
    expect(error).toHaveBeenCalledWith("Push client setup diagnostic:", expect.objectContaining({
      phase: "subscribe",
      errorName: "AbortError",
    }));
  });
});
