import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncBrevoContact } from "./brevoContacts";

const sync = () => syncBrevoContact("synthetic", "Test Club", "Test Person", "test@example.invalid", "0888888888", "1");
const duplicate = () => Response.json({ metadata: { duplicate_identifiers: ["SMS"] } }, { status: 400 });

beforeEach(() => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("BREVO_ATTR_PHONE", "PHONE_FIELD");
  vi.stubEnv("BREVO_LEAD_LIST_IDS", "1, 2");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("does not attempt contact sync outside production", async () => {
  vi.stubEnv("APP_ENV", "staging");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await sync()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("retains the phone attribute and list IDs on the duplicate SMS retry", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(duplicate()).mockResolvedValueOnce(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  expect(await sync()).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  const retry = JSON.parse(fetch.mock.calls[1][1].body);
  expect(retry).toMatchObject({ listIds: [1, 2], attributes: { FIRSTNAME: "Test Person", PHONE_FIELD: "0888888888" } });
  expect(retry.attributes).not.toHaveProperty("SMS");
});

it("checks again before retry when policy changes after the first response", async () => {
  const fetch = vi.fn(() => {
    vi.stubEnv("APP_ENV", "ci");
    return Promise.resolve(duplicate());
  });
  vi.stubGlobal("fetch", fetch);
  expect(await sync()).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
});

it("preserves the baseline failed retry and consumed-body rejection", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(duplicate()).mockResolvedValueOnce(new Response("synthetic rejection", { status: 400 }))
    .mockResolvedValueOnce(new Response("synthetic rejection", { status: 400 }));
  vi.stubGlobal("fetch", fetch);
  expect(await sync()).toBe(false);
  await expect(sync()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});
