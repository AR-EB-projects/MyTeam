import http from "node:http";
import https from "node:https";
import webpush from "web-push";
import { describe, expect, it } from "vitest";
import { isLocalHost } from "./vitest.setup";

describe("test safety setup", () => {
  it("blocks fetch to external hosts", () => {
    expect(() => fetch("https://api.brevo.com/v3/smtp/email")).toThrow(/blocked in tests/);
    expect(() => fetch(new Request("https://graph.facebook.com/v26.0/me"))).toThrow(/graph\.facebook\.com/);
  });

  it("blocks http and https requests to external hosts", () => {
    expect(() => https.request("https://fcm.googleapis.com/fcm/send")).toThrow(/blocked in tests/);
    expect(() => https.request({ hostname: "api.cloudinary.com", path: "/" })).toThrow(/api\.cloudinary\.com/);
    expect(() => http.get({ host: "example.com" })).toThrow(/example\.com/);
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
