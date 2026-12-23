import { Check } from "lucide-react";
import { CtaBand, FaqList, PageHero, Phone } from "../_site/Blocks";
import { FAQ } from "../_site/content";
import { JsonLd, breadcrumbs, pageMeta } from "../_site/seo";

export const metadata = pageMeta({
  title: "За родители: клубна карта, плащания и известия | MyTeam7",
  description: "Как родителите използват MyTeam7: допират клубната карта до телефона, виждат плащанията, присъствията и графика на детето и получават известия и отстъпки.",
  path: "/za-roditeli",
});

const CRUMBS = [{ name: "За родители", path: "/za-roditeli" }];
const PARENT_FAQ = FAQ.filter((item) => /родител|NFC|известия|отстъпки|данните/.test(item.q));

const howTo = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "Как родителят отваря профила на детето с клубната карта",
  step: [
    { "@type": "HowToStep", name: "Отключете телефона", text: "На Android проверете, че NFC е включен в настройките. На iPhone XS и по-нов не е нужна настройка." },
    { "@type": "HowToStep", name: "Допрете картата", text: "Допрете клубната карта до горната част на гърба на телефона (iPhone) или до средата (Android)." },
    { "@type": "HowToStep", name: "Отворете профила", text: "Натиснете известието или линка, който се появява. Отваря се профилът на детето в браузъра." },
    { "@type": "HowToStep", name: "Добавете на началния екран", text: "От менюто на браузъра изберете „Добавяне към началния екран“. Така профилът се отваря като приложение и получавате известия." },
  ],
};

export default function ParentsPage() {
  return (
    <>
      <JsonLd data={breadcrumbs(CRUMBS)} />
      <JsonLd data={howTo} />
      <PageHero eyebrow="За родители" title="Всичко за детето в клуба – с едно докосване на картата" lead="Плащания, присъствия, график и известия – без приложение за изтегляне." crumbs={CRUMBS} />
      <section className="s-section" style={{ paddingTop: 16 }}>
        <div className="s-wrap s-split">
          <div>
            <h2>Какво вижда родителят</h2>
            <ul className="s-checklist">
              <li><Check size={20} aria-hidden="true" /> Таксите – платени и предстоящи, и онлайн плащане, ако клубът го е включил.</li>
              <li><Check size={20} aria-hidden="true" /> Присъствията на детето по тренировки.</li>
              <li><Check size={20} aria-hidden="true" /> Графика на тренировките и мачовете на групата.</li>
              <li><Check size={20} aria-hidden="true" /> Известия за таксите и съобщенията на клуба.</li>
              <li><Check size={20} aria-hidden="true" /> Отстъпките при партньорите с клубната карта.</li>
            </ul>
          </div>
          <Phone src="/site/screens/member.png" alt="Профил на дете в MyTeam7, както го вижда родителят" />
        </div>
      </section>
      <section className="s-section s-section--alt" aria-labelledby="howto">
        <div className="s-wrap">
          <div className="s-section-head">
            <h2 id="howto">Как се отваря профилът с картата</h2>
          </div>
          <ol className="s-steps" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
            {howTo.step.map((step) => <li key={step.name}><h3>{step.name}</h3><p>{step.text}</p></li>)}
          </ol>
          <p className="s-muted" style={{ marginTop: 20 }}>Телефонът няма NFC? Клубът ще Ви изпрати личния линк към профила на детето.</p>
        </div>
      </section>
      <section className="s-section" aria-labelledby="parents-faq">
        <div className="s-wrap" style={{ maxWidth: 860 }}>
          <h2 id="parents-faq" style={{ marginBottom: 24 }}>Въпроси на родителите</h2>
          <FaqList items={PARENT_FAQ} />
        </div>
      </section>
      <CtaBand title="Искате това за клуба на детето си?" />
    </>
  );
}
