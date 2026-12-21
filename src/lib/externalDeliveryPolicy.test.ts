import { afterEach, describe, expect, it, vi } from "vitest";
import { deliveryAllowed, integrations, requireDelivery, IntegrationDisabledError } from "@/lib/externalDeliveryPolicy.server";

afterEach(() => vi.unstubAllEnvs());

describe("external delivery policy", () => {
  it.each([undefined, "", " ", "ci", "development", "test", "staging", "invalid", "Production", " production", "production ", " production "])(
    "denies all integrations with APP_ENV %s", value => {
      vi.stubEnv("APP_ENV", value);
      vi.stubEnv("PUSH_DELIVERY", "on");
      for (const integration of integrations) {
        expect(deliveryAllowed(integration)).toBe(false);
        expect(() => requireDelivery(integration)).toThrow(IntegrationDisabledError);
      }
    },
  );

  it.each([undefined, "", "off", "on", "staging-test", "invalid"])("permits production with PUSH_DELIVERY %s", value => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("PUSH_DELIVERY", value);
    for (const integration of integrations) expect(deliveryAllowed(integration)).toBe(true);
    // @ts-expect-error Invalid untyped input.
    expect(deliveryAllowed("unknown")).toBe(false);
    vi.stubEnv("APP_ENV", "ci");
    // @ts-expect-error Extra untyped arguments cannot override the policy.
    expect(deliveryAllowed("web-push", { APP_ENV: "production" })).toBe(false);
  });
});

it.each([undefined, "", " ", "ci", "development", "test", "staging", "invalid", "production", "Production", " production", "production ", " production "])(
  "keeps every integration independent of delivery flags and NODE_ENV for %s", value => {
    vi.stubEnv("APP_ENV", value);
    for (const nodeEnv of ["production", "development", "test"]) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      for (const flag of [undefined, "", "off", "on", "staging-test", "test", "invalid"]) {
        vi.stubEnv("PUSH_DELIVERY", flag);
        vi.stubEnv("BREVO_SYNC_CONTACTS", flag === "on" ? "true" : "false");
        vi.stubEnv("IRISPAY_ENABLED", flag === "on" ? "true" : "false");
        vi.stubEnv("PUSH_TEST_EXPIRES_AT", "2026-12-22T00:00:00Z");
        for (const integration of integrations) expect(deliveryAllowed(integration)).toBe(value === "production");
      }
    }
  },
);
