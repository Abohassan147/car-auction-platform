import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getCarGalleryFallback, resolveCarImages } from '../../utils/imageFallbacks';

/**
 * Main image plus thumbnail strip. Mount it with `key={auctionId}` so the selection
 * resets when the route changes. A thumbnail is a button with nothing but a picture
 * in it, so each one says in words which photo it shows.
 * @param {Object} props
 * @param {object} props.car
 * @param {string} props.alt
 */
export default function AuctionGallery({ car, alt }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(0);
  const images = resolveCarImages(car.images);
  const gallery = images.length ? images : getCarGalleryFallback();
  const current = Math.min(selected, gallery.length - 1);
  const mainImage = gallery[current] || gallery[0];
  return (
    <div className="space-y-3 min-w-0">
      <div className="rounded-3xl border border-white/10 bg-slate-900/70 shadow-2xl overflow-hidden min-w-0">
        <img src={mainImage} alt={alt} className="object-cover w-full max-w-full max-h-[440px] h-auto" />
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1 hide-scroll min-w-0 max-w-full">
        {gallery.map((img, idx) => (
          <button
            key={img + idx}
            type="button"
            onClick={() => setSelected(idx)}
            aria-label={t('auctionDetail.gallery.showPhoto', { number: idx + 1, total: gallery.length })}
            aria-current={idx === current ? 'true' : undefined}
            className={`h-16 w-24 shrink-0 rounded-xl overflow-hidden border transition ${idx === current ? 'border-cyan-400 shadow-md' : 'border-white/10 hover:border-white/40'}`}
          >
            <img src={img} alt="" className="h-full w-full object-cover" />
          </button>
        ))}
      </div>
    </div>
  );
}
