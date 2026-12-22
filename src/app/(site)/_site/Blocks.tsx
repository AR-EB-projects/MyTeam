import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { Faq } from "./content";
import { TRIAL_DAYS } from "./config";

/** A real app screen in a phone frame. Screens use invented example data. */
export function Phone({ src, alt, priority = false, className = "" }: { src: string; alt: string; priority?: boolean; className?: string }) {
  return (
    <figure className={`s-phone ${className}`}>
      <Image src={src} alt={alt} width={390} height={844} sizes="(max-width: 700px) 60vw, 300px" priority={priority} />
    </figure>
  );
}

export function FaqList({ items, headingLevel = 3 }: { items: Faq[]; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className="s-faq">
      {items.map((item) => (
        <details key={item.q}>
          <summary><Heading className="s-faq-q">{item.q}</Heading><ChevronDown size={20} aria-hidden="true" /></summary>
          <p>{item.a}</p>
        </details>
      ))}
    </div>
  );
}

export function CtaBand({ title = "Вижте MyTeam7 за Вашия клуб" }: { title?: string }) {
  return (
    <section className="s-section">
      <div className="s-wrap">
        <div className="s-cta">
          <h2 className="s-display s-display--md">{title}</h2>
          <p>Ще Ви покажем системата на кратък видео разговор. Първите {TRIAL_DAYS} дни са безплатни и без обвързване.</p>
          <Link href="/#demo" className="s-btn s-btn--primary s-btn--lg">Заявете безплатно демо <ArrowRight size={18} aria-hidden="true" /></Link>
        </div>
      </div>
    </section>
  );
}

export function PageHero({ eyebrow, title, lead, crumbs }: { eyebrow: string; title: string; lead: string; crumbs: { name: string; path: string }[] }) {
  return (
    <section className="s-page-hero">
      <Pitch compact />
      <div className="s-wrap">
        <nav aria-label="Пътека" className="s-crumbs">
          <ol>
            <li><Link href="/">Начало</Link></li>
            {crumbs.map((item, index) => (
              <li key={item.path}>{index === crumbs.length - 1 ? <span aria-current="page">{item.name}</span> : <Link href={item.path}>{item.name}</Link>}</li>
            ))}
          </ol>
        </nav>
        <p className="s-eyebrow">{eyebrow}</p>
        <h1 className="s-display s-display--md">{title}</h1>
        <p className="s-lead">{lead}</p>
      </div>
    </section>
  );
}

/** Night stadium drawn in CSS and SVG: floodlights, grass stripes and pitch lines. Decoration only. */
export function Pitch({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`s-pitch${compact ? " s-pitch--compact" : ""}`} aria-hidden="true">
      <span className="s-light s-light--l" />
      <span className="s-light s-light--r" />
      <div className="s-pitch-plane">
        <svg viewBox="0 0 680 1050" preserveAspectRatio="none">
          <g fill="none" stroke="rgba(255,255,255,.55)" strokeWidth="4">
            <rect x="20" y="20" width="640" height="1010" />
            <line x1="20" y1="525" x2="660" y2="525" />
            <circle cx="340" cy="525" r="92" />
            <rect x="138" y="20" width="404" height="165" />
            <rect x="248" y="20" width="184" height="55" />
            <rect x="138" y="865" width="404" height="165" />
            <rect x="248" y="975" width="184" height="55" />
          </g>
        </svg>
      </div>
    </div>
  );
}

/** A moving strip of words, like the boards around a pitch. */
export function Ticker({ items }: { items: string[] }) {
  const row = items.map((item) => <span key={item}>{item}<i>◆</i></span>);
  return (
    <div className="s-ticker" aria-hidden="true">
      <div className="s-ticker-track">{row}{row}</div>
    </div>
  );
}
