import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import webpush from "web-push";

export interface PushResult {
  total: number | null;
  sent: number;
  failed: number;
  deactivated: number;
  deliveryDisabled?: true;
  suppressed?: number | null;
  deviceCountErrors?: number;
  knownTotal?: number;
  knownSuppressed?: number;
  historySaved?: number;
  historySkipped?: number;
  historyFailed?: number;
}

type HistoryCounts = Pick<PushResult, "historySaved" | "historySkipped" | "historyFailed">;
const localHistory = new WeakMap<PushResult, HistoryCounts>();

// Keep confirmed local outcomes available to server aggregate results. Production
// responses keep their original fields, including when a later scope is denied.
export function withPushHistory<T extends PushResult>(result: T, history: HistoryCounts): T {
  localHistory.set(result, history);
  if (result.deliveryDisabled) Object.assign(result, history);
  return result;
}

export function pushHistoryCounts(result: PushResult): Required<HistoryCounts> {
  const local = localHistory.get(result);
  return {
    historySaved: result.historySaved ?? local?.historySaved ?? 0,
    historySkipped: result.historySkipped ?? local?.historySkipped ?? 0,
    historyFailed: result.historyFailed ?? local?.historyFailed ?? 0,
  };
}

export const emptyPushResult = (): PushResult => ({ total: 0, sent: 0, failed: 0, deactivated: 0 });

export function suppressedPushResult(total: number | null, history: HistoryCounts = {}) {
  const result: PushResult = {
    total, sent: 0, failed: 0, deactivated: 0,
    suppressed: total, deliveryDisabled: true, deviceCountErrors: total === null ? 1 : 0,
    historySaved: 0, historySkipped: 0, historyFailed: 0, ...history,
  };
  console.info("[integrations] web-push suppressed", { suppressed: total, deviceCountErrors: result.deviceCountErrors });
  return result;
}

export async function countSuppressedPush(count: () => Promise<number>, history: HistoryCounts = {}) {
  try {
    return suppressedPushResult(await count(), history);
  } catch {
    return suppressedPushResult(null, history);
  }
}

// Check the current decision at the SDK boundary, for each device.
export async function dispatchPush(subscription: webpush.PushSubscription, body: string): Promise<boolean> {
  if (!deliveryAllowed("web-push")) return false;
  await webpush.sendNotification(subscription, body);
  return true;
}

export function completePushResult(result: PushResult, suppressed: number, history: HistoryCounts = {}): PushResult {
  if (suppressed === 0 && deliveryAllowed("web-push")) return withPushHistory(result, history);
  console.info("[integrations] web-push suppressed", { suppressed });
  return { ...result, suppressed, deliveryDisabled: true, deviceCountErrors: 0, historySaved: 0, historySkipped: 0, historyFailed: 0, ...history };
}

export function summarizePushResults(results: PushResult[], disabled = !deliveryAllowed("web-push")): PushResult {
  const sum = emptyPushResult();
  let knownTotal = 0;
  let knownSuppressed = 0;
  let deviceCountErrors = 0;
  let historySaved = 0;
  let historySkipped = 0;
  let historyFailed = 0;
  for (const result of results) {
    disabled ||= result.deliveryDisabled === true;
    knownTotal += result.knownTotal ?? result.total ?? 0;
    knownSuppressed += result.knownSuppressed ?? result.suppressed ?? 0;
    deviceCountErrors += result.deviceCountErrors ?? 0;
    const history = pushHistoryCounts(result);
    historySaved += history.historySaved;
    historySkipped += history.historySkipped;
    historyFailed += history.historyFailed;
    sum.sent += result.sent;
    sum.failed += result.failed;
    sum.deactivated += result.deactivated;
  }
  sum.total = deviceCountErrors ? null : knownTotal;
  if (!disabled) return withPushHistory(sum, { historySaved, historySkipped, historyFailed });
  return {
    ...sum, deliveryDisabled: true, suppressed: deviceCountErrors ? null : knownSuppressed,
    deviceCountErrors, historySaved, historySkipped, historyFailed,
    ...(deviceCountErrors ? { knownTotal, knownSuppressed } : {}),
  };
}
