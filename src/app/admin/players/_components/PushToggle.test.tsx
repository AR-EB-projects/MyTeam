import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pushDisabledMessage } from "@/lib/push/deliveryDisplay";
import { BugReportPushToggle } from "./BugReportPushToggle";
import { useClubNotifications } from "../../members/_hooks/useClubNotifications";

const harness = vi.hoisted(() => ({
  values: {} as Record<number, unknown>,
  setters: [] as ReturnType<typeof vi.fn>[],
  subscription: { endpoint: "https://example.invalid/synthetic", toJSON: () => ({}) },
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: () => {},
  useState: (initial: unknown) => {
    const index = harness.setters.length;
    const setter = vi.fn();
    harness.setters.push(setter);
    return [index in harness.values ? harness.values[index] : initial, setter];
  },
}));
vi.mock("@/lib/push/browser", () => ({
  detectIPhoneSafari: () => false,
  isStandaloneMode: () => true,
  getCompatiblePushSubscription: async () => harness.subscription,
  registerServiceWorker: async () => ({ pushManager: { getSubscription: async () => harness.subscription } }),
}));

function findButton(node: ReactNode): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (node.type === "button") return node;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const match = findButton(child);
    if (match) return match;
  }
}

beforeEach(() => {
  harness.setters = [];
  harness.values = {};
  const registration = { pushManager: { getSubscription: async () => harness.subscription } };
  vi.stubGlobal("navigator", { serviceWorker: { register: async () => registration, ready: Promise.resolve(registration) } });
  vi.stubGlobal("Notification", { requestPermission: async () => "granted" });
});
afterEach(() => vi.unstubAllGlobals());

const cases = [true, false].flatMap(activate => [true, false].flatMap(platform => {
  const validBody = platform ? { isActive: activate } : activate ? { success: true, isActive: true } : { success: true };
  return ([
    [JSON.stringify(validBody), true],
    [JSON.stringify({ ...validBody, ok: false }), false],
    [JSON.stringify({ ...validBody, error: "Rejected" }), false],
    [JSON.stringify({ ...validBody, code: "REJECTED" }), false],
    ...(activate ? [[JSON.stringify({ ...validBody, code: "INTEGRATION_DISABLED", error: "Delivery disabled" }), false] as const] : []),
    [JSON.stringify({ success: false, isActive: activate }), false],
    [JSON.stringify({ success: true, isActive: !activate }), false],
    ["null", false],
    ["unreadable", false],
    ["{}", false],
  ] as const).map(([body, valid]) => ({ activate, platform, body, valid }));
}));

it.each(cases)("checks registration (platform=$platform, activate=$activate, body=$body)", async ({ activate, platform, body, valid }) => {
  const expectedError = body.includes("INTEGRATION_DISABLED") ? pushDisabledMessage : body.includes('"error":"Rejected"') ? "Rejected" : null;
  harness.values = platform ? { 1: activate ? "off" : "on" } : { 2: !activate };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/api/push/public-key"
    ? Response.json({ publicKey: "AQ" }) : new Response(body)));
  if (platform) {
    const button = findButton(BugReportPushToggle({ deliveryDisabled: false }))!;
    (button.props.onClick as () => void)();
    await vi.waitFor(() => expect(harness.setters[2]).toHaveBeenLastCalledWith(false));
    if (valid) expect(harness.setters[1]).toHaveBeenCalledWith(activate ? "on" : "off");
    else {
      expect(harness.setters[1]).not.toHaveBeenCalled();
      expect(harness.setters[4]).toHaveBeenCalledWith(expectedError ?? (activate
        ? "Известията не бяха включени. Опитайте отново." : "Известията не бяха изключени. Опитайте отново."));
      expect(harness.setters[3]).toHaveBeenCalledTimes(1);
    }
  } else {
    const hook = useClubNotifications({
      deliveryDisabled: false, clubId: "synthetic", coachGroupId: "", coachGroups: [],
      searchParams: new URLSearchParams(), router: {},
    } as unknown as Parameters<typeof useClubNotifications>[0]);
    await (activate ? hook.handleEnableClubNotifications() : hook.handleDisableClubNotifications());
    if (valid) expect(harness.setters[2]).toHaveBeenCalledWith(activate);
    else {
      expect(harness.setters[2]).not.toHaveBeenCalled();
      expect(harness.setters[5]).toHaveBeenCalledWith(expectedError ?? (activate ? "Failed to save subscription" : "Failed to disable subscription"));
      expect(harness.setters[4]).toHaveBeenCalledTimes(1);
    }
  }
});
