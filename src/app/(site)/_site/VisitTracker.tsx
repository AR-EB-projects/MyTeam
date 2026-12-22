"use client";

import { useEffect } from "react";

/** Counts one visit per browser session, as the old home page did. */
export function VisitTracker() {
  useEffect(() => {
    if (sessionStorage.getItem("mt_visit_recorded")) return;
    sessionStorage.setItem("mt_visit_recorded", "true");
    void fetch("/api/page-clicks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "page_visit" }) }).catch(() => {});
  }, []);
  return null;
}
