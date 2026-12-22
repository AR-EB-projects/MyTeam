"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { isAnalyticsPath, saveAnalyticsConsent, useAnalyticsConsent } from "@/lib/cookieConsent";
import "./GDPRConsent.css";

export const GDPRConsent: React.FC = () => {
    const pathname = usePathname();
    const consent = useAnalyticsConsent();

    // The choice is only about analytics, so ask only where analytics can run.
    if (!isAnalyticsPath(pathname) || pathname === "/privacy" || pathname === "/terms") return null;
    if (consent !== null) return null;

    return (
        <div className="gdpr-overlay">
            <div className="gdpr-container fade-in">
                <div className="gdpr-content">
                    <div className="gdpr-icon">
                        <svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
                        </svg>
                    </div>
                    <h2 className="text-green-accent">Защита на данните</h2>
                    <p>
                        Това приложение използва локално съхранение и бисквитки, необходими за неговата работа.
                    </p>
                    <p>
                        Ако приемете, ще използваме и Microsoft Clarity, която записва как се ползват публичните страници на сайта, за да ги подобряваме. Ако откажете, всичко работи по същия начин. Можете да промените избора си от „Настройки за бисквитки“ най-долу на началната страница.
                    </p>
                    <p className="text-secondary text-small">
                        Повече информация:{" "}
                        <Link href="/privacy" className="legal-link" target="_blank" rel="noopener noreferrer">Политика за поверителност</Link> и{" "}
                        <Link href="/terms" className="legal-link" target="_blank" rel="noopener noreferrer">Общи условия</Link>.
                    </p>
                    <div className="gdpr-actions">
                        <button type="button" onClick={() => saveAnalyticsConsent("rejected")} className="btn btn-primary w-full">
                            Откажи
                        </button>
                        <button type="button" onClick={() => saveAnalyticsConsent("accepted")} className="btn btn-primary w-full">
                            Приемам
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
