import React from 'react';
import AuctionCard from './AuctionCard';

/**
 * Renders a titled, responsive grid of AuctionCard items with an optional heading and
 * subtitle. Shows an empty-state message when there are no items, otherwise lays cards
 * out in a 1/2/3-column responsive grid.
 *
 * @param {Object} props
 * @param {string} [props.title] - Section heading shown above the grid.
 * @param {string} [props.subtitle] - Small uppercase label shown above the title.
 * @param {Array<Object>} [props.items] - Auction records to render as cards.
 * @param {Function} [props.onSelect] - Called with the auction when a card is clicked.
 * @param {string} [props.emptyText] - Message shown when there are no items.
 * @param {('md'|'lg')} [props.size] - Card size variant passed through to AuctionCard.
 * @param {Function} [props.renderAction] - Optional renderer returning an action node per auction.
 */
export default function AuctionGrid({
  title,
  subtitle,
  items = [],
  onSelect,
  emptyText = 'No auctions found.',
  size,
  renderAction,
}) {
  return (
    <div className="space-y-3 min-w-0 w-full max-w-full">
      <div className="flex items-center justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground break-words">{subtitle}</p>
          <h3 className="text-xl sm:text-2xl font-bold text-foreground break-words">{title}</h3>
        </div>
      </div>
      {items.length === 0 ? (
        <div className="text-sm text-muted-foreground bg-slate-900/60 border border-white/5 rounded-xl p-4 break-words">{emptyText}</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5 min-w-0">
          {items.map((auction, index) => (
            <AuctionCard
              index={index}
              key={auction._id}
              auction={auction}
              size={size}
              action={renderAction ? renderAction(auction) : null}
              onClick={() => onSelect?.(auction)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
