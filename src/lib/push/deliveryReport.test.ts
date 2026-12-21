import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { logDeliveryReport, reportedMode } from "./deliveryReport";
import { subscriptionKeyId } from "./subscriptionKeyId";

// P-256 generator point. No production key or device data.
const key = "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU";
const now = Date.parse("2026-02-25T10:00:00Z");
const staging = { APP_ENV: "staging", PUSH_DELIVERY: "staging-test", PUSH_TEST_EXPIRES_AT: "2026-02-26T10:00:00Z" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("report-only push policy", () => {
  it.each([
    ["production", undefined, "on"],
    ["production", "off", "off"],
    ["production", "staging-test", "on"],
    ["production", "invalid", "on"],
    ["staging", undefined, "off"],
    ["staging", "off", "off"],
    ["staging", "on", "off"],
    ["staging", "staging-test", "staging-test"],
    ["development", "staging-test", "off"],
    ["test", "on", "off"],
    ["unknown", "on", "off"],
    [undefined, "on", "off"],
  ])("reports %s with %s as %s", (APP_ENV, PUSH_DELIVERY, expected) => {
    expect(reportedMode({ ...staging, NODE_ENV: "production", APP_ENV, PUSH_DELIVERY }, now)).toBe(expected);
  });

  it.each([undefined, "", "invalid", "2026-02-29T10:00:00Z", "2026-02-26T10:00:00",
    "2026-02-25T09:59:59Z", "2026-02-25T10:00:00Z", "2026-03-04T10:00:00.001Z"])(
    "reports off for expiry %s", (PUSH_TEST_EXPIRES_AT) => {
      expect(reportedMode({ ...staging, PUSH_TEST_EXPIRES_AT }, now)).toBe("off");
    },
  );

  it("accepts exactly seven days and stops at expiry", () => {
    const env = { ...staging, PUSH_TEST_EXPIRES_AT: "2026-03-04T10:00:00.000Z" };
    expect(reportedMode(env, now)).toBe("staging-test");
    expect(reportedMode(env, Date.parse(env.PUSH_TEST_EXPIRES_AT))).toBe("off");
  });

  it("reports the loaded Node server settings with a timestamp and no values", async () => {
    vi.useFakeTimers().setSystemTime(now);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(info).not.toHaveBeenCalled();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("PUSH_DELIVERY", undefined);
    vi.stubEnv("APP_BASE_URL", "https://myteam7.com");
    vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.invalid");
    vi.stubEnv("VAPID_PRIVATE_KEY", "synthetic");
    vi.stubEnv("VAPID_PUBLIC_KEY", key);
    await register();
    expect(info.mock.calls[0]).toEqual([
      "2026-02-25T10:00:00.000Z [push] delivery mode: on (report only) production=true deliveryUnset=true baseUrlMatches=true vapidPresent=true effectiveAllowed=true",
    ]);
    expect(info.mock.calls[1][2].decisions["web-push"]).toBe(true);
  });

  it("reports a configuration problem without logging input", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("APP_ENV", "ci");
    logDeliveryReport({ APP_ENV: "production", PUSH_DELIVERY: "private-value", APP_BASE_URL: "invalid" }, new Date(now));
    expect(info.mock.calls).toEqual([[
      "2026-02-25T10:00:00.000Z [push] delivery mode: on (report only) production=true deliveryUnset=false baseUrlMatches=false vapidPresent=false effectiveAllowed=false",
    ]]);
    expect(error.mock.calls).toEqual([["2026-02-25T10:00:00.000Z [push] unexpected production delivery setting (report only)"]]);
  });
});

describe("subscription key ID", () => {
  it("hashes the decoded public point and keeps the first 128 bits", () => {
    expect(subscriptionKeyId(key)).toBe("698bea63dc44a344663ff1429aea1084");
    expect(subscriptionKeyId(" " + key + "= ")).toBe(subscriptionKeyId(key));
  });

  it.each(["", "invalid", "A".repeat(87), "B" + "A".repeat(86)])("stores null for unusable key %s", value => {
    expect(subscriptionKeyId(value)).toBeNull();
  });
});
