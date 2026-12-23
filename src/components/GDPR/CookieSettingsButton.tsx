"use client";

import type { CSSProperties } from "react";
import { saveAnalyticsConsent } from "@/lib/cookieConsent";

/** Clears the stored choice, so the consent banner opens again. */
export function CookieSettingsButton({ style, className }: { style?: CSSProperties; className?: string }) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => saveAnalyticsConsent(null)}
      style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", ...style }}
    >
      Настройки за бисквитки
    </button>
  );
}
