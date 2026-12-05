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
      className="overflow-x-auto hide-scroll w-full max-w-full min-w-0 px-2 select-none"
      onMouseDown={drag.onMouseDown}
      onMouseMove={drag.onMouseMove}
      onMouseUp={drag.onMouseUp}
      onMouseLeave={drag.onMouseLeave}
      onClickCapture={drag.onClickCapture}
    >
      <div className="flex gap-4 min-w-0 py-2">
        {items.map((auction) => (
          <div key={auction._id} className="w-72 sm:w-80 flex-shrink-0 max-w-full">
            <AuctionCard auction={auction} onClick={() => onSelect?.(auction)} />
          </div>
        ))}
      </div>
    </div>
  );
}
