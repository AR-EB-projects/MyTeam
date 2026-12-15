// Safety rules for every Vitest run (local and CI):
// - Tests must not call external services. fetch, http and https requests to
//   hosts other than this machine fail.
// - Tests must not send real push notifications. web-push.sendNotification
//   fails unless the test file mocks web-push itself.
import { vi } from "vitest";
export { isLocalHost } from "./scripts/ci/testNetwork.mjs";

vi.mock("web-push", async (importOriginal) => {
  // web-push is a CommonJS module: its functions are both named exports and the default export.
  const actual = await importOriginal<Record<string, unknown> & { default?: Record<string, unknown> }>();
  const sendNotification = vi.fn(() => {
    throw new Error("Real push delivery is blocked in tests. Mock web-push in the test.");
  });
  return { ...actual, sendNotification, default: { ...(actual.default ?? actual), sendNotification } };
});
