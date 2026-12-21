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

it("signs a read-only service-account assertion and exchanges it with a mock", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { decodeJwt } = await import("jose");
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "synthetic@example.invalid");
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", String(key));
  const fetch = vi.fn(async (_input: string, init: RequestInit) => {
    const params = new URLSearchParams(String(init.body));
    const claims = decodeJwt(params.get("assertion")!);
    expect(claims.scope).toBe("https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets.readonly");
    return Response.json({ access_token: "synthetic" });
  });
  vi.stubGlobal("fetch", fetch);
  expect(await getGoogleServiceAccountToken()).toBe("synthetic");
  expect(fetch).toHaveBeenCalledOnce();
});
