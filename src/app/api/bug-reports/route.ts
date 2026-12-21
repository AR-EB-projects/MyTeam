import { disabledErrorResponse } from "@/lib/externalDeliveryPolicy.server";
import { after, NextRequest, NextResponse } from "next/server";
import { publishBugReportChanged } from "@/lib/bugReportEvents";
import { notifyPlatformAdminsOfBugReport } from "@/lib/bugReportPush";
import { verifyAdminToken } from "@/lib/adminAuth";
import {
  BugReportError,
  createBugReport,
  parseBugReportForm,
  type BugReportReporterContext,
} from "@/lib/bugReports";
import { prisma } from "@/lib/db";
import { hasTrustedOrigin } from "@/lib/requestOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CardPlayer = { id: string; fullName: string; clubId: string; clubName: string | null };

async function findCardPlayer(cardCode: string): Promise<CardPlayer | null> {
  const code = cardCode.trim().toUpperCase();
  if (!code || code.length > 64) return null;
  const card = await prisma.card.findFirst({
    where: { cardCode: code, isActive: true },
    select: {
      player: {
        select: { id: true, fullName: true, clubId: true, club: { select: { name: true } } },
      },
    },
  });
  if (!card?.player) return null;
  const { id, fullName, clubId, club } = card.player;
  return { id, fullName, clubId, clubName: club?.name ?? null };
}

async function resolvePlayer(cardCode: string): Promise<BugReportReporterContext | null> {
  const player = await findCardPlayer(cardCode);
  if (!player) return null;
  return {
    reporterType: "player",
    reporterUserId: null,
    playerId: player.id,
    playerName: player.fullName,
    clubId: player.clubId,
    clubName: player.clubName,
    coachGroupId: null,
    coachGroupName: null,
  };
}

function uuidOrNull(value: FormDataEntryValue | null) {
  const text = typeof value === "string" ? value.trim() : "";
  return UUID_PATTERN.test(text) ? text : null;
}

/**
 * The club, group, and player only tell which page the report came from.
 * They do not grant access. Keep only values that exist and belong together.
 */
async function resolveStaff(request: NextRequest, form: FormData): Promise<BugReportReporterContext | null> {
  const token = request.cookies.get("admin_session")?.value;
  const session = token ? await verifyAdminToken(token) : null;
  if (!session) return null;

  const cardCode = form.get("cardCode");
  const player = typeof cardCode === "string" && cardCode.trim() ? await findCardPlayer(cardCode) : null;

  let clubId: string | null = player?.clubId ?? null;
  let clubName: string | null = player?.clubName ?? null;
  if (!player) {
    const requestedClubId = uuidOrNull(form.get("clubId"));
    const club = requestedClubId
      ? await prisma.club.findUnique({ where: { id: requestedClubId }, select: { id: true, name: true } })
      : null;
    clubId = club?.id ?? null;
    clubName = club?.name ?? null;
  }

  const requestedGroupId = uuidOrNull(form.get("coachGroupId"));
  const group = requestedGroupId && clubId
    ? await prisma.coachGroup.findFirst({ where: { id: requestedGroupId, clubId }, select: { id: true, name: true } })
    : null;

  return {
    reporterType: session.roles.includes("admin") ? "admin" : "coach",
    reporterUserId: session.sub ?? null,
    playerId: player?.id ?? null,
    playerName: player?.fullName ?? null,
    clubId,
    clubName,
    coachGroupId: group?.id ?? null,
    coachGroupName: group?.name ?? null,
  };
}

export async function POST(request: NextRequest) {
  if (!hasTrustedOrigin(request, true)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Невалидна заявка." }, { status: 400 });
  }

  const source = form.get("source");
  if (source !== "player" && source !== "staff") {
    return NextResponse.json({ error: "Невалидна заявка." }, { status: 400 });
  }

  try {
    const reporter =
      source === "player"
        ? await resolvePlayer(String(form.get("cardCode") ?? ""))
        : await resolveStaff(request, form);
    if (!reporter) {
      return NextResponse.json({ error: "Нямате достъп." }, { status: 401 });
    }

    const input = parseBugReportForm(form, source);
    const report = await createBugReport(reporter, input, request.headers.get("user-agent"));
    publishBugReportChanged("created", report.id);
    // Send the push after the response, so a slow push service does not delay the reporter.
    after(() => notifyPlatformAdminsOfBugReport(reporter, input, report.id));
    return NextResponse.json({ id: report.id }, { status: 201 });
  } catch (error) {
    const disabled = disabledErrorResponse(error);
    if (disabled) return disabled;
    if (error instanceof BugReportError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Bug report create error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Сигналът не беше изпратен. Опитайте отново." }, { status: 500 });
  }
}
