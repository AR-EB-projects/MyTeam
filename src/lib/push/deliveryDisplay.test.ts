import { expect, it } from "vitest";
import { describeBlockedDelivery, hasConsistentDeliveryDetails, hasDeliverySummary, hasUnmarkedDeliveryFields, parseScheduleSaveResult, scheduleDeliveryBlocked, scheduleSaveMessage, subscriptionSaveMessage, type DeliveryDisplayResult } from "./deliveryDisplay";

it("keeps no-notice subscription success neutral", () => {
  expect(subscriptionSaveMessage({}, true)).toBe("Заявката е обработена.");
  expect(subscriptionSaveMessage({}, false)).toBe("Промяната е запазена.");
});

it("reports unknown notice outcome for an unreadable blocked schedule response", () => {
  expect(scheduleSaveMessage(parseScheduleSaveResult(null), true, "legacy")).toBe("Графикът е запазен. Резултатът за известията е неизвестен.");
  expect(scheduleSaveMessage(parseScheduleSaveResult(null), false, "legacy")).toBe("legacy");
  expect(scheduleSaveMessage({ notifications: null }, true, "legacy")).toBe("Графикът е запазен.");
});

it("distinguishes saved notices from local failures and unknown device counts", () => {
  const text = describeBlockedDelivery({ historySaved: 1, historyFailed: 1, total: null, suppressed: null, knownTotal: 2, knownSuppressed: 2, deviceCountErrors: 1 });
  expect(text).toContain("Част от известията са запазени");
  expect(text).toContain("неизвестен общ брой");
  expect(text).toContain("Грешки при запазване: 1");
  expect(describeBlockedDelivery({ historySaved: 0, total: 0, suppressed: 0 })).toContain("Няма запазени известия.");
});

it.each([null, {}, { deliveryDisabled: true }, { sent: 0, failed: 0, total: null, deliveryDisabled: true }, { sent: 0, failed: 0, total: null }, { sent: 0, failed: 0, total: 0, suppressed: 0 }])("recognizes incomplete delivery results", value => {
  expect(hasDeliverySummary(value)).toBe(false);
});

it("accepts known and unknown confirmed totals", () => {
  expect(hasDeliverySummary({ total: 0, sent: 0, failed: 0 })).toBe(true);
  expect(hasDeliverySummary({ total: null, suppressed: null, sent: 0, failed: 0, deliveryDisabled: true, historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 1 })).toBe(true);
});

it.each([
  { total: 2, sent: 0, failed: 0 },
  { total: 1, sent: -1, failed: 2 },
  { total: 0.5, sent: 0.5, failed: 0 },
  { total: 2, sent: 0, failed: 0, suppressed: 1, deliveryDisabled: true, historySaved: 0, historySkipped: 0, historyFailed: 1, deviceCountErrors: 0 },
  { total: 2, sent: 0, failed: 0, suppressed: null, deliveryDisabled: true, historySaved: 0, historySkipped: 0, historyFailed: 1, deviceCountErrors: 1 },
  { total: null, sent: 0, failed: 0, suppressed: null, knownTotal: 2, knownSuppressed: 1, deliveryDisabled: true, historySaved: 0, historySkipped: 0, historyFailed: 1, deviceCountErrors: 1 },
])("rejects inconsistent delivery counts", value => {
  expect(hasDeliverySummary(value)).toBe(false);
});

it("accepts a consistent production result and a partially suppressed result", () => {
  expect(hasDeliverySummary({ total: 2, sent: 1, failed: 1 })).toBe(true);
  expect(hasDeliverySummary({ total: 4, sent: 1, failed: 1, suppressed: 2, deliveryDisabled: true, historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 0 })).toBe(true);
  expect(hasDeliverySummary({ total: null, sent: 1, failed: 0, suppressed: null, knownTotal: 2, knownSuppressed: 1, deliveryDisabled: true, historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 1 })).toBe(true);
});

const inboxFailure = { total: 0, sent: 0, failed: 0, historySaved: 0, historyFailed: 1 };

it.each([true, false])("rejects the unmarked manual and coach summary with success=%s", success => {
  const manual = { success, summary: inboxFailure };
  expect(hasDeliverySummary(manual.summary, manual.success)).toBe(false);
  expect(hasDeliverySummary({ success, ...inboxFailure })).toBe(false);
});

it("rejects explicit failure even with consistent production counts", () => {
  const summary = { total: 0, sent: 0, failed: 0 };
  expect(hasDeliverySummary(summary, false)).toBe(false);
  expect(hasDeliverySummary({ success: false, ...summary })).toBe(false);
  expect(hasDeliverySummary(summary, true)).toBe(true);
  expect(hasDeliverySummary({ success: true, ...summary })).toBe(true);
});

it.each([
  { historySaved: 0 }, { historySkipped: 0 }, { historyFailed: 1 }, { senderHistory: "failed" },
  { localFailedMembers: 1 }, { localFailedGroups: 1 }, { historySavedClubs: 0 },
  { knownTotal: 0 }, { knownSuppressed: 0 }, { deviceCountErrors: 0 }, { suppressed: 0 },
])("rejects blocked-only fields without the blocked marker: %j", fields => {
  const summary = { total: 0, sent: 0, failed: 0, ...fields };
  expect(hasUnmarkedDeliveryFields(summary)).toBe(true);
  expect(hasDeliverySummary(summary)).toBe(false);
  expect(hasDeliverySummary({ ...summary, deliveryDisabled: false })).toBe(false);
  expect(hasUnmarkedDeliveryFields({ ...fields, deliveryDisabled: true })).toBe(false);
});

it("keeps legitimate schedule history counts and reports an unknown inbox failure", () => {
  expect(scheduleSaveMessage({ notifications: { total: 0, sent: 0, failed: 0, historySaved: 1 } }, false, "legacy")).toBe("legacy");
  const result = { notifications: inboxFailure, warning: "Synthetic" };
  expect(scheduleDeliveryBlocked(result, false)).toBe(true);
  expect(scheduleSaveMessage(result, false, "legacy")).toBe("Графикът е запазен. Резултатът за известията е неизвестен. Внимание: Synthetic");
  expect(scheduleSaveMessage({ notifications: { success: false } }, false, "legacy")).toContain("Резултатът за известията е неизвестен.");
});

it("reports an unknown notification result for subscription saves", () => {
  expect(subscriptionSaveMessage({ notification: inboxFailure }, false)).toBe("Промяната е запазена. Резултатът за известията е неизвестен.");
  expect(subscriptionSaveMessage({ notification: { success: false, total: 0, sent: 0, failed: 0 } }, false)).toContain("Резултатът за известията е неизвестен.");
  expect(subscriptionSaveMessage({ notification: { total: 0, sent: 0, failed: 0 } }, false)).toBe("Промяната е запазена.");
});

it("does not inspect fields of a string delivery result", () => {
  const result = "unreadable" as unknown as DeliveryDisplayResult;
  expect(hasUnmarkedDeliveryFields(result)).toBe(false);
  expect(scheduleSaveMessage({ notifications: result, warning: "Synthetic" }, false, "legacy"))
    .toBe("Графикът е запазен. Резултатът за известията е неизвестен. Внимание: Synthetic");
  expect(subscriptionSaveMessage({ notification: result, warning: "Synthetic" }, false))
    .toBe("Промяната е запазена. Резултатът за известията е неизвестен. Synthetic");
});

it("checks recipient results against the allowed summary", () => {
  const summary = { total: 0, sent: 0, failed: 0 };
  expect(hasConsistentDeliveryDetails(summary, [summary])).toBe(true);
  expect(hasConsistentDeliveryDetails(summary, [{ ...summary, deliveryDisabled: true }])).toBe(false);
  expect(hasConsistentDeliveryDetails(summary, [{ ...summary, historySaved: 0 }])).toBe(false);
  expect(hasConsistentDeliveryDetails(summary, [{ ...summary, historyFailed: 1 }])).toBe(false);
  expect(hasConsistentDeliveryDetails(summary, [{ total: 1, sent: 1, failed: 0 }])).toBe(false);
  expect(hasConsistentDeliveryDetails(summary, null)).toBe(false);
});
it("checks known inbox counts in a blocked aggregate", () => {
  const result = { total: 0, sent: 0, failed: 0, suppressed: 0, deliveryDisabled: true,
    historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 0 };
  const earlier = { total: 0, sent: 0, failed: 0, historySaved: 1, historySkipped: 0, historyFailed: 0 };
  const summary = { ...result, historySaved: 2, historySkipped: 1 };
  expect(hasConsistentDeliveryDetails(summary, [earlier, result])).toBe(true);
  expect(hasConsistentDeliveryDetails(summary, [earlier, { ...result, historySaved: 0, historyFailed: 1 }])).toBe(false);
  expect(hasConsistentDeliveryDetails(summary, [{ total: 0, sent: 0, failed: 0 }, result])).toBe(true);
});

it("rejects excess skips but permits extra summary skips", () => {
  const result = { total: 0, sent: 0, failed: 0, suppressed: 0, deliveryDisabled: true,
    historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 0 };
  const skipped = { ...result, historySaved: 0, historySkipped: 1 };
  expect(hasConsistentDeliveryDetails(result, [result, skipped])).toBe(false);
  expect(hasConsistentDeliveryDetails({ ...result, historySkipped: 2 }, [result, skipped])).toBe(true);
});

it("rejects excess suppressed devices with known and unknown totals", () => {
  const result = { total: 1, sent: 0, failed: 0, suppressed: 1, deliveryDisabled: true,
    historySaved: 1, historySkipped: 0, historyFailed: 0, deviceCountErrors: 0 };
  expect(hasConsistentDeliveryDetails({ ...result, total: 0, suppressed: 0 }, [result])).toBe(false);
  const unknown = { ...result, total: null, suppressed: null, knownTotal: 1, knownSuppressed: 1, deviceCountErrors: 1 };
  expect(hasConsistentDeliveryDetails({ ...unknown, knownTotal: 0, knownSuppressed: 0 }, [unknown])).toBe(false);
  expect(hasConsistentDeliveryDetails(unknown, [unknown])).toBe(true);
});
