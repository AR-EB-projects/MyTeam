import { BrowserHistoryTracker } from "@/components/BrowserHistoryTracker";
import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PwaClientBootstrap } from "@/components/pwa/PwaClientBootstrap";
import { GDPRConsent } from "@/components/GDPR/GDPRConsent";
import { MicrosoftClarity } from "@/components/MicrosoftClarity";

function resolveMetadataBase(): URL | undefined {
  const rawUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.APP_BASE_URL?.trim() ||
    "";
  if (!rawUrl) return undefined;

  try {
    return new URL(rawUrl);
  } catch {
    return undefined;
  }
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  applicationName: "MyTeam7",
  // Public pages set their own title, description and canonical address in (site).
  title: "MyTeam7 – софтуер за управление на спортен клуб",
  description: "Такси и онлайн плащане, напомняния, график, присъствия и клубна карта с отстъпки за спортни клубове и школи.",
  openGraph: {
    title: "MyTeam7 – софтуер за управление на спортен клуб",
    description: "Такси и онлайн плащане, напомняния, график, присъствия и клубна карта с отстъпки за спортни клубове и школи.",
    locale: "bg_BG",
    type: "website",
  },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png",
    shortcut: "/icons/icon-192.png",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  appleWebApp: {
    capable: true,
    title: "My Team",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="bg">
      <body>
        <BrowserHistoryTracker />
        <PwaClientBootstrap />
        <GDPRConsent />
        <MicrosoftClarity />
        {children}
      </body>
    </html>
  );
}
