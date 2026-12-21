import { afterEach, expect, it, vi } from "vitest";
import { getGoogleServiceAccountToken } from "./googleAuth";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("blocks Google before signing or sending a token request", async () => {
  vi.stubEnv("APP_ENV", "ci");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(getGoogleServiceAccountToken()).rejects.toMatchObject({ code: "INTEGRATION_DISABLED" });
  expect(fetch).not.toHaveBeenCalled();
});
