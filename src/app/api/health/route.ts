import { NextResponse } from "next/server";
import { isApplicationHealthy } from "@/lib/healthCheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Public endpoint for deploy checks and monitoring. It returns only the status:
// no versions, configuration, database details or errors.
export async function GET() {
  // DRILL ONLY - DO NOT MERGE. Staging must report a failure and switch back.
  const drill = process.env.APP_ENV === "staging";
  const healthy = !drill && (await isApplicationHealthy());
  return NextResponse.json(
    { status: healthy ? "ok" : "unavailable" },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
