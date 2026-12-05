import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatMonthYear } from './liveSignals';

/** One badge: a tick when it certifies something, then the words. */
function Badge({ tone, tick = false, to, children }) {
  const content = (
    <>
      {tick && <span aria-hidden="true">✔</span>}
      <span className="truncate">{children}</span>
    </>
  );
  return (
    <li className="min-w-0 max-w-full">
      {to ? (
        <Link to={to} className={`${tone} underline-offset-2 hover:underline`}>{content}</Link>
      ) : (
        <span className={tone}>{content}</span>
      )}
    </li>
  );
}

/**
 * What a buyer may know about the seller and the car before bidding: a verified
 * dealer (with a link to their page) or a person whose identity was checked, a car
 * whose details were checked against the national registry, how many sales the
 * seller completed here and since when they have an account. Each line appears only
 * when it is true. Under them, the one thing every bidder should know about money:
 * the price of the car never passes through the site.
 *
 * @param {Object} props
 * @param {object} props.facts - From useAuctionDetail: `dealer`, `sellerTrust`, `car`.
 */
export default function SellerPanel({ facts }) {
  const { t, i18n } = useTranslation();
  const { dealer, sellerTrust, car } = facts;
  const identityVerified = !dealer && Boolean(sellerTrust?.identityVerified);
  const registryVerified = Boolean(car?.governmentVerified);
  const completedSales = Number(sellerTrust?.completedSales) || 0;
  const memberSince = formatMonthYear(sellerTrust?.memberSince, i18n.language);
  const hasBadges = Boolean(dealer) || identityVerified || registryVerified || completedSales > 0 || Boolean(memberSince);

  return (
    <section aria-labelledby="seller-panel-title" className="rounded-2xl border border-white/5 bg-white/5 p-3 space-y-2 min-w-0">
      <h2 id="seller-panel-title" className="text-xs uppercase tracking-[0.2em] text-ink-faint">
        {t('auctionDetail.seller.title')}
      </h2>
      {hasBadges && (
        <ul role="list" className="flex flex-wrap gap-2 min-w-0">
          {dealer && (
            <Badge tone="ui-badge-success" tick to={dealer.id ? `/dealers/${dealer.id}` : undefined}>
              {t('auctionDetail.verifiedDealer', { name: dealer.businessName })}
            </Badge>
          )}
          {identityVerified && (
            <Badge tone="ui-badge-success" tick>{t('auctionDetail.seller.identityVerified')}</Badge>
          )}
          {registryVerified && (
            <Badge tone="ui-badge-info" tick>{t('auctionDetail.seller.registryVerified')}</Badge>
          )}
          {completedSales > 0 && (
            <Badge tone="ui-badge-neutral">{t('auctionDetail.seller.completedSales', { count: completedSales })}</Badge>
          )}
          {memberSince && (
            <Badge tone="ui-badge-neutral">{t('auctionDetail.seller.memberSince', { date: memberSince })}</Badge>
          )}
        </ul>
      )}
      <p className="text-xs text-ink-faint break-words">{t('auctionDetail.seller.directPayment')}</p>
    </section>
  );
}
