"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { isAnalyticsPath, useAnalyticsConsent } from "@/lib/cookieConsent";

const CLARITY_COOKIES = ["_clck", "_clsk"];

function removeClarityCookies() {
  const domains = ["", `; domain=${window.location.hostname}`, `; domain=.${window.location.hostname}`];
  for (const name of CLARITY_COOKIES) {
    for (const domain of domains) document.cookie = `${name}=; path=/; max-age=0${domain}`;
  }
}

export function MicrosoftClarity() {
  const pathname = usePathname();
  const consent = useAnalyticsConsent();
  const allowed = consent === "accepted" && isAnalyticsPath(pathname);

  useEffect(() => {
    if (consent === undefined || allowed) return;
    if (consent !== "accepted") removeClarityCookies();
    // A loaded Clarity script keeps recording after client navigation. A reload removes it.
    if ("clarity" in window) window.location.reload();
  }, [allowed, consent]);

  if (!allowed) return null;

  return (
    <Script
      id="microsoft-clarity"
      strategy="afterInteractive"
      dangerouslySetInnerHTML={{
        __html: `(function(c,l,a,r,i,t,y){
          c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
          t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
          y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
        })(window,document,"clarity","script","wib1x4kxzt");`,
      }}
    />
  );
}
