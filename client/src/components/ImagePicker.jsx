import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readFilesAsDataUrls } from '../utils/uploadImages';

/**
 * Picks images for a listing, a car edit or a ticket: file input, optional URL
 * input, thumbnail grid with remove (and optional zoom) buttons, capped at `max`.
 * Holds no state of its own beyond the URL draft; the caller owns `images`.
 *
 * @param {Object} props
 * @param {string[]} props.images - Current references (previews, keys or URLs).
 * @param {(next: string[]) => void} props.onChange
 * @param {number} props.max
 * @param {boolean} [props.allowUrl] - Show the "paste an image URL" row.
 * @param {Function} [props.onPreview] - When set, each thumbnail gets a zoom button calling it.
 * @param {('light'|'dark'|'compact')} [props.variant] - compact: small thumbnails, no header (tickets).
 */
export default function ImagePicker({ images = [], onChange, max, allowUrl = false, onPreview, variant = 'light' }) {
  const { t } = useTranslation();
  const [urlDraft, setUrlDraft] = useState('');
  const remaining = Math.max(0, max - images.length);
  const dark = variant === 'dark';
  const compact = variant === 'compact';
  const muted = dark ? 'text-slate-400' : 'text-slate-600 dark:text-slate-300';

  const addImages = (next) => {
    if (!next.length) return;
    onChange([...images, ...next].slice(0, max));
  };

  const onFiles = async (e) => {
    // Copy first: clearing the input empties its live FileList.
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!remaining) return;
    addImages(await readFilesAsDataUrls(files, remaining));
  };

  const removeAt = (idx) => onChange(images.filter((_, i) => i !== idx));

  const thumbnails = images.length > 0 && (
    <div className={compact ? 'flex flex-wrap gap-2' : 'grid grid-cols-2 sm:grid-cols-3 gap-3'}>
      {images.map((img, idx) => (
        <div
          key={img + idx}
          className={compact
            ? 'relative h-12 w-12 rounded-lg overflow-hidden border border-gray-300'
            : `relative group rounded-xl overflow-hidden border ${dark ? 'border-white/10 bg-slate-800/60' : 'border-gray-200'}`}
        >
          {onPreview && (
            <button
              type="button"
              onClick={() => onPreview(img)}
              className="absolute top-1 start-1 z-10 rounded-full bg-black/60 text-white text-xs px-2 py-1 border border-white/20 hover:bg-black/80"
              aria-label={t('a11y.shell.viewImage', { index: idx + 1 })}
            >
              <span aria-hidden="true">⤢</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => removeAt(idx)}
            className={compact
              ? 'absolute -top-1 -end-1 h-5 w-5 rounded-full bg-black/70 text-white text-[10px] flex items-center justify-center'
              : 'absolute top-1 end-1 z-10 rounded-full bg-black/70 text-red-100 text-xs px-2 py-1 border border-red-400/60 hover:bg-black/90'}
            title={t('common.remove')}
            aria-label={t('a11y.shell.removeImage', { index: idx + 1 })}
          >
            <span aria-hidden="true">×</span>
          </button>
          <img
            src={img}
            alt={t('a11y.shell.imageAlt', { index: idx + 1 })}
            className={compact ? 'h-full w-full object-cover' : `h-28 w-full object-cover ${onPreview ? 'cursor-pointer' : ''}`}
            onClick={onPreview ? () => onPreview(img) : undefined}
          />
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-3">
      {!compact && (
        <div className="flex items-center justify-between">
          <span className={`text-sm ${dark ? 'text-slate-300' : 'text-slate-800 dark:text-slate-100'}`}>{t('createAuction.images')}</span>
          <span className={`text-xs ${muted}`}>{images.length}/{max}</span>
        </div>
      )}
      {allowUrl && (
        <div className="flex gap-2">
          <input
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder={t('createAuction.pasteImageUrl')}
            aria-label={t('createAuction.pasteImageUrl')}
            className="flex-1 border rounded-lg px-3 py-2 bg-white text-black"
          />
          <button
            type="button"
            onClick={() => {
              const value = urlDraft.trim();
              if (!value || !remaining) return;
              addImages([value]);
              setUrlDraft('');
            }}
            className="px-4 py-2 rounded-lg bg-gray-900 text-white disabled:opacity-60"
            disabled={!urlDraft.trim() || !remaining}
          >
            {t('createAuction.addUrl')}
          </button>
        </div>
      )}
      {compact && thumbnails}
      <div className="flex flex-wrap items-center gap-3">
        {/* The file input stays focusable (visually hidden, not display:none) so the
            keyboard can reach it; the label shows the focus ring for it. */}
        <label className={`inline-flex min-h-tap items-center gap-2 px-3 py-2 border rounded-lg text-sm cursor-pointer focus-within:ring-2 ${dark ? 'border-dashed border-slate-600 hover:border-cyan-400 focus-within:ring-cyan-400' : 'border-dashed border-gray-400 hover:border-blue-500 focus-within:ring-blue-500'}`}>
          <input type="file" accept="image/*" multiple className="sr-only" onChange={onFiles} disabled={!remaining} />
          <span className={`${dark ? 'text-cyan-300' : compact ? 'text-blue-600' : 'text-blue-600 dark:text-cyan-300'} font-semibold`}>{t('createAuction.upload')}</span>
          {!compact && <span className={`text-xs ${muted}`}>{t('createAuction.base64Preview')}</span>}
        </label>
        {!compact && images.length === 0 && <div className={`text-xs ${muted}`}>{t('createAuction.noImagesYet')}</div>}
      </div>
      {!compact && thumbnails}
    </div>
  );
}
