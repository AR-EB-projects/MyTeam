import { useSyncExternalStore } from "react";

// The old "gdpr-consent-accepted" key is ignored on purpose: visitors could only accept then.
export const ANALYTICS_CONSENT_KEY = "analytics-consent";
const CHANGE_EVENT = "analytics-consent-change";

export type AnalyticsConsent = "accepted" | "rejected" | null;

// Analytics never runs on member or admin pages, because they show children's data.
const PUBLIC_PATHS = new Set(["/", "/funkcii", "/zashto", "/za-roditeli", "/ceni", "/vaprosi", "/privacy", "/terms"]);

export function isAnalyticsPath(pathname: string | null): boolean {
  return pathname !== null && PUBLIC_PATHS.has(pathname);
}

export function readAnalyticsConsent(): AnalyticsConsent {
  const value = localStorage.getItem(ANALYTICS_CONSENT_KEY);
  return value === "accepted" || value === "rejected" ? value : null;
}

export function saveAnalyticsConsent(value: AnalyticsConsent): void {
  if (value === null) localStorage.removeItem(ANALYTICS_CONSENT_KEY);
  else localStorage.setItem(ANALYTICS_CONSENT_KEY, value);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Returns undefined during server rendering, before the stored choice is known. */
export function useAnalyticsConsent(): AnalyticsConsent | undefined {
  return useSyncExternalStore<AnalyticsConsent | undefined>(subscribe, readAnalyticsConsent, () => undefined);
}
