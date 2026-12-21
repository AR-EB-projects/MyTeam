// Install before Vitest loads the application and before the Playwright server starts.
import http from "node:http";
import https from "node:https";
import { urlToHttpOptions } from "node:url";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLocalHost(hostname: string | null | undefined): boolean {
  return !hostname || LOCAL_HOSTS.has(hostname.replace(/:\d+$/, "").toLowerCase()) || LOCAL_HOSTS.has(hostname.toLowerCase());
}

let observeBlockedAttempt: (() => void) | undefined;

export function observeTestNetworkAttempts(observer: () => void) {
  observeBlockedAttempt = observer;
}

function blocked(target: string): never {
  observeBlockedAttempt?.();
  throw new Error(`Network access to "${target}" is blocked in tests. Mock the call in the test.`);
}

function hostFromUrl(value: string | URL): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = input instanceof Request ? input.url : input;
  const host = hostFromUrl(url);
  if (!isLocalHost(host)) blocked(host || String(url));
  return realFetch(input, { ...init, redirect: "error" });
}) as typeof fetch;

type RequestArgs = Parameters<typeof http.request>;
function requestHost(args: RequestArgs): string {
  const [first, second] = args as [unknown, unknown];
  const options = typeof first === "string" || first instanceof URL
    ? { ...urlToHttpOptions(new URL(first)), ...(typeof second === "object" ? second : {}) }
    : first as http.RequestOptions;
  return options.hostname || options.host || "localhost";
}

for (const client of [http, https]) {
  const realRequest = client.request.bind(client);
  const realGet = client.get.bind(client);
  client.request = ((...args: RequestArgs) => {
    const host = requestHost(args);
    if (!isLocalHost(host)) blocked(host);
    return realRequest(...args);
  }) as typeof client.request;
  client.get = ((...args: RequestArgs) => {
    const host = requestHost(args);
    if (!isLocalHost(host)) blocked(host);
    return realGet(...args);
  }) as typeof client.get;
}
