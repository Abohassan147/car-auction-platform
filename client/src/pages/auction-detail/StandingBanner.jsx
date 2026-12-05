import React from 'react';
import { useTranslation } from 'react-i18next';

// The warning counterpart of .ui-alert-success, from the same tokens.
const WARNING = 'rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm text-warning-soft';

/**
 * Where a signed-in viewer who has bid stands while the auction runs: leading, or
 * outbid. One banner, above the bid form. It is a status, so a screen reader hears
 * it change when someone takes the lead from them; the heading carries the meaning,
 * the colour only repeats it.
 *
 * @param {Object} props
 * @param {('leading'|'outbid'|null)} props.standing - From useAuctionDetail's facts.
 */
export default function StandingBanner({ standing }) {
  const { t } = useTranslation();
  const leading = standing === 'leading';
  return (
    <div role="status" className={standing ? (leading ? 'ui-alert-success' : WARNING) : 'sr-only'}>
      {standing && (
        <>
          <div className="flex items-center gap-2 font-bold">
            <span aria-hidden="true">{leading ? '✓' : '!'}</span>
            {t(leading ? 'auctionDetail.standing.leading' : 'auctionDetail.standing.outbid')}
          </div>
          <div className="mt-1">
            {t(leading ? 'auctionDetail.youAreLeading' : 'auctionDetail.youWereOutbid')}
          </div>
        </>
      )}
    </div>
  );
}
