import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));

import { GET } from "./route";
import { HEALTH_CACHE_MS, HEALTH_DATABASE_TIMEOUT_MS, isApplicationHealthy, resetHealthCheckForTests } from "@/lib/healthCheck";

describe("GET /api/health", () => {
  beforeEach(() => {
    resetHealthCheckForTests();
    mocks.queryRaw.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns 200 with only the status when the database responds", async () => {
    mocks.queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("returns 503 without error details when the database fails", async () => {
    mocks.queryRaw.mockRejectedValue(Object.assign(new Error("Can't reach database server at db.internal:5432 password=secret"), { code: "P1001" }));
    const response = await GET();
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ status: "unavailable" });
    expect(text).not.toMatch(/db\.internal|secret|P1001/);
    expect(console.error).toHaveBeenCalledWith("[health] database check failed: P1001");
  });

  it("returns 503 when the database does not answer in time", async () => {
    vi.useFakeTimers();
    mocks.queryRaw.mockReturnValue(new Promise(() => undefined));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(HEALTH_DATABASE_TIMEOUT_MS);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(console.error).toHaveBeenCalledWith("[health] database check failed: timeout");
  });

  it.each(["resolve", "reject"] as const)("limits a stall to one query until late %s", async (outcome) => {
    vi.useFakeTimers();
    let finish!: () => void;
    mocks.queryRaw.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === "resolve" ? resolve([]) : reject(new Error("late failure"));
    })).mockResolvedValue([]);
    const first = GET();
    await vi.advanceTimersByTimeAsync(HEALTH_DATABASE_TIMEOUT_MS);
    expect((await first).status).toBe(503);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(HEALTH_CACHE_MS + 1);
      const responses = await Promise.all([GET(), GET()]);
      expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
      expect(responses.map((response) => response.status)).toEqual([503, 503]);
    }
    finish();
    await vi.advanceTimersByTimeAsync(HEALTH_CACHE_MS + 1);
    expect((await GET()).status).toBe(200);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
  });

  it("shares one database query between parallel and repeated requests", async () => {
    mocks.queryRaw.mockResolvedValue([]);
    await Promise.all([GET(), GET(), GET()]);
    await GET();
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
  });

  it("checks the database again after the cache time", async () => {
    mocks.queryRaw.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("down"));
    expect(await isApplicationHealthy()).toBe(true);
    expect(await isApplicationHealthy(Date.now() + HEALTH_CACHE_MS + 1)).toBe(false);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
  });
});
