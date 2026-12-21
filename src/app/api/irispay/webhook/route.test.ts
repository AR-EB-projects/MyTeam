import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";

const finalize = vi.hoisted(() => vi.fn());
vi.mock("@/lib/irispayFinalize", () => ({ verifyAndApplyIrisPayment: finalize }));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it.each([GET, POST])("refuses callbacks before secret lookup or finalization", async handler => {
  vi.stubEnv("APP_ENV", "ci");
  vi.stubEnv("IRISPAY_WEBHOOK_SECRET", undefined);
  const result = await handler(new NextRequest("http://localhost/api/irispay/webhook"));
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({ code: "INTEGRATION_DISABLED" });
  expect(finalize).not.toHaveBeenCalled();
});
