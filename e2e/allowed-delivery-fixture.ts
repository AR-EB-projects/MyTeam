import type { Page } from "@playwright/test";
import { acceptDataNotice, expect } from "./test";
import { E2E_BASE_URL } from "./fixtures.mjs";

// Change only the serialized client prop in a local navigation response. The
// server renders with its real blocked decision, and all provider APIs stay blocked.
export async function openAllowedClientView(page: Page, path: string) {
  const pathname = new URL(path, "http://localhost").pathname;
  let decisions = 0;
  await page.route(url => url.origin === E2E_BASE_URL && url.pathname === pathname, async route => {
    if (route.request().headers().rsc !== "1") return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    const original = await response.text();
    const body = original.replaceAll('"deliveryDisabled":true', () => {
      decisions++;
      return '"deliveryDisabled":false';
    });
    await route.fulfill({ response, body });
  });
  // Start outside the public website's (site) route group. Navigating from a
  // (site) page to an app page loads the new page fully, so the patched client
  // response would not be used.
  await page.goto("/privacy");
  await acceptDataNotice(page);
  // Use the Next client router to render the fixture without changing SSR HTML.
  await page.waitForFunction(() => Boolean((window as unknown as { next?: { router?: unknown } }).next?.router));
  await page.evaluate(path => {
    (window as unknown as { next: { router: { push: (path: string) => void } } }).next.router.push(path);
  }, path);
  await expect(page).toHaveURL(url => url.pathname === pathname);
  await expect.poll(() => decisions).toBe(1);
}

const existingEndpoint = "https://example.invalid/fixture-existing";
const newEndpoint = "https://example.invalid/fixture-new";

// Simulate the browser device. The old subscription has a different key from
// the intercepted public-key response, so re-enrollment must replace it.
export async function mockAllowedDevice(page: Page, api: string, unsubscribeOnDelete: boolean, rejectedMemberId?: string, failOnce: ("GET" | "POST" | "DELETE")[] = []) {
  await page.addInitScript(({ existingEndpoint, newEndpoint, rejectedMemberId }) => {
    if (rejectedMemberId) localStorage.setItem(`member-push:${rejectedMemberId}`, existingEndpoint);
    const operations: string[] = [];
    Object.defineProperty(window, "deliveryOperations", { value: operations });
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Object.defineProperty(Notification, "requestPermission", { value: async () => { operations.push("permission"); return "granted"; } });
    function makeSubscription(endpoint: string, key: number) {
      return {
        endpoint,
        options: { applicationServerKey: new Uint8Array([key]).buffer },
        toJSON: () => ({ endpoint, keys: { p256dh: "synthetic", auth: "synthetic" } }),
        unsubscribe: async () => { operations.push("unsubscribe"); subscription = null; return true; },
      };
    }
    let subscription: ReturnType<typeof makeSubscription> | null = makeSubscription(existingEndpoint, 2);
    const registration = {
      pushManager: {
        getSubscription: async () => { operations.push("read"); return subscription; },
        subscribe: async (options: PushSubscriptionOptionsInit) => {
          operations.push("subscribe");
          if (!options.userVisibleOnly || !(options.applicationServerKey instanceof Uint8Array) ||
              options.applicationServerKey.length !== 1 || options.applicationServerKey[0] !== 1) {
            throw new Error("Unexpected subscription options");
          }
          subscription = makeSubscription(newEndpoint, 1);
          return subscription;
        },
      },
    };
    Object.defineProperty(navigator.serviceWorker, "getRegistration", { value: async () => { operations.push("existing-registration"); return registration; } });
    Object.defineProperty(navigator.serviceWorker, "register", { value: async () => registration });
    Object.defineProperty(navigator.serviceWorker, "ready", { get: () => { operations.push("ready"); return Promise.resolve(registration); } });
  }, { existingEndpoint, newEndpoint, rejectedMemberId });

  const failureMethods = new Set(failOnce);
  const result = (method: "GET" | "POST" | "DELETE", body: object) => failureMethods.delete(method)
    ? { ...body, success: false, error: "Synthetic subscription failure" }
    : body;
  const record = (operation: string) => page.evaluate(operation => {
    (window as unknown as { deliveryOperations: string[] }).deliveryOperations.push(operation);
  }, operation);

  await page.route(url => url.origin === E2E_BASE_URL && url.pathname === "/api/push/public-key", async route => {
    expect(route.request().method()).toBe("GET");
    await record("key");
    await route.fulfill({ json: { publicKey: "AQ" } });
  });
  await page.route(url => url.origin === E2E_BASE_URL && url.pathname === api, async route => {
    const request = route.request();
    switch (request.method()) {
      case "GET":
        expect(new URL(request.url()).searchParams.get("endpoint")).toBe(existingEndpoint);
        await record("status");
        await route.fulfill({ json: result("GET", { isActive: !rejectedMemberId }) });
        break;
      case "DELETE":
        expect(request.postDataJSON()).toEqual({ endpoint: existingEndpoint });
        await record("delete");
        await route.fulfill({ json: result("DELETE", api.includes("/bug-reports/") ? { isActive: false } : api.startsWith("/api/members/") ? { success: true, shouldUnsubscribeBrowser: unsubscribeOnDelete } : { success: true }) });
        break;
      case "POST":
        expect(request.postDataJSON()).toMatchObject({ subscription: { endpoint: newEndpoint, keys: { p256dh: "synthetic", auth: "synthetic" } } });
        if (unsubscribeOnDelete) {
          expect(request.postDataJSON().previousEndpoint).toBe(rejectedMemberId ? existingEndpoint : undefined);
        }
        await record("save");
        await route.fulfill({ json: result("POST", api.includes("/bug-reports/") ? { isActive: true } : { success: true, isActive: true }) });
        break;
      default:
        throw new Error(`Unexpected subscription method: ${request.method()}`);
    }
  });
  return () => page.evaluate(() => (window as unknown as { deliveryOperations: string[] }).deliveryOperations.slice());
}
