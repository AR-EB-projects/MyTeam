import type { Metadata } from "next";
import { BRAND, CONTACT, COMPANY } from "./config";
import { SITE_URL } from "./siteUrl.server";
import { DEFINITION } from "./content";

const OG_IMAGE = { url: "/site/og.png", width: 1200, height: 630, alt: `${BRAND} – софтуер за управление на спортен клуб` };

/** Title, description, canonical address and sharing card of one public page. */
export function pageMeta({ title, description, path }: { title: string; description: string; path: string }): Metadata {
  const url = `${SITE_URL}${path}`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: BRAND, locale: "bg_BG", type: "website", images: [OG_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [OG_IMAGE.url] },
  };
}

/** Structured data for search engines and AI assistants. */
export function JsonLd({ data }: { data: object }) {
  // "<" is escaped so the data can never close the script tag.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

export const ORGANIZATION_ID = `${SITE_URL}/#organization`;

export const siteGraph = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": ORGANIZATION_ID,
      name: BRAND,
      url: `${SITE_URL}/`,
      logo: `${SITE_URL}/myteam-logo.webp`,
      email: CONTACT.email,
      telephone: CONTACT.phoneHref.replace("tel:", ""),
      description: DEFINITION,
      areaServed: "BG",
      ...(COMPANY.name ? { legalName: COMPANY.name } : {}),
      ...(COMPANY.eik ? { taxID: COMPANY.eik, identifier: { "@type": "PropertyValue", propertyID: "ЕИК", value: COMPANY.eik } } : {}),
      ...(COMPANY.address ? { address: { "@type": "PostalAddress", addressLocality: COMPANY.address, addressCountry: "BG" } } : {}),
      contactPoint: [{ "@type": "ContactPoint", contactType: "sales", telephone: CONTACT.phoneHref.replace("tel:", ""), email: CONTACT.email, availableLanguage: ["bg"] }],
    },
    { "@type": "WebSite", "@id": `${SITE_URL}/#website`, url: `${SITE_URL}/`, name: BRAND, inLanguage: "bg", publisher: { "@id": ORGANIZATION_ID } },
  ],
};

export function breadcrumbs(items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [{ name: "Начало", path: "/" }, ...items].map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.name, item: `${SITE_URL}${item.path}` })),
  };
}
