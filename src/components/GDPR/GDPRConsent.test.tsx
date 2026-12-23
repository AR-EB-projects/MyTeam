import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GDPRConsent } from "./GDPRConsent";
import { MicrosoftClarity } from "../MicrosoftClarity";

const state = vi.hoisted(() => ({ path: "/", consent: null as string | null | undefined }));
vi.mock("next/navigation", () => ({ usePathname: () => state.path }));
vi.mock("next/script", () => ({ default: ({ id }: { id: string }) => <i id={id} /> }));
vi.mock("@/lib/cookieConsent", async (original) => ({
  ...(await original<typeof import("@/lib/cookieConsent")>()),
  useAnalyticsConsent: () => state.consent,
}));
const banner = () => renderToStaticMarkup(<GDPRConsent />);
const clarity = () => renderToStaticMarkup(<MicrosoftClarity />);
beforeEach(() => { state.path = "/"; state.consent = null; });

it("offers refusing and accepting with the same style", () => {
  const buttons = [...banner().matchAll(/<button[^>]*class="([^"]*)"[^>]*>\s*([^<]*?)\s*<\/button>/g)];
  expect(buttons.map((match) => match[2])).toEqual(["Откажи", "Приемам"]);
  expect(buttons[0][1]).toBe(buttons[1][1]);
});

it.each(["accepted", "rejected", undefined])("hides the banner when the choice is %s", (consent) => {
  state.consent = consent;
  expect(banner()).toBe("");
});

it.each([null, undefined, "rejected"])("does not load Clarity when the choice is %s", (consent) => {
  state.consent = consent;
  expect(clarity()).toBe("");
});

it("loads Clarity only on public pages after consent", () => {
  state.consent = "accepted";
  expect(clarity()).toContain("microsoft-clarity");
  for (const path of ["/member/00000001", "/admin/members", "/admin/login", "/unknown"]) {
    state.path = path;
    expect(clarity()).toBe("");
    expect(banner()).toBe("");
  }
});
