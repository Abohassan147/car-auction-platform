import React from 'react';
import { useTranslation } from 'react-i18next';
import AuctionCard from './AuctionCard';
import useHorizontalDragScroll from '../hooks/useHorizontalDragScroll';

export default function ResultsCarousel({ items = [], onSelect }) {
  const { t } = useTranslation();
  const drag = useHorizontalDragScroll({ threshold: 5 });

  if (!items.length) {
    return <div className="text-sm text-muted-foreground bg-slate-900/60 border border-white/10 rounded-xl p-4">{t('home.noRecentResults')}</div>;
  }
  return (
    <div
      ref={drag.containerRef}
      className="overflow-x-auto overflow-y-hidden hide-scroll w-full max-w-full min-w-0 px-2 select-none cursor-grab active:cursor-grabbing [mask-image:linear-gradient(to_right,transparent,#000_28px,#000_calc(100%-28px),transparent)]"
      // A card is a link with a picture: without this the browser picks the link up
      // and drags a ghost of it instead of letting the row scroll.
      onDragStart={(e) => e.preventDefault()}
      onMouseDown={drag.onMouseDown}
      onMouseMove={drag.onMouseMove}
      onMouseUp={drag.onMouseUp}
      onMouseLeave={drag.onMouseLeave}
      onClickCapture={drag.onClickCapture}
    >
      <div className="flex gap-4 min-w-0 py-3">
        {items.map((auction) => (
          <div key={auction._id} className="w-72 sm:w-80 flex-shrink-0 max-w-full">
            <AuctionCard auction={auction} onClick={() => onSelect?.(auction)} />
          </div>
        ))}
      </div>
    </div>
  );
}
