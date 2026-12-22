export const pushDisabledMessage = "Push известията са изключени в тази среда. Известие не е изпратено.";

export class PushDeliveryDisabledError extends Error {
  constructor() {
    super(pushDisabledMessage);
  }
}

export function throwIfPushDisabled(body: { code?: unknown } | null) {
  if (body?.code === "INTEGRATION_DISABLED") throw new PushDeliveryDisabledError();
}

export function hasExplicitFailure(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const { success, ok, error, code } = body as Record<string, unknown>;
  return success === false || ok === false ||
    (typeof error === "string" && error.length > 0) || typeof code === "string";
}

export type DeliveryDisplayResult = {
  success?: boolean;
  deliveryDisabled?: boolean;
  total?: number | null;
  sent?: number;
  failed?: number;
  deactivated?: number;
  suppressed?: number | null;
  knownTotal?: number;
  knownSuppressed?: number;
  deviceCountErrors?: number;
  historySaved?: number;
  historySkipped?: number;
  historyFailed?: number;
  senderHistory?: string;
  localFailedMembers?: number;
  localFailedGroups?: number;
  historySavedClubs?: number;
};

export function describeBlockedDelivery(result: DeliveryDisplayResult) {
  const saved = result.historySaved ?? 0;
  const skipped = result.historySkipped ?? 0;
  const failed = result.historyFailed ?? 0;
  const saves = saved > 0
    ? (skipped || failed ? "Част от известията са запазени в приложението." : "Известието е запазено в приложението.")
    : "Няма запазени известия.";
  const devices = result.total === null
    ? `Устройства: неизвестен общ брой. Установени: ${result.knownTotal ?? 0}. Потиснати: ${result.knownSuppressed ?? 0}.`
    : `Устройства: ${result.total ?? 0}. Потиснати: ${result.suppressed ?? 0}.`;
  const sender = result.senderHistory ? ` История на подателя: ${({ saved: "запазена", skipped: "пропусната", failed: "грешка" } as Record<string, string>)[result.senderHistory] ?? "неизвестна"}.` : "";
  return `${saves} Външното изпращане е изключено в тази среда. Запазени: ${saved}. Пропуснати: ${skipped}. Грешки при запазване: ${failed}. ${devices} Изпратени: ${result.sent ?? 0}. Грешки при изпращане: ${result.failed ?? 0}. Грешки при броене: ${result.deviceCountErrors ?? 0}.${sender}`;
}

export const unknownDeliveryMessage = "Резултатът за известията е неизвестен.";

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

const blockedOnlyFields = [
  "suppressed", "knownTotal", "knownSuppressed", "deviceCountErrors",
  "historySaved", "historySkipped", "historyFailed", "senderHistory",
  "localFailedMembers", "localFailedGroups", "historySavedClubs",
] as const;

export function hasUnmarkedDeliveryFields(result: unknown, allowHistorySaved = false) {
  if (result === null || typeof result !== "object") return false;
  return (result as DeliveryDisplayResult).deliveryDisabled !== true && blockedOnlyFields.some(field =>
    (!allowHistorySaved || field !== "historySaved") && field in result,
  );
}

export function hasDeliverySummary(result: unknown, success?: unknown): result is DeliveryDisplayResult {
  if (success === false || !result || typeof result !== "object") return false;
  const summary = result as DeliveryDisplayResult;
  const { total, sent, failed, suppressed, deliveryDisabled } = summary;
  if (summary.success === false || !isCount(sent) || !isCount(failed)) return false;
  if (deliveryDisabled !== true) {
    return (deliveryDisabled === undefined || deliveryDisabled === false) &&
      !hasUnmarkedDeliveryFields(summary) && isCount(total) && total === sent + failed;
  }
  if (!isCount(summary.historySaved) || !isCount(summary.historySkipped) ||
      !isCount(summary.historyFailed) || !isCount(summary.deviceCountErrors)) return false;
  if (total === null) {
    if (suppressed !== null) return false;
    if (summary.knownTotal === undefined && summary.knownSuppressed === undefined) return true;
    return isCount(summary.knownTotal) && isCount(summary.knownSuppressed) &&
      summary.knownTotal === sent + failed + summary.knownSuppressed;
  }
  return isCount(total) && isCount(suppressed) && total === sent + failed + suppressed;
}


export function hasConsistentDeliveryDetails(summary: DeliveryDisplayResult, results: unknown): boolean {
  if (results === undefined) return true;
  if (!Array.isArray(results)) return false;
  if (!results.every(result => {
    if (!result || typeof result !== "object" || Array.isArray(result) || hasExplicitFailure(result)) return false;
    if (!summary.deliveryDisabled) return hasDeliverySummary(result) && !result.deliveryDisabled;
    if (result.deliveryDisabled) return hasDeliverySummary(result);
    // A blocked aggregate can include earlier unblocked results with inbox counts.
    const { historySaved, historySkipped, historyFailed, ...delivery } = result;
    return hasDeliverySummary(delivery) &&
      [historySaved, historySkipped, historyFailed].every(count => count === undefined || isCount(count));
  })) return false;

  if (results.reduce((sum, result) => sum + result.sent, 0) !== summary.sent ||
      results.reduce((sum, result) => sum + result.failed, 0) !== summary.failed) return false;
  const deactivated = results.reduce((sum, result) => sum + (result.deactivated ?? 0), 0);
  if (summary.deactivated !== undefined && deactivated > summary.deactivated) return false;
  if (!summary.deliveryDisabled) return true;
  for (const field of ["historySaved", "historyFailed"] as const) {
    const known = results.reduce((sum, result) => sum + (result[field] ?? 0), 0);
    const total = summary[field] ?? 0;
    if (known > total || (results.every(result => result[field] !== undefined) && known !== total)) return false;
  }
  for (const field of ["historySkipped", "deviceCountErrors"] as const) {
    if (results.reduce((sum, result) => sum + (result[field] ?? 0), 0) > (summary[field] ?? 0)) return false;
  }
  const knownSuppressed = results.reduce((sum, result) => sum + (result.knownSuppressed ?? result.suppressed ?? 0), 0);
  const suppressed = summary.knownSuppressed ?? summary.suppressed;
  if (typeof suppressed === "number" && knownSuppressed > suppressed) return false;
  const knownTotal = results.reduce((sum, result) => sum + (result.knownTotal ?? result.total ?? 0), 0);
  const total = summary.knownTotal ?? summary.total;
  if (typeof total === "number" && knownTotal > total) return false;
  return true;
}

export type ScheduleSaveResult = { success?: boolean; trainingDates?: unknown; error?: string; warning?: string; deliveryDisabled?: boolean; notifications?: DeliveryDisplayResult | null };

export function parseScheduleSaveResult(value: unknown): ScheduleSaveResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as ScheduleSaveResult;
}

export function scheduleDeliveryUnknown(result: ScheduleSaveResult | null) {
  const notifications = result?.notifications;
  return notifications != null && (typeof notifications !== "object" || Array.isArray(notifications) ||
    notifications.success === false || hasUnmarkedDeliveryFields(notifications, true));
}

export function scheduleDeliveryBlocked(result: ScheduleSaveResult | null, deliveryDisabled: boolean) {
  return deliveryDisabled !== false || result?.deliveryDisabled === true || result?.notifications?.deliveryDisabled === true ||
    scheduleDeliveryUnknown(result);
}

export function scheduleSaveMessage(result: ScheduleSaveResult | null, deliveryDisabled: boolean, original: string) {
  let message = original;
  if (scheduleDeliveryUnknown(result)) {
    message = `Графикът е запазен. ${unknownDeliveryMessage}`;
  } else if (scheduleDeliveryBlocked(result, deliveryDisabled)) {
    if (!result) return "Графикът е запазен. Резултатът за известията е неизвестен.";
    message = result.notifications ? `Графикът е запазен. ${describeBlockedDelivery(result.notifications)}` : "Графикът е запазен.";
  }
  return result?.warning ? `${message} Внимание: ${result.warning}` : message;
}

export function subscriptionSaveMessage(result: { warning?: string; notification?: DeliveryDisplayResult }, deliveryDisabled: boolean) {
  if (result.notification != null && (typeof result.notification !== "object" || Array.isArray(result.notification) ||
      result.notification.success === false || hasUnmarkedDeliveryFields(result.notification))) {
    return `Промяната е запазена. ${unknownDeliveryMessage}${result.warning ? " " + result.warning : ""}`;
  }
  if (deliveryDisabled !== false || result.notification?.deliveryDisabled) {
    if (!result.notification) return result.warning ? `Заявката е обработена. ${result.warning}` : "Заявката е обработена.";
    const prefix = result.notification.historySaved ? "Промяната е запазена. " : "";
    return `${prefix}${describeBlockedDelivery(result.notification)}${result.warning ? " " + result.warning : ""}`;
  }
  return result.warning ?? "Промяната е запазена.";
}
