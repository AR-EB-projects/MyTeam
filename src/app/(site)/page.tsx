import Image from "next/image";
import Link from "next/link";
import { ArrowRight, BellRing, CalendarDays, Check, CircleCheck, Nfc, Percent, UserCheck, UserX } from "lucide-react";
import { BRAND, CONTACT, TRIAL_DAYS } from "./_site/config";
import { SITE_URL } from "./_site/siteUrl.server";
import { DEFINITION, FAQ, FEATURES, STEPS } from "./_site/content";
import { FaqList, Phone, Pitch, Ticker } from "./_site/Blocks";
import { ClubMap } from "./_site/ClubMap";
import { CLUBS, CLUB_CITIES, CLUB_SPORTS, type Club } from "./_site/clubs";
import { Icon } from "./_site/Icon";
import { LeadForm } from "./_site/LeadForm";
import { JsonLd, ORGANIZATION_ID, pageMeta } from "./_site/seo";
import { VideoButton } from "./_site/VideoButton";
import { VisitTracker } from "./_site/VisitTracker";

export const metadata = pageMeta({
  title: "Софтуер за спортен клуб: такси, график и присъствия | MyTeam7",
  description: "MyTeam7 следи таксите и онлайн плащанията, напомня на родителите, води графика и присъствията и дава клубна NFC карта с отстъпки. 30 дни безплатно.",
  path: "/",
});

const PARTNERS = [
  { name: "Sport Depot", logo: "/sd-logo.webp", deal: "−10% отстъпка" },
  { name: "Мебели НИКО", logo: "/niko-logo.webp" },
  { name: "Dalida Dance Show", logo: "/dalida-logo.webp" },
  { name: "Inline Body", logo: "/idb-logo.svg" },
];

/** Notifications that pop up around the phones in the hero (decoration, invented names). */
const FLOATS = [
  { icon: <CircleCheck size={18} />, text: "Таксата е платена" },
  { icon: <BellRing size={18} />, text: "Тренировка утре, 18:00" },
  { icon: <UserCheck size={18} />, text: "Алекс: Присъствам" },
  { icon: <UserX size={18} />, text: "Борис: Отсъствам – болест" },
  { icon: <CalendarDays size={18} />, text: "Нов мач: събота, 10:00" },
  { icon: <Percent size={18} />, text: "−10% в Sport Depot" },
];

const COMPARE = [
  ["Списъци на хартия и в Excel", "Всичко на едно място, от телефона"],
  ["Таксите се проверяват ръчно", "Виждате веднага кой е платил"],
  ["Графикът се губи във Viber", "Един актуален график за всички"],
  ["Родителите нямат полза от клуба", "Клубна карта с отстъпки при партньори"],
];

const software = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: BRAND,
  url: `${SITE_URL}/`,
  applicationCategory: "BusinessApplication",
  applicationSubCategory: "Софтуер за управление на спортен клуб",
  operatingSystem: "Web, iOS, Android",
  inLanguage: "bg",
  description: DEFINITION,
  featureList: FEATURES.map((feature) => feature.title),
  publisher: { "@id": ORGANIZATION_ID },
};

/** Clubs shown first; the rest open with "Виж всички". */
const FEATURED_SLUGS = ["lokomotiv", "volley", "marek"];
const FEATURED = FEATURED_SLUGS.flatMap((slug) => CLUBS.filter((club) => club.slug === slug));
const OTHERS = CLUBS.filter((club) => !FEATURED_SLUGS.includes(club.slug));

function ClubItem({ club }: { club: Club }) {
  return (
    <li>
      <Image src={`/site/clubs/${club.slug}.png`} alt="" width={64} height={64} />
      <span><b>{club.name}</b><small>{club.sport}{club.city ? ` · ${club.city}` : ""}</small></span>
    </li>
  );
}

/** Small drawn previews of the app inside the feature tiles (decoration only). */
function Preview({ id }: { id: string }) {
  switch (id) {
    case "taksi":
      return (
        <div className="s-mini s-mini-list" aria-hidden="true">
          <span><b>Алекс П.</b><i className="ok">Платено</i></span>
          <span><b>Борис И.</b><i className="ok">Платено</i></span>
          <span><b>Андрей Н.</b><i className="warn">Напомняне</i></span>
        </div>
      );
    case "napomnyania":
      return (
        <div className="s-mini s-mini-push" aria-hidden="true">
          <BellRing size={18} />
          <span><b>{BRAND}</b>Напомняне: таксата за януари. Платете онлайн.</span>
        </div>
      );
    case "grafik":
      return (
        <div className="s-mini s-mini-week" aria-hidden="true">
          {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"].map((day, index) => (
            <span key={day} className={index === 1 || index === 3 ? "on" : index === 5 ? "match" : ""}>{day}</span>
          ))}
        </div>
      );
    case "prisastvia":
      return (
        <div className="s-mini s-mini-bars" aria-hidden="true">
          {[70, 85, 60, 95, 80, 90].map((value, index) => <span key={index} style={{ height: `${value}%` }} />)}
        </div>
      );
    case "otstapki":
      return <div className="s-mini s-mini-deal" aria-hidden="true"><b>−10%</b><span>Sport Depot</span></div>;
    default:
      return null;
  }
}

export default function HomePage() {
  const tiles = FEATURES.filter((feature) => feature.id !== "karta");
  return (
    <>
      <VisitTracker />
      <JsonLd data={software} />

      <section className="s-hero s-hero--stadium">
        <Pitch />
        <div className="s-wrap s-hero-grid">
          <div className="s-hero-copy">
            <p className="s-kicker"><span>Софтуер за спортни клубове и школи</span></p>
            <h1 className="s-display">
              Целият клуб.<br /><span className="s-accent">В един екран.</span>
            </h1>
            <p className="s-lead">
              Такси и онлайн плащане, напомняния към родителите, график, присъствия и клубна NFC карта с отстъпки – без хартия и без хаос във Viber.
            </p>
            <div className="s-hero-actions">
              <Link href="#demo" className="s-btn s-btn--primary s-btn--lg">Безплатно демо <ArrowRight size={18} aria-hidden="true" /></Link>
              <VideoButton />
            </div>
            <ul className="s-trust">
              <li><CircleCheck size={18} aria-hidden="true" /> {TRIAL_DAYS} дни безплатно</li>
              <li><CircleCheck size={18} aria-hidden="true" /> Без обвързване</li>
              <li><CircleCheck size={18} aria-hidden="true" /> Оферта до 24 часа</li>
            </ul>
          </div>
          <div className="s-hero-visual" aria-label="Примерни екрани на приложението">
            <Phone className="s-phone--back" src="/site/screens/member.png" alt="Профилът на детето, който вижда родителят" priority />
            <Phone className="s-phone--front" src="/site/screens/payments.png" alt="Списък с децата и платените такси в MyTeam7" priority />
            {FLOATS.map((item, index) => (
              <div key={item.text} className={`s-float s-float--${index + 1}`} aria-hidden="true">{item.icon} {item.text}</div>
            ))}
          </div>
        </div>
      </section>

      <Ticker items={["Такси", "Онлайн плащане", "Напомняния", "График", "Присъствия", "NFC карта", "Отстъпки", "Отчети"]} />

      <section className="s-section" aria-labelledby="what">
        <div className="s-wrap s-statement">
          <p className="s-eyebrow">Какво е {BRAND}?</p>
          <h2 id="what" className="s-display s-display--md">По-малко администрация.<br /><span className="s-accent">Повече тренировки.</span></h2>
          <p className="s-lead">{DEFINITION}</p>
        </div>
      </section>


      <section className="s-section s-section--alt" aria-labelledby="clubs">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Клубове с {BRAND}</p>
            <h2 id="clubs" className="s-display s-display--md">{CLUBS.length} клуба. {CLUB_SPORTS.length} спорта.<br /><span className="s-accent">Цяла България.</span></h2>
          </div>
          <ul className="s-stats" aria-label="Накратко">
            <li><b>{CLUBS.length}</b><span>клуба</span></li>
            <li><b>{CLUB_SPORTS.length}</b><span>спорта</span></li>
            <li><b>{CLUB_CITIES.length}</b><span>града</span></li>
          </ul>
          <ClubMap />
          <ul className="s-clubs">{FEATURED.map((club) => <ClubItem key={club.slug} club={club} />)}</ul>
          <details className="s-clubs-more">
            <summary><span className="s-more-open">Виж всички {CLUBS.length} клуба</span><span className="s-more-close">Скрий</span></summary>
            <ul className="s-clubs">{OTHERS.map((club) => <ClubItem key={club.slug} club={club} />)}</ul>
          </details>
        </div>
      </section>

      <section className="s-section s-section--tight" aria-labelledby="features">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Функции</p>
            <h2 id="features" className="s-display s-display--md">Всичко, от което клубът има нужда всеки ден</h2>
          </div>
          <div className="s-bento">
            {tiles.map((feature, index) => (
              <Link key={feature.id} href={`/funkcii#${feature.id}`} className={`s-tile s-reveal${index === 0 ? " s-tile--wide" : ""}`}>
                <span className="s-tile-no" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                <span className="s-card-icon"><Icon name={feature.icon} /></span>
                <h3>{feature.title}</h3>
                <p>{feature.short}</p>
                <Preview id={feature.id} />
              </Link>
            ))}
          </div>
          <p style={{ marginTop: 24 }}><Link href="/funkcii" className="s-card-more">Всички функции подробно <ArrowRight size={16} aria-hidden="true" /></Link></p>
        </div>
      </section>

      <section className="s-section s-band" aria-labelledby="card">
        <div className="s-wrap s-split">
          <div>
            <p className="s-eyebrow">За родителите</p>
            <h2 id="card" className="s-display s-display--md">Една карта.<br /><span className="s-accent">Всичко за детето.</span></h2>
            <p className="s-lead">Родителят допира клубната карта до телефона и вижда плащанията, присъствията и графика. Без приложение за изтегляне.</p>
            <ul className="s-checklist">
              <li><Check size={20} aria-hidden="true" /> Известия за таксите и съобщенията на клуба.</li>
              <li><Check size={20} aria-hidden="true" /> Отстъпки при партньори с клубната карта.</li>
              <li><Check size={20} aria-hidden="true" /> Работи на iPhone и Android.</li>
            </ul>
            <p style={{ marginTop: 20 }}><Link href="/za-roditeli" className="s-card-more">Как работи за родителите <ArrowRight size={16} aria-hidden="true" /></Link></p>
          </div>
          <div className="s-nfc" aria-hidden="true">
            <div className="s-nfc-card">
              <Image src="/myteam-logo.webp" alt="" width={110} height={36} />
              <span className="s-nfc-title">Клубна карта</span>
              <span className="s-nfc-club">СК Звезда · 2026</span>
              <Nfc className="s-nfc-icon" size={34} />
            </div>
            <span className="s-nfc-wave" /><span className="s-nfc-wave s-nfc-wave--2" /><span className="s-nfc-wave s-nfc-wave--3" />
            <Phone className="s-nfc-phone" src="/site/screens/member.png" alt="" />
          </div>
        </div>
      </section>

      <section className="s-section" aria-labelledby="compare">
        <div className="s-wrap">
          <div className="s-scoreboard" role="img" aria-label={`Без ${BRAND} 0, с ${BRAND} 4`}>
            <span className="s-score-team">Без {BRAND}</span>
            <span className="s-score-value">0 : 4</span>
            <span className="s-score-team s-accent">С {BRAND}</span>
          </div>
          <h2 id="compare" className="s-visually-hidden">Преди и след {BRAND}</h2>
          <div className="s-compare">
            <div className="s-compare-before">
              <h3>Без {BRAND}</h3>
              <ul>{COMPARE.map(([before]) => <li key={before}><span aria-hidden="true">✕</span> {before}</li>)}</ul>
            </div>
            <div className="s-compare-after">
              <h3>С {BRAND}</h3>
              <ul>{COMPARE.map(([, after]) => <li key={after}><Check size={20} aria-hidden="true" /> {after}</li>)}</ul>
            </div>
          </div>
        </div>
      </section>

      <section className="s-section s-section--alt" aria-labelledby="start">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Как започвате</p>
            <h2 id="start" className="s-display s-display--md">Три стъпки до дигитален клуб</h2>
          </div>
          <ol className="s-steps">
            {STEPS.map((step) => <li key={step.title} className="s-reveal"><h3>{step.title}</h3><p>{step.text}</p></li>)}
          </ol>
        </div>
      </section>

      <section className="s-section" aria-labelledby="sports">
        <div className="s-wrap s-split">
          <div>
            <h2 id="sports" className="s-display s-display--md">{CLUB_SPORTS.length} спорта вече използват {BRAND}</h2>
            <p className="s-lead">Това са спортовете на клубовете, които работят с {BRAND} днес. Системата е подходяща и за всяка друга школа с групи и месечни такси – гимнастика, баскетбол, тенис, танцови школи и други.</p>
          </div>
          <ul className="s-chips s-chips--big">{CLUB_SPORTS.map((sport) => <li key={sport}>{sport}</li>)}</ul>
        </div>
      </section>

      <section className="s-section s-section--alt" aria-labelledby="partners">
        <div className="s-wrap">
          <div className="s-section-head">
            <p className="s-eyebrow">Партньори</p>
            <h2 id="partners" className="s-display s-display--md">Клубната карта носи отстъпки</h2>
          </div>
          <ul className="s-partners">
            {PARTNERS.map((partner) => (
              <li key={partner.name}>
                <Image src={partner.logo} alt="" width={160} height={56} />
                <span>{partner.name}</span>
                {partner.deal && <span className="s-partner-deal">{partner.deal}</span>}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="s-section" aria-labelledby="faq">
        <div className="s-wrap" style={{ maxWidth: 860 }}>
          <div className="s-section-head s-section-head--center">
            <h2 id="faq" className="s-display s-display--md">Често задавани въпроси</h2>
          </div>
          <FaqList items={FAQ.slice(1, 7)} />
          <p style={{ marginTop: 20, textAlign: "center" }}><Link href="/vaprosi" className="s-card-more">Всички въпроси <ArrowRight size={16} aria-hidden="true" /></Link></p>
        </div>
      </section>

      <section className="s-section s-demo-section" id="demo" aria-labelledby="demo-title" style={{ scrollMarginTop: 72 }}>
        <span id="Контакт" aria-hidden="true" />
        <div className="s-wrap s-demo">
          <div>
            <p className="s-eyebrow">Безплатно демо</p>
            <h2 id="demo-title" className="s-display s-display--md">Вижте {BRAND} за Вашия клуб</h2>
            <ul className="s-demo-points">
              <li><CircleCheck size={20} aria-hidden="true" /> Кратък видео разговор, в удобно за Вас време.</li>
              <li><CircleCheck size={20} aria-hidden="true" /> Детайлна оферта до 24 часа.</li>
              <li><CircleCheck size={20} aria-hidden="true" /> {TRIAL_DAYS} дни безплатно, без обвързване.</li>
            </ul>
            <p className="s-demo-contact">Предпочитате телефон? <a href={CONTACT.phoneHref}>{CONTACT.phone}</a> или <a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a></p>
          </div>
          <LeadForm />
        </div>
      </section>
    </>
  );
}
