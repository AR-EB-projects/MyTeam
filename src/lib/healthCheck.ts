import { prisma } from "@/lib/db";

// The public health endpoint runs one small query. It keeps the result for a
// short time and shares one query between parallel requests, so many requests
// cannot use up the Prisma connection pool.
export const HEALTH_CACHE_MS = 5_000;
export const HEALTH_DATABASE_TIMEOUT_MS = 2_000;

let lastResult: { healthy: boolean; checkedAt: number } | null = null;
let pendingCheck: Promise<boolean> | null = null;

async function databaseResponds(timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    await Promise.race([prisma.$queryRaw`SELECT 1`, timeout]);
    return true;
  } catch (error) {
    // Log only a short reason. Never return error details to the client.
    const code = (error as { code?: unknown } | null)?.code;
    const reason = error instanceof Error && error.message === "timeout" ? "timeout" : typeof code === "string" ? code : "error";
    console.error(`[health] database check failed: ${reason}`);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function isApplicationHealthy(now = Date.now()): Promise<boolean> {
  if (lastResult && now - lastResult.checkedAt < HEALTH_CACHE_MS) return lastResult.healthy;
  if (!pendingCheck) {
    pendingCheck = databaseResponds(HEALTH_DATABASE_TIMEOUT_MS)
      .then((healthy) => {
        lastResult = { healthy, checkedAt: Date.now() };
        return healthy;
      })
      .finally(() => {
        pendingCheck = null;
      });
  }
  return pendingCheck;
}

export function resetHealthCheckForTests() {
  lastResult = null;
  pendingCheck = null;
}
