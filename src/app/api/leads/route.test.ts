import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
import { sendBrevoEmail } from "@/lib/email";
import { fireN8nWebhook } from "@/lib/n8nWebhook";

const request = () => new NextRequest("http://localhost/api/leads", {
  method: "POST",
  body: JSON.stringify({ club: "Synthetic", name: "Synthetic", email: "test@example.invalid", phone: "0888888888", kids: "1" }),
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("lead and webhook delivery", () => {
  it("blocks before configuration and does not call either provider", async () => {
    vi.stubEnv("APP_ENV", "ci");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: "INTEGRATION_DISABLED", success: false, emailSent: false, confirmationSent: false, contactSynced: false,
    });
    await expect(sendBrevoEmail("synthetic", {
      senderEmail: "sender@example.invalid", senderName: "Synthetic", toEmail: "recipient@example.invalid",
      subject: "Synthetic", htmlContent: "", textContent: "",
    })).rejects.toMatchObject({ code: "INTEGRATION_DISABLED" });
    expect(await fireN8nWebhook({})).toEqual({ suppressed: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops subsequent requests when policy changes after the first email", async () => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("BREVO_API_KEY", "synthetic");
    vi.stubEnv("BREVO_SENDER_EMAIL", "sender@example.invalid");
    vi.stubEnv("BREVO_NOTIFY_TO", "recipient@example.invalid");
    vi.stubEnv("BREVO_SYNC_CONTACTS", "true");
    vi.stubEnv("APP_BASE_URL", "http://localhost");
    const fetch = vi.fn(async () => {
      vi.stubEnv("APP_ENV", "ci");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const response = await POST(request());
    expect(await response.json()).toMatchObject({ emailSent: true, confirmationSent: false, contactSynced: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
