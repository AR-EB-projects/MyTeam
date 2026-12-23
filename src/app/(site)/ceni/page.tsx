import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { CtaBand, FaqList, PageHero } from "../_site/Blocks";
import { Calculator } from "../_site/Calculator";
import { BRAND, PRICE_CURRENCY, PRICE_EXTRAS, PRICE_TIERS, TRIAL_DAYS } from "../_site/config";
import { SITE_URL } from "../_site/siteUrl.server";
import { ADDONS, FAQ } from "../_site/content";
import { JsonLd, ORGANIZATION_ID, breadcrumbs, pageMeta } from "../_site/seo";

const LOW = Math.min(...PRICE_TIERS.map((tier) => tier.price));
const HIGH = Math.max(...PRICE_TIERS.map((tier) => tier.price));

export const metadata = pageMeta({
  title: `Цени на MyTeam7 – от ${LOW} € на месец за целия клуб`,
  description: `Месечен абонамент за целия клуб според броя на децата: от ${LOW} € до ${HIGH} € на месец. ${TRIAL_DAYS} дни безплатно, без обвързване. Сметнете колко се изплаща.`,
  path: "/ceni",
});

const CRUMBS = [{ name: "Цени", path: "/ceni" }];
const PRICE_FAQ = FAQ.filter((item) => /струва|договор|започнем|видя системата/.test(item.q));

const offers = {
  "@context": "https://schema.org",
  "@type": "Product",
  name: `${BRAND} – абонамент за спортен клуб`,
  url: `${SITE_URL}/ceni`,
  brand: { "@id": ORGANIZATION_ID },
  offers: {
    "@type": "AggregateOffer",
    priceCurrency: "EUR",
    lowPrice: LOW,
    highPrice: HIGH,
    offerCount: PRICE_TIERS.length,
    offers: PRICE_TIERS.map((tier) => ({
      "@type": "Offer",
      name: tier.label,
      price: tier.price,
      priceCurrency: "EUR",
      priceSpecification: { "@type": "UnitPriceSpecification", price: tier.price, priceCurrency: "EUR", unitText: "месец" },
    })),
  },
};

export default function PricingPage() {
  return (
    <>
      <JsonLd data={breadcrumbs(CRUMBS)} />
      <JsonLd data={offers} />
      <PageHero eyebrow="Цени" title="Ясен месечен абонамент за целия клуб" lead={`Цената зависи само от броя на децата. Без такса на дете. Първите ${TRIAL_DAYS} дни са безплатни, без обвързване.`} crumbs={CRUMBS} />

      <section className="s-section" style={{ paddingTop: 16 }} aria-labelledby="tiers">
        <div className="s-wrap">
          <h2 id="tiers" className="s-visually-hidden">Абонаментни нива</h2>
          <ul className="s-tiers">
            {PRICE_TIERS.map((tier, index) => (
              <li key={tier.label} className={index === 2 ? "is-mid" : undefined}>
                <span className="s-tier-kids">{tier.label}</span>
                <span className="s-tier-price">{tier.price}<small>{PRICE_CURRENCY}</small></span>
                <span className="s-tier-period">на месец, за целия клуб</span>
              </li>
            ))}
          </ul>
          <div className="s-grid s-grid--2" style={{ alignItems: "start", marginTop: 28 }}>
            <div className="s-price">
              <p className="s-eyebrow">Включено във всяко ниво</p>
              <ul className="s-checklist">
                <li><Check size={20} aria-hidden="true" /> Такси, онлайн плащане и напомняния</li>
                <li><Check size={20} aria-hidden="true" /> График, присъствия и отчети</li>
                <li><Check size={20} aria-hidden="true" /> Профил на детето и известия за родителите</li>
                <li><Check size={20} aria-hidden="true" /> „Присъствам“ / „Отсъствам“ от родителя</li>
                <li><Check size={20} aria-hidden="true" /> Отстъпки при партньори с клубната карта</li>
                <li><Check size={20} aria-hidden="true" /> {TRIAL_DAYS} дни безплатно, без обвързване</li>
              </ul>
              <Link href="/#demo" className="s-btn s-btn--primary s-btn--lg" style={{ width: "100%", marginTop: 26 }}>Безплатно демо <ArrowRight size={18} aria-hidden="true" /></Link>
            </div>
            <div className="s-stack">
              <h2 style={{ fontSize: 26 }}>Допълнително</h2>
              {PRICE_EXTRAS.map((extra) => (
                <div key={extra.title} className="s-card s-extra">
                  <h3 style={{ marginTop: 0 }}>{extra.title}</h3>
                  <p><b className="s-extra-price">{extra.price}</b> {extra.note}</p>
                </div>
              ))}
              {ADDONS.map((addon) => (
                <div key={addon.id} className="s-card">
                  <h3 style={{ marginTop: 0 }}>{addon.title}</h3>
                  <p>{addon.short} Цена по оферта.</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="s-section s-band" aria-labelledby="calc">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Сметката</p>
            <h2 id="calc" className="s-display s-display--md">Изплаща се с 1–3 платени такси на месец</h2>
            <p className="s-lead">Въведете броя деца и таксата и вижте колко може да донесе по-добрата събираемост.</p>
          </div>
          <Calculator />
        </div>
      </section>

      <section className="s-section s-section--alt" aria-labelledby="price-faq">
        <div className="s-wrap" style={{ maxWidth: 860 }}>
          <h2 id="price-faq" style={{ marginBottom: 24 }}>Въпроси за цената</h2>
          <FaqList items={PRICE_FAQ} />
        </div>
      </section>
      <CtaBand />
    </>
  );
}
