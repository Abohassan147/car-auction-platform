import React from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

const LINKS = [
  { to: "/how-it-works", label: "footer.howItWorks" },
  { to: "/auctions", label: "footer.auctions" },
  { to: "/contact", label: "footer.contact" },
  { to: "/contact-support", label: "footer.contactSupport" },
  { to: "/terms", label: "footer.terms" },
  { to: "/privacy", label: "footer.privacy" },
  { to: "/accessibility", label: "footer.accessibility" },
];

/**
 * Renders the site footer: links to the pages a visitor looks for at the bottom
 * (how the site works, the auctions, support, the terms of use, the privacy policy and
 * the accessibility statement) and a localized copyright line showing
 * the current year. Takes no props.
 */
export default function Footer() {
  const { t } = useTranslation();
  return (
    <footer className="w-full max-w-full overflow-x-hidden bg-slate-900 text-muted-foreground text-center px-4 py-4 border-t border-white/10 space-y-2">
      <nav aria-label={t('footer.linksLabel')}>
        <ul role="list" className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1 text-sm">
          {LINKS.map((link) => (
            <li key={link.to}>
              <Link to={link.to} className="inline-flex min-h-tap items-center text-link hover:underline">
                {t(link.label)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <p>{t('footer.copyright', { year: new Date().getFullYear() })}</p>
    </footer>
  );
}
