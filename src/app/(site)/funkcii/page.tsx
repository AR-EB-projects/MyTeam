import { ADDONS, FEATURES } from "../_site/content";
import { CtaBand, PageHero, Phone } from "../_site/Blocks";
import { Icon } from "../_site/Icon";
import { JsonLd, breadcrumbs, pageMeta } from "../_site/seo";

export const metadata = pageMeta({
  title: "Функции: такси, онлайн плащане, график и присъствия | MyTeam7",
  description: "Какво прави MyTeam7: такси и онлайн плащане, автоматични напомняния, график на тренировки и мачове, присъствия, клубна NFC карта, отстъпки и отчети.",
  path: "/funkcii",
});

const CRUMBS = [{ name: "Функции", path: "/funkcii" }];

export default function FeaturesPage() {
  return (
    <>
      <JsonLd data={breadcrumbs(CRUMBS)} />
      <PageHero eyebrow="Функции" title="Всичко за управлението на клуба – в един екран" lead="MyTeam7 поема рутината – таксите, напомнянията, графика и присъствията, за да остане повече време за тренировки." crumbs={CRUMBS} />
      <section className="s-section" style={{ paddingTop: 16 }}>
        <div className="s-wrap">
          <nav aria-label="Съдържание">
            <ul className="s-toc">
              {[...FEATURES, ...ADDONS].map((feature) => <li key={feature.id}><a href={`#${feature.id}`}>{feature.title}</a></li>)}
            </ul>
          </nav>
          <div className="s-split s-split--wide" style={{ marginTop: 48, alignItems: "start" }}>
            <div className="s-stack">
              {FEATURES.map((feature) => (
                <article key={feature.id} id={feature.id} className="s-feature">
                  <h2><span className="s-card-icon"><Icon name={feature.icon} /></span>{feature.title}</h2>
                  <p>{feature.how}</p>
                  <p className="s-feature-result"><strong>Резултат:</strong> {feature.result}</p>
                </article>
              ))}
            </div>
            <div className="s-stack" style={{ position: "sticky", top: 96 }}>
              <Phone src="/site/screens/payments.png" alt="Списък с децата и статуса на таксите в MyTeam7" />
            </div>
          </div>
        </div>
      </section>
      <section className="s-section s-section--alt" aria-labelledby="addons">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Допълнителни модули</p>
            <h2 id="addons">Включват се за клуба, когато имате нужда</h2>
          </div>
          <div className="s-grid s-grid--2">
            {ADDONS.map((feature) => (
              <article key={feature.id} id={feature.id} className="s-feature">
                <h2><span className="s-card-icon"><Icon name={feature.icon} /></span>{feature.title}</h2>
                <p>{feature.how}</p>
                <p className="s-feature-result"><strong>Резултат:</strong> {feature.result}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
      <CtaBand />
    </>
  );
}
