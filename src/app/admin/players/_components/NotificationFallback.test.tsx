import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AdminNotificationsPageClient from "../../notifications/page.client";
import { CoachNotificationPanel } from "./CoachNotificationPanel";
import { DemoNotificationPanel } from "./DemoNotificationPanel";

const harness = vi.hoisted(() => ({
  values: {} as Record<number, unknown>,
  setters: [] as ReturnType<typeof vi.fn>[],
  alert: vi.fn(async () => true),
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: () => {},
  useMemo: (calculate: () => unknown) => calculate(),
  useRef: (initial: unknown) => ({ current: initial }),
  useState: (initial: unknown) => {
    const index = harness.setters.length;
    const setter = vi.fn();
    harness.setters.push(setter);
    return [index in harness.values ? harness.values[index] : initial, setter];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/admin/BrowserDialogProvider", () => ({ useBrowserDialogs: () => ({ alert: harness.alert }) }));

function findElement(node: ReactNode, predicate: (element: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (predicate(node)) return node;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
}

const club = { id: "synthetic", name: "Synthetic club" };
const inboxFailure = { total: 0, sent: 0, failed: 0, historySaved: 0, historyFailed: 1 };
const zeroDevices = { total: 0, sent: 0, failed: 0 };
const unknown = "Резултатът за известията е неизвестен.";
const rejected = [
  { success: true, summary: inboxFailure },
  { success: false, summary: inboxFailure },
  { success: false, summary: zeroDevices },
];

beforeEach(() => {
  harness.values = {};
  harness.setters = [];
  harness.alert.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

it.each([...rejected, { success: true, summary: zeroDevices }])("handles the allowed manual response %j", async body => {
  harness.values = { 1: false, 7: true, 12: "Synthetic draft" };
  const fetch = vi.fn(async () => Response.json(body));
  vi.stubGlobal("fetch", fetch);
  const view = AdminNotificationsPageClient({ deliveryDisabled: false });
  const form = findElement(view, element => element.type === "form")!;
  await (form.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({ preventDefault: vi.fn() });
  if (body.success && body.summary === zeroDevices) {
    expect(harness.setters[4]).toHaveBeenCalledWith("Известието е изпратено.");
  } else {
    expect(harness.setters[3]).toHaveBeenCalledWith(unknown);
    expect(harness.setters[4]).not.toHaveBeenCalledWith("Известието е изпратено.");
  }
  expect(harness.setters[7]).not.toHaveBeenCalled();
  expect(harness.setters[8]).not.toHaveBeenCalled();
  expect(harness.setters[12]).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([...rejected, { success: true, summary: zeroDevices }])("handles the allowed coach response %j", async ({ success, summary }) => {
  harness.values = { 0: "Synthetic draft", 1: new File(["synthetic"], "synthetic.png"), 2: [club.id], 5: "all" };
  const fetch = vi.fn(async () => Response.json({ success, ...summary }));
  vi.stubGlobal("fetch", fetch);
  const view = CoachNotificationPanel({ clubs: [club], clubsLoading: false, deliveryDisabled: false });
  const button = findElement(view, element => element.type === "button" && element.props.className === "mp-demo-btn mp-demo-btn--yellow")!;
  (button.props.onClick as () => void)();
  await vi.waitFor(() => expect(harness.setters[6]).toHaveBeenLastCalledWith(false));
  if (success && summary === zeroDevices) {
    expect(harness.alert).toHaveBeenCalledWith("Съобщението е изпратено: 0/0");
    expect(harness.setters[0]).toHaveBeenCalledWith("");
    expect(harness.setters[1]).toHaveBeenCalledWith(null);
  } else {
    expect(harness.alert).toHaveBeenCalledWith(unknown);
    expect(harness.setters[0]).not.toHaveBeenCalled();
    expect(harness.setters[1]).not.toHaveBeenCalled();
  }
  expect(harness.setters[2]).not.toHaveBeenCalled();
  expect(harness.setters[5]).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([...rejected, { success: true, summary: zeroDevices }])("handles the demo response %j", async body => {
  harness.values = { 1: [club.id] };
  const fetch = vi.fn(async (url: string) => Response.json(url.startsWith("/api/admin/members?") ? [{ id: "member" }] : body));
  vi.stubGlobal("fetch", fetch);
  const view = DemoNotificationPanel({ clubs: [club], clubsLoading: false });
  const button = findElement(view, element => element.type === "button" && element.props.className === "mp-demo-btn mp-demo-btn--yellow")!;
  (button.props.onClick as () => void)();
  await vi.waitFor(() => expect(harness.setters[0]).toHaveBeenLastCalledWith(null));
  expect(harness.alert).toHaveBeenCalledWith(body.success && body.summary === zeroDevices ? "Известия изпратени: 0/0" : unknown);
  expect(harness.setters[1]).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([null, "unreadable", { success: true, summary: zeroDevices, results: [{ ...inboxFailure, deliveryDisabled: true }] },
  { success: true, summary: zeroDevices, results: [inboxFailure] },
  { success: true, summary: zeroDevices, results: [zeroDevices] },
])("checks recipient results for manual and coach notifications (%j)", async body => {
  const valid = body !== null && typeof body === "object" && body.results[0] === zeroDevices;
  const response = (value: unknown) => body === "unreadable" ? new Response("unreadable") : Response.json(value);
  harness.values = { 1: false, 7: true, 12: "Synthetic draft" };
  vi.stubGlobal("fetch", vi.fn(async () => response(body)));
  const form = findElement(AdminNotificationsPageClient({ deliveryDisabled: false }), element => element.type === "form")!;
  await (form.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({ preventDefault: vi.fn() });
  if (valid) expect(harness.setters[4]).toHaveBeenCalledWith("Известието е изпратено.");
  else {
    expect(harness.setters[3]).toHaveBeenCalledWith(unknown);
    expect(harness.setters[4]).not.toHaveBeenCalledWith("Известието е изпратено.");
  }
  harness.setters = [];
  harness.values = { 0: "Synthetic draft", 1: new File(["synthetic"], "synthetic.png"), 2: [club.id], 5: "all" };
  vi.stubGlobal("fetch", vi.fn(async () => response(typeof body === "object" && body ? { success: body.success, ...body.summary, results: body.results } : body)));
  const view = CoachNotificationPanel({ clubs: [club], clubsLoading: false, deliveryDisabled: false });
  (findElement(view, element => element.type === "button" && element.props.className === "mp-demo-btn mp-demo-btn--yellow")!.props.onClick as () => void)();
  await vi.waitFor(() => expect(harness.setters[6]).toHaveBeenLastCalledWith(false));
  expect(harness.alert).toHaveBeenCalledWith(valid ? "Съобщението е изпратено: 0/0" : unknown);
  if (!valid) {
    expect(harness.setters[0]).not.toHaveBeenCalled();
    expect(harness.setters[1]).not.toHaveBeenCalled();
  }
});

const blocked = { ...zeroDevices, deliveryDisabled: true, suppressed: 0, historySaved: 1,
  historySkipped: 0, historyFailed: 0, deviceCountErrors: 0 };

const blockedCases = [
  { failure: { error: "Rejected" }, summary: blocked, results: [blocked], valid: false },
  { failure: { ok: false }, summary: blocked, results: [blocked], valid: false },
  { failure: { code: "REJECTED" }, summary: blocked, results: [blocked], valid: false },
  { failure: { code: "INTEGRATION_DISABLED", error: "Delivery disabled" }, summary: blocked, results: [blocked], valid: false },
  { failure: {}, summary: blocked, results: [blocked, { ...blocked, historySaved: 0, historySkipped: 1 }], valid: false },
  { failure: {}, summary: blocked, results: [{ ...blocked, total: 1, suppressed: 1 }], valid: false },
  { failure: {}, summary: { ...blocked, historySkipped: 1 }, results: [blocked], valid: true },
];

it.each(blockedCases)("checks manual outer failure and blocked totals (%j)", async ({ failure, summary, results, valid }) => {
  harness.values = { 1: false, 7: true, 12: "Synthetic draft" };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, summary, results, ...failure })));
  const form = findElement(AdminNotificationsPageClient({ deliveryDisabled: true }), element => element.type === "form")!;
  await (form.props.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({ preventDefault: vi.fn() });
  if (valid) expect(harness.setters[4]).toHaveBeenCalledWith(expect.stringContaining("Пропуснати: 1"));
  else {
    expect(harness.setters[3]).toHaveBeenCalledWith(failure.code === "INTEGRATION_DISABLED" ? failure.error : unknown);
    expect(harness.setters[4]).toHaveBeenCalledTimes(1);
  }
});

it.each(blockedCases)("checks coach outer failure and blocked totals (%j)", async ({ failure, summary, results, valid }) => {
  harness.values = { 0: "Synthetic draft", 1: new File(["synthetic"], "synthetic.png"), 2: [club.id], 5: "all" };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, ...summary, results, ...failure })));
  const view = CoachNotificationPanel({ clubs: [club], clubsLoading: false, deliveryDisabled: true });
  (findElement(view, element => element.type === "button" && element.props.className === "mp-demo-btn mp-demo-btn--yellow")!.props.onClick as () => void)();
  await vi.waitFor(() => expect(harness.setters[6]).toHaveBeenLastCalledWith(false));
  if (valid) expect(harness.alert).toHaveBeenCalledWith(expect.stringContaining("Пропуснати: 1"));
  else {
    expect(harness.alert).toHaveBeenCalledWith(failure.code === "INTEGRATION_DISABLED" ? failure.error : unknown);
    expect(harness.setters[0]).not.toHaveBeenCalled();
    expect(harness.setters[1]).not.toHaveBeenCalled();
  }
});
