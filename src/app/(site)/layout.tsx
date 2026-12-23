import type { Viewport } from "next";
import { MobileActions, SiteFooter, SiteHeader } from "./_site/Chrome";
import { JsonLd, siteGraph } from "./_site/seo";
import "./_site/site.css";

// The public pages allow zooming (accessibility); the app keeps its own settings.
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 5, userScalable: true, themeColor: "#070C14" };

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="site">
      <a href="#main" className="s-skip">Към съдържанието</a>
      <JsonLd data={siteGraph} />
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
      <MobileActions />
    </div>
  );
}
