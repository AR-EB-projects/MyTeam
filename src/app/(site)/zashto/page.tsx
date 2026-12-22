import { CtaBand, PageHero } from "../_site/Blocks";
import { JsonLd, breadcrumbs, pageMeta } from "../_site/seo";

export const metadata = pageMeta({
  title: "За нас: историята на MyTeam7",
  description: "MyTeam7 е създаден от хора с 10 години опит в професионалния футбол и в управлението на танцова школа, за да сложи край на хаоса в администрацията на клубовете.",
  path: "/zashto",
});

const CRUMBS = [{ name: "За нас", path: "/zashto" }];

export default function AboutPage() {
  return (
    <>
      <JsonLd data={breadcrumbs(CRUMBS)} />
      <PageHero eyebrow="Историята зад продукта" title="Вдъхновен от терена, създаден от практици" lead="MyTeam7 е направен от хора, които сами са управлявали клуб – и са били там, където сте Вие сега." crumbs={CRUMBS} />
      <section className="s-section" style={{ paddingTop: 16 }}>
        <div className="s-wrap s-split" style={{ alignItems: "start" }}>
          <div className="s-prose">
            <p>MyTeam7 събира <strong>10 години опит в професионалния футбол</strong> (А група) и ежедневното управление на танцова школа в Пловдив – <strong>Dalida Dance</strong>.</p>
            <p>Продуктът е изграден заедно с треньор с десетилетен опит в елитния спорт, който познава административния хаос от първо лице. Неговият начин на работа е съчетан с реалните нужди на клубовете и школите.</p>
            <blockquote className="s-quote">
              „Бяхме в капана на хартиените дневници, изгубената информация и безкрайните Viber групи – и създадохме изход.“
              <footer>Екипът на MyTeam7</footer>
            </blockquote>
          </div>
          <figure className="s-phone" style={{ borderRadius: 26, padding: 0, overflow: "hidden" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/professional_pitch_history.webp" alt="Футболен терен" width={760} height={760} loading="lazy" style={{ width: "100%", aspectRatio: "1 / 1", objectFit: "cover" }} />
          </figure>
        </div>
      </section>
      <CtaBand title="Да направим и Вашия клуб по-подреден" />
    </>
  );
}
