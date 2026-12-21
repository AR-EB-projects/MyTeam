import { requireDelivery, IntegrationDisabledError } from "@/lib/externalDeliveryPolicy.server";
import type { BugReportKind, BugReportReporter, BugReportTopic, Prisma } from "@prisma/client";
import { destroyCloudinaryImage } from "@/lib/cloudinary";
import { prisma } from "@/lib/db";
import { uploadMessageImage } from "@/lib/uploadMessageImage";
import {
  BUG_REPORT_DESCRIPTION_MAX,
  BUG_REPORT_DESCRIPTION_MIN,
  BUG_REPORT_HOURLY_LIMIT,
  BUG_REPORT_IMAGE_TYPES,
  BUG_REPORT_MAX_IMAGE_BYTES,
  BUG_REPORT_MAX_IMAGES,
  BUG_REPORT_TOPICS,
  type BugReportAudience,
} from "@/lib/bugReportOptions";

export * from "@/lib/bugReportOptions";

export class BugReportError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export type BugReportInput = {
  kind: BugReportKind;
  topic: BugReportTopic | null;
  description: string;
  viewport: string | null;
  pageUrl: string | null;
  images: File[];
};

function text(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value : "";
}

/**
 * Keep only a same-site path. Replace the member card code, because the code
 * gives access to the member page.
 */
export function sanitizeBugReportPageUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(raw, "http://local");
  } catch {
    return null;
  }
  if (url.pathname.startsWith("/member/")) {
    const rest = url.pathname.split("/").slice(3).join("/");
    return `/member/[cardCode]${rest ? `/${rest}` : ""}`.slice(0, 500);
  }
  return `${url.pathname}${url.search}`.slice(0, 500);
}

export function parseBugReportForm(form: FormData, audience: BugReportAudience): BugReportInput {
  const kindValue = text(form.get("kind")) || "problem";
  if (kindValue !== "problem" && kindValue !== "suggestion") {
    throw new BugReportError("Невалиден вид на сигнала.", 400);
  }

  const topicValue = text(form.get("topic"));
  const allowedTopics: string[] = BUG_REPORT_TOPICS[audience];
  if (topicValue && !allowedTopics.includes(topicValue)) {
    throw new BugReportError("Невалидна тема.", 400);
  }

  const description = text(form.get("description")).trim();
  if (description.length < BUG_REPORT_DESCRIPTION_MIN) {
    throw new BugReportError(`Опишете проблема с поне ${BUG_REPORT_DESCRIPTION_MIN} символа.`, 400);
  }
  if (description.length > BUG_REPORT_DESCRIPTION_MAX) {
    throw new BugReportError(`Описанието може да е до ${BUG_REPORT_DESCRIPTION_MAX} символа.`, 400);
  }

  const viewportValue = text(form.get("viewport")).trim();
  const viewport = /^\d{2,5}x\d{2,5}$/.test(viewportValue) ? viewportValue : null;

  const images = form.getAll("images");
  if (images.length > BUG_REPORT_MAX_IMAGES) {
    throw new BugReportError(`Можете да прикачите до ${BUG_REPORT_MAX_IMAGES} снимки.`, 400);
  }
  for (const image of images) {
    if (
      !(image instanceof File) ||
      !(BUG_REPORT_IMAGE_TYPES as readonly string[]).includes(image.type) ||
      image.size === 0 ||
      image.size > BUG_REPORT_MAX_IMAGE_BYTES
    ) {
      throw new BugReportError("Изберете JPG, PNG или WebP снимки до 9 MB.", 400);
    }
  }

  return {
    kind: kindValue,
    topic: (topicValue || null) as BugReportTopic | null,
    description,
    viewport,
    pageUrl: sanitizeBugReportPageUrl(text(form.get("pageUrl"))),
    images: images as File[],
  };
}

export type BugReportReporterContext = {
  reporterType: BugReportReporter;
  reporterUserId: string | null;
  playerId: string | null;
  playerName: string | null;
  clubId: string | null;
  clubName: string | null;
  coachGroupId: string | null;
  coachGroupName: string | null;
};

async function deleteUploadedImages(publicIds: string[]) {
  for (const publicId of publicIds) {
    try {
      await destroyCloudinaryImage(publicId, { resource_type: "image", invalidate: true });
    } catch (error) {
      console.error("Bug report image cleanup failed:", error instanceof Error ? error.message : "unknown error");
    }
  }
}

/**
 * Which earlier reports count for the hourly limit. `null` means no limit.
 * - Player: the reports of the same player.
 * - Coach: all coaches use one shared login, so the limit counts each club page or group page
 *   on its own. Otherwise 5 reports from all clubs together stop every coach.
 * - Platform admin: no limit. Admins also add reports for clubs from the admin page.
 */
export function bugReportRateLimitScope(reporter: BugReportReporterContext): Prisma.BugReportWhereInput | null {
  if (reporter.reporterType === "admin") return null;
  if (reporter.reporterType === "player") return { reporterType: "player", playerId: reporter.playerId };
  return {
    reporterType: "coach",
    reporterUserId: reporter.reporterUserId,
    clubId: reporter.clubId,
    coachGroupId: reporter.coachGroupId,
  };
}

/** One lock key for each limit scope, so parallel reports of the same reporter wait for each other. */
function bugReportRateLimitKey(reporter: BugReportReporterContext) {
  if (reporter.reporterType === "player") return `bug-report-limit:player:${reporter.playerId ?? ""}`;
  return `bug-report-limit:coach:${reporter.reporterUserId ?? ""}:${reporter.clubId ?? ""}:${reporter.coachGroupId ?? ""}`;
}

const RATE_LIMIT_ERROR = "Изпратихте много сигнали за кратко време. Опитайте отново след час.";

/** Save a report and its images. Remove uploaded images if the report is not saved. */
export async function createBugReport(
  reporter: BugReportReporterContext,
  input: BugReportInput,
  userAgent: string | null,
) {
  const limitScope = bugReportRateLimitScope(reporter);
  const recentWhere = () => ({ createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) }, ...limitScope });
  // A fast check before the upload, so a reporter over the limit does not upload images.
  if (limitScope && (await prisma.bugReport.count({ where: recentWhere() })) >= BUG_REPORT_HOURLY_LIMIT) {
    throw new BugReportError(RATE_LIMIT_ERROR, 429);
  }

  if (input.images.length) requireDelivery("cloudinary");
  const uploaded: { imageUrl: string; imagePublicId: string }[] = [];
  try {
    // Upload one at a time. There are at most three files.
    for (const image of input.images) {
      uploaded.push(await uploadMessageImage(image, "bug-reports"));
    }
  } catch (error) {
    await deleteUploadedImages(uploaded.map((image) => image.imagePublicId));
    if (error instanceof IntegrationDisabledError) throw error;
    throw new BugReportError("Неуспешно качване на снимката. Проверете файла и опитайте отново.", 400);
  }

  const data = {
    ...reporter,
    kind: input.kind,
    topic: input.topic,
    description: input.description,
    pageUrl: input.pageUrl,
    viewport: input.viewport,
    userAgent: userAgent ? userAgent.slice(0, 500) : null,
    images: {
      create: uploaded.map((image, position) => ({ ...image, position })),
    },
  };

  try {
    if (!limitScope) return await prisma.bugReport.create({ data, select: { id: true } });
    // Parallel reports passed the fast check together. The lock makes them count and save one at a time,
    // so the limit holds. The transaction has no network calls: the images are already uploaded.
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${bugReportRateLimitKey(reporter)}, 0))`;
      if ((await tx.bugReport.count({ where: recentWhere() })) >= BUG_REPORT_HOURLY_LIMIT) {
        throw new BugReportError(RATE_LIMIT_ERROR, 429);
      }
      return tx.bugReport.create({ data, select: { id: true } });
    });
  } catch (error) {
    await deleteUploadedImages(uploaded.map((image) => image.imagePublicId));
    throw error;
  }
}
