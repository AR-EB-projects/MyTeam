import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SubscriptionsPageClient from "./page.client";
import CalculatorSubscription, { type CalculatorClub } from "./CalculatorSubscription";
import TrainingPlanSubscription, { type TrainingPlanClub } from "./TrainingPlanSubscription";

const harness = vi.hoisted(() => ({
  values: {} as Record<number, unknown>,
  setters: [] as ReturnType<typeof vi.fn>[],
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: () => {},
  useCallback: (callback: unknown) => callback,
  useState: (initial: unknown) => {
    const index = harness.setters.length;
    const setter = vi.fn();
    harness.setters.push(setter);
    return [index in harness.values ? harness.values[index] : initial, setter];
  },
}));
vi.mock("@/components/admin/BrowserDialogProvider", () => ({ useBrowserDialogs: () => ({}) }));

function findSave(node: ReactNode): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (typeof node.props.save === "function") return node;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const match = findSave(child);
    if (match) return match;
  }
}

const club = {
  id: "synthetic", name: "Synthetic club", billingStatus: "active",
  subscription: { mode: "trial", version: 1 }, summary: { status: "trial" },
} as unknown as CalculatorClub & TrainingPlanClub;
const data = { version: 1, billingMode: "monthly", prices: [], grants: [], payments: [], changes: [] };
const error = "Промяната не е запазена.";
const saved = "Промяната е запазена.";
const warning = "Промяната и съобщението са запазени, но push известието не е доставено.";

beforeEach(() => {
  harness.values = {};
  harness.setters = [];
});
afterEach(() => vi.unstubAllGlobals());

const cases = [
  ['{"ok":true}', saved],
  [JSON.stringify({ ok: true, warning, notification: { total: 2, sent: 1, failed: 1 } }), warning],
  ['{"ok":true,"success":false}', null],
  ['{"ok":true,"error":"Rejected"}', null],
  ['{"ok":true,"code":"REJECTED"}', null],
  ['{"ok":false}', null],
  ['{"ok":false,"notification":{"success":false}}', null],
  ['null', null],
  ['unreadable', null],
  ['{}', null],
] as const;

it.each(cases)("checks club subscription save for %s", async (body, message) => {
  const expectedError = body.includes('"error":"Rejected"') ? "Rejected" : error;
  harness.values = { 4: [club], 5: false, 11: { clubId: club.id, action: "configure" } };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? new Response(body) : Response.json([club])));
  const page = SubscriptionsPageClient({ deliveryDisabled: false });
  const save = findSave(page)!.props.save as (body: Record<string, unknown>) => Promise<void>;
  if (message) {
    await save({ action: "configure" });
    expect(harness.setters[8]).toHaveBeenCalledWith(message);
    expect(harness.setters[11]).toHaveBeenCalledWith(null);
  } else {
    await expect(save({ action: "configure" })).rejects.toThrow(expectedError);
    expect(harness.setters[7]).toHaveBeenCalledWith(expectedError);
    expect(harness.setters[8]).toHaveBeenCalledTimes(1);
    expect(harness.setters[11]).not.toHaveBeenCalled();
  }
});

it.each([CalculatorSubscription, TrainingPlanSubscription].flatMap(Component =>
  cases.map(([body, message]) => ({ Component, body, message }))))("checks $Component.name save for $body", async ({ Component, body, message }) => {
  const expectedError = body.includes('"error":"Rejected"') ? "Rejected" : error;
  harness.values = { 0: data, 5: true };
  const onSaved = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? new Response(body) : Response.json(data)));
  const view = Component({ club, deliveryDisabled: false, sharedPrices: [], onSaved });
  const save = findSave(view)!.props.save as (body: Record<string, unknown>) => Promise<void>;
  if (message) {
    await save({ action: "configure" });
    expect(harness.setters[3]).toHaveBeenCalledWith(message);
    expect(harness.setters[5]).toHaveBeenCalledWith(false);
    expect(onSaved).toHaveBeenCalledOnce();
  } else {
    await expect(save({ action: "configure" })).rejects.toThrow(expectedError);
    expect(harness.setters[2]).toHaveBeenCalledWith(expectedError);
    expect(harness.setters[3]).toHaveBeenCalledTimes(1);
    expect(harness.setters[5]).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  }
});
