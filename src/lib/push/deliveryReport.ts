import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { subscriptionKeyId } from "./subscriptionKeyId";

type Settings = Readonly<Record<string, string | undefined>>;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function validWindow(value: string | undefined, now: number) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(value)) return false;
  const end = Date.parse(value);
  return end > now && end - now <= WEEK_MS
    && new Date(end).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z");
}

// This reports configuration only. No send path reads this result.
export function reportedMode(env: Settings, now: number) {
  if (env.APP_ENV === "production") return env.PUSH_DELIVERY === "off" ? "off" : "on";
  if (env.APP_ENV === "staging" && env.PUSH_DELIVERY === "staging-test"
    && validWindow(env.PUSH_TEST_EXPIRES_AT, now)) return "staging-test";
  return "off";
}

function matchesBaseUrl(env: Settings) {
  const host = env.APP_ENV === "production" ? "myteam7.com"
    : env.APP_ENV === "staging" ? "staging.myteam7.com" : null;
  if (!host) return false;
  try {
    const url = new URL(env.APP_BASE_URL ?? "");
    return url.protocol === "https:" && url.host === host && url.pathname === "/"
      && !url.search && !url.hash && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function logDeliveryReport(env: Settings, now: Date) {
  const timestamp = now.toISOString();
  const mode = reportedMode(env, now.getTime());
  const production = env.APP_ENV === "production";
  const unset = env.PUSH_DELIVERY === undefined;
  const vapidPresent = Boolean(env.VAPID_SUBJECT?.trim() && env.VAPID_PRIVATE_KEY?.trim()
    && subscriptionKeyId(env.VAPID_PUBLIC_KEY ?? ""));
  console.info(
    `${timestamp} [push] delivery mode: ${mode} (report only)`
    + ` production=${production} deliveryUnset=${unset} baseUrlMatches=${matchesBaseUrl(env)} vapidPresent=${vapidPresent} effectiveAllowed=${deliveryAllowed("web-push")}`,
  );
  if (production && !unset && env.PUSH_DELIVERY !== "off") {
    console.error(`${timestamp} [push] unexpected production delivery setting (report only)`);
  }
}
