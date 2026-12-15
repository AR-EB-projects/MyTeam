import http from "node:http";
import https from "node:https";
import webpush from "web-push";
import { describe, expect, it, vi } from "vitest";
import { isLocalHost } from "./vitest.setup";

describe("test safety setup", () => {
  it("keeps the transport guards active with synthetic production settings", () => {
    try {
      vi.stubEnv("APP_ENV", "production");
      vi.stubEnv("IRISPAY_ENABLED", "true");
      vi.stubEnv("BREVO_API_KEY", "synthetic");
      vi.stubEnv("N8N_WEBHOOK_URL", "https://webhook.invalid");
      expect(() => fetch("https://payment.invalid")).toThrow(/blocked in tests/);
      expect(() => fetch(process.env.N8N_WEBHOOK_URL!)).toThrow(/blocked in tests/);
      expect(() => https.request("https://email.invalid")).toThrow(/blocked in tests/);
      expect(() => http.get("http://media.invalid")).toThrow(/blocked in tests/);
      expect(() => webpush.sendNotification({
        endpoint: "https://push.invalid", keys: { p256dh: "a", auth: "b" },
      })).toThrow(/push delivery is blocked/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("blocks fetch to external hosts", () => {
    expect(() => fetch("https://api.brevo.com/v3/smtp/email")).toThrow(/blocked in tests/);
    expect(() => fetch(new Request("https://graph.facebook.com/v26.0/me"))).toThrow(/graph\.facebook\.com/);
  });

  it("blocks http and https requests to external hosts", () => {
    expect(() => https.request("https://fcm.googleapis.com/fcm/send")).toThrow(/blocked in tests/);
    expect(() => https.request({ hostname: "api.cloudinary.com", path: "/" })).toThrow(/api\.cloudinary\.com/);
    expect(() => http.get({ host: "example.com" })).toThrow(/example\.com/);
  });

  it.each(["http", "https"])("checks %s URL overrides before dispatch", (protocol) => {
    const client = protocol === "https" ? https : http;
    const agent = Object.assign(new client.Agent(), {
      addRequest() { throw new Error("Reached the test agent"); },
    });
    const url = new URL(`${protocol}://localhost/`);
    const options = { hostname: "example.invalid", agent };
    expect(() => client.request(url, options)).toThrow(/blocked in tests/);
    expect(() => client.get(url.href, options)).toThrow(/blocked in tests/);
    expect(() => client.request(url, { agent })).toThrow(/Reached the test agent/);
  });

  it("stops fetch before following a redirect", async () => {
    const paths: string[] = [];
    const server = http.createServer((request, response) => {
      paths.push(request.url!);
      if (request.url === "/") response.writeHead(302, { Location: "/target" });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const url = `http://127.0.0.1:${address.port}/`;
      await expect(fetch(url)).rejects.toThrow();
      await expect(fetch(new Request(url), { redirect: "follow" })).rejects.toThrow();
      expect(paths).toEqual(["/", "/"]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("accepts local hosts", () => {
    expect(isLocalHost("localhost")).toBe(true);
    expect(isLocalHost("127.0.0.1")).toBe(true);
    expect(isLocalHost("127.0.0.1:3000")).toBe(true);
    expect(isLocalHost("::1")).toBe(true);
    expect(isLocalHost("myteam7.com")).toBe(false);
  });

  it("blocks real push delivery but keeps the other web-push functions", async () => {
    expect(() => webpush.sendNotification({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "a", auth: "b" } }, "x")).toThrow(/push delivery is blocked/);
    expect(typeof webpush.generateVAPIDKeys).toBe("function");
    expect(webpush.generateVAPIDKeys().publicKey.length).toBeGreaterThan(40);
  });
});
