import Image from "next/image";
import Link from "next/link";
import { CookieSettingsButton } from "@/components/GDPR/CookieSettingsButton";
import { BRAND, COMPANY, CONTACT, POWERED_BY } from "./config";
import { Nav } from "./Nav";
import { NAV } from "./navItems";

export function SiteHeader() {
  return (
    <header className="s-header">
      <div className="s-wrap s-header-row">
        <Link href="/" className="s-logo" aria-label={`${BRAND} – начало`}>
          <Image src="/myteam-logo.webp" alt="" width={120} height={40} priority />
        </Link>
        <Nav />
      </div>
    </header>
  );
}

export function SiteFooter() {
  const company = [COMPANY.name, COMPANY.eik && `ЕИК ${COMPANY.eik}`, COMPANY.address].filter(Boolean).join(" · ");
  return (
    <footer className="s-footer">
      <div className="s-wrap s-footer-grid">
        <div>
          <Image src="/myteam-logo.webp" alt={BRAND} width={120} height={40} />
          <p className="s-muted s-footer-about">Софтуер за управление на спортни клубове и школи. Направен в България.</p>
        </div>
        <nav aria-label="Страници">
          <h2 className="s-footer-title">Страници</h2>
          <ul>
            <li><Link href="/">Начало</Link></li>
            {NAV.map((item) => <li key={item.href}><Link href={item.href}>{item.label}</Link></li>)}
          </ul>
        </nav>
        <div>
          <h2 className="s-footer-title">Контакти</h2>
          <ul>
            <li><a href={CONTACT.phoneHref}>{CONTACT.phone}</a></li>
            <li><a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a></li>
            <li><a href={CONTACT.viberHref}>Viber</a></li>
          </ul>
        </div>
        <div>
          <h2 className="s-footer-title">Правна информация</h2>
          <ul>
            <li><Link href="/privacy">Политика за поверителност</Link></li>
            <li><Link href="/terms">Общи условия</Link></li>
            <li><CookieSettingsButton className="s-linklike" /></li>
          </ul>
        </div>
      </div>
      <div className="s-wrap s-footer-bottom">
        <span>© {new Date().getFullYear()} {BRAND}{company ? ` · ${company}` : ""}</span>
        {POWERED_BY && <span>Powered by {POWERED_BY}</span>}
      </div>
    </footer>
  );
}

/** Fixed bar on phones: the main action is always one tap away. */
export function MobileActions() {
  return (
    <nav className="s-mobile-actions" aria-label="Бърза връзка">
      <a href={CONTACT.phoneHref} className="s-btn s-btn--ghost">Обадете се</a>
      <Link href="/#demo" className="s-btn s-btn--primary">Безплатно демо</Link>
    </nav>
  );
}
