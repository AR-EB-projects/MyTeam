import { CtaBand, FaqList, PageHero } from "../_site/Blocks";
import { FAQ } from "../_site/content";
import { JsonLd, breadcrumbs, pageMeta } from "../_site/seo";

export const metadata = pageMeta({
  title: "Въпроси и отговори за MyTeam7",
  description: "Отговори на най-честите въпроси за MyTeam7: за кои клубове е, как влизат родителите, как се плащат таксите, известия, цена и защита на данните.",
  path: "/vaprosi",
});

const CRUMBS = [{ name: "Въпроси", path: "/vaprosi" }];
const faqData = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((item) => ({ "@type": "Question", name: item.q, acceptedAnswer: { "@type": "Answer", text: item.a } })),
};

export default function FaqPage() {
  return (
    <>
      <JsonLd data={breadcrumbs(CRUMBS)} />
      <JsonLd data={faqData} />
      <PageHero eyebrow="Въпроси и отговори" title="Често задавани въпроси" lead="Не намирате отговор? Обадете ни се или заявете безплатно демо." crumbs={CRUMBS} />
      <section className="s-section" style={{ paddingTop: 16 }}>
        <div className="s-wrap" style={{ maxWidth: 860 }}>
          <FaqList items={FAQ} headingLevel={2} />
        </div>
      </section>
      <CtaBand />
    </>
  );
}
