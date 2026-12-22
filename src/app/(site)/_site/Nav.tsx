"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { NAV } from "./navItems";


export function Nav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(pathname);
  // A new page closes the menu.
  if (open && openedAt !== pathname) { setOpen(false); }
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", close);
    document.body.classList.add("s-menu-open");
    return () => { document.removeEventListener("keydown", close); document.body.classList.remove("s-menu-open"); };
  }, [open]);

  return (
    <>
      <button type="button" className="s-menu-btn" aria-expanded={open} aria-controls="s-nav" aria-label={open ? "Затвори менюто" : "Отвори менюто"} onClick={() => { setOpenedAt(pathname); setOpen(!open); }}>
        {open ? <X size={24} aria-hidden="true" /> : <Menu size={24} aria-hidden="true" />}
      </button>
      <nav id="s-nav" className={`s-nav${open ? " s-nav--open" : ""}`} aria-label="Основно меню">
        <ul>
          {NAV.map((item) => (
            <li key={item.href}>
              <Link href={item.href} aria-current={pathname === item.href ? "page" : undefined} onClick={() => setOpen(false)}>{item.label}</Link>
            </li>
          ))}
        </ul>
        <Link href="/#demo" className="s-btn s-btn--primary s-nav-cta" onClick={() => setOpen(false)}>Безплатно демо</Link>
      </nav>
    </>
  );
}
