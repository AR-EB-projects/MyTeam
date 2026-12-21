import { expect, it } from "vitest";
import { describeBlockedDelivery, hasDeliverySummary, parseScheduleSaveResult, scheduleSaveMessage, subscriptionSaveMessage } from "./deliveryDisplay";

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
