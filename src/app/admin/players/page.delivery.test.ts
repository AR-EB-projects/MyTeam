import { afterEach, expect, it, vi } from "vitest";
import AdminPlayersPage from "./page";

vi.mock("./page.client", () => ({ default: () => null }));

afterEach(() => vi.unstubAllEnvs());

it.each([["production", false], ["ci", true], [undefined, true]])("supplies the runtime page decision", (appEnv, deliveryDisabled) => {
  vi.stubEnv("APP_ENV", appEnv);
  expect(AdminPlayersPage().props.deliveryDisabled).toBe(deliveryDisabled);
});
