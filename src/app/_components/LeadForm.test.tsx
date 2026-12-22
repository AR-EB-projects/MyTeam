import { Children, isValidElement, type ReactNode, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LeadForm } from "./LeadForm";

const draft = { club: "Synthetic club", name: "Synthetic name", email: "test@example.invalid", phone: "0123456789", kids: "10" };
const setters: ReturnType<typeof vi.fn>[] = [];
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const setter = vi.fn();
    setters.push(setter);
    return [setters.length === 1 ? draft : initial, setter];
  },
}));

function findButton(node: ReactNode): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (node.type === "button") return node;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const match = findButton(child);
    if (match) return match;
  }
}

beforeEach(() => { setters.length = 0; });
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['{"success":true,"emailSent":true,"confirmationSent":true,"contactSynced":true}', true],
  ['{"success":true,"emailSent":true,"confirmationSent":false,"contactSynced":false}', true],
  ['{"emailSent":false,"confirmationSent":false,"contactSynced":false}', false],
  ['{"emailSent":true,"error":"Failed to send submission email"}', false],
  ['{"emailSent":true,"ok":false}', false],
  ['{"emailSent":true,"code":"REJECTED"}', false],
  ['{"emailSent":true,"code":"INTEGRATION_DISABLED","error":"Delivery disabled"}', false],
  ['{"success":false,"emailSent":true}', false],
  ['{"success":true}', false],
  ['null', false],
  ['unreadable', false],
] as const)("checks the submission email for %s", async (body, accepted) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
  const onSuccess = vi.fn();
  const button = findButton(LeadForm({ onSuccess }))!;
  await (button.props.onClick as (event: { preventDefault: () => void }) => Promise<void>)({ preventDefault: vi.fn() });
  if (accepted) {
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(setters[0]).toHaveBeenCalledWith({ club: "", name: "", email: "", phone: "", kids: "" });
  } else {
    expect(onSuccess).not.toHaveBeenCalled();
    expect(setters[0]).not.toHaveBeenCalled();
    expect(setters[3]).toHaveBeenCalledWith(body.includes("INTEGRATION_DISABLED") ? "Delivery disabled" : "Възникна грешка. Моля опитайте отново по-късно.");
  }
});
