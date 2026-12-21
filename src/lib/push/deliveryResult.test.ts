import { afterEach, expect, it, vi } from "vitest";
import { summarizePushResults } from "./deliveryResult";

afterEach(() => vi.unstubAllEnvs());

it("preserves known counts when an aggregate has an unknown scope", () => {
  vi.stubEnv("APP_ENV", "ci");
  expect(summarizePushResults([
    { total: 2, sent: 0, failed: 0, deactivated: 0, suppressed: 2, deliveryDisabled: true, deviceCountErrors: 0, historySaved: 1 },
    { total: null, sent: 0, failed: 0, deactivated: 0, suppressed: null, deliveryDisabled: true, deviceCountErrors: 1, historyFailed: 1 },
  ])).toEqual({
    total: null, sent: 0, failed: 0, deactivated: 0, suppressed: null, deliveryDisabled: true, deviceCountErrors: 1,
    knownTotal: 2, knownSuppressed: 2, historySaved: 1, historySkipped: 0, historyFailed: 1,
  });
});

it("retains confirmed production inbox writes if a later scope is suppressed", async () => {
  const { completePushResult } = await import("./deliveryResult");
  vi.stubEnv("APP_ENV", "production");
  const delivered = completePushResult({ total: 1, sent: 1, failed: 0, deactivated: 0 }, 0, { historySaved: 1 });
  expect(delivered).toEqual({ total: 1, sent: 1, failed: 0, deactivated: 0 });
  vi.stubEnv("APP_ENV", "ci");
  expect(summarizePushResults([delivered, {
    total: 2, sent: 0, failed: 0, deactivated: 0, suppressed: 2, deliveryDisabled: true, historySaved: 1,
  }])).toMatchObject({ total: 3, sent: 1, suppressed: 2, historySaved: 2, deliveryDisabled: true });
});
