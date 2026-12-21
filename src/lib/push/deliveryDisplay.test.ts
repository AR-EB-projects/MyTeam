import { expect, it } from "vitest";
import { describeBlockedDelivery, parseScheduleSaveResult, scheduleSaveMessage, subscriptionSaveMessage } from "./deliveryDisplay";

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
