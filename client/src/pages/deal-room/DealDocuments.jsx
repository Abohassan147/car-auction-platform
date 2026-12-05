import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorCode } from '../../utils/errorHandler';
import { formatDateTime } from '../../utils/formatTime';
import { moneyErrorMessage } from '../../utils/moneyErrors';
import { serverNow } from '../../utils/serverClock';

const PANEL = 'rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-4 sm:p-6 space-y-4 min-w-0';
const FIELD =
  'w-full rounded-xl border border-white/10 bg-slate-800 px-3 py-2.5 text-white [color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-cyan-400';
const SMALL_BTN = 'min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition disabled:opacity-60';

const KINDS = ['transfer_proof', 'other'];
const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Refusals about the file or the list that this card words itself. */
const DOCUMENT_ERRORS = [
  'UNSUPPORTED_FILE_TYPE',
  'FILE_TOO_LARGE',
  'TOO_MANY_UPLOADS',
  'MEDIA_UNAVAILABLE',
  'INVALID_UPLOAD',
  'TOO_MANY_DOCUMENTS',
];
/** A link is replaced, and the deal asked for again, this long before it stops working. */
const LINK_MARGIN_MS = 2 * 60 * 1000;
const MIN_REFRESH_MS = 30 * 1000;
const NO_DOCUMENTS = [];

/** What is wrong with a picked file before it is sent, as an error code, or null. */
function fileProblem(file) {
  if (!file) return null;
  if (file.size > MAX_FILE_BYTES) return 'FILE_TOO_LARGE';
  // Some systems report no type at all: the server decides then.
  if (file.type && !ACCEPTED_TYPES.includes(file.type)) return 'UNSUPPORTED_FILE_TYPE';
  return null;
}

function documentError(err, t, fallback) {
  const code = getErrorCode(err) || (err?.response?.status === 413 ? 'FILE_TOO_LARGE' : null);
  if (DOCUMENT_ERRORS.includes(code)) return t(`deals.documents.errors.${code}`);
  return moneyErrorMessage(err, t, fallback);
}

/**
 * The link to show for each document. Every load of the deal brings new links for the
 * same files; swapping them in each time would fetch every thumbnail again, so a link
 * stays until it is close to expiring. The page only reloads on its own when something
 * happens to the deal (or while the live connection is down), so the deal is also
 * asked for again shortly before the links in use run out.
 * @param {Array} documents
 * @param {Function} [onExpiring] - Loads the deal again.
 * @returns {Map<string, {url: string, expiresAt: string}>}
 */
function useDocumentLinks(documents, onExpiring) {
  const kept = useRef(new Map());
  const links = useMemo(() => {
    const now = serverNow();
    const next = new Map();
    documents.forEach((doc) => {
      const old = kept.current.get(doc.id);
      const stillGood = old && new Date(old.expiresAt).getTime() - now > LINK_MARGIN_MS;
      next.set(doc.id, stillGood ? old : { url: doc.url, expiresAt: doc.expiresAt });
    });
    kept.current = next;
    return next;
  }, [documents]);

  const reload = useRef(onExpiring);
  useEffect(() => {
    reload.current = onExpiring;
  }, [onExpiring]);

  useEffect(() => {
    let timer;
    const arm = () => {
      const expiries = [...links.values()].map((link) => new Date(link.expiresAt).getTime()).filter(Number.isFinite);
      if (expiries.length === 0) return;
      const wait = Math.max(MIN_REFRESH_MS, Math.min(...expiries) - serverNow() - LINK_MARGIN_MS + 1000);
      // Armed again at once: if the reload fails, the next try is MIN_REFRESH_MS later.
      timer = setTimeout(() => {
        reload.current?.();
        arm();
      }, wait);
    };
    arm();
    return () => clearTimeout(timer);
  }, [links]);

  return links;
}

/**
 * The papers of a deal: the proof that ownership was transferred, and anything else
 * either side wants on record. Both sides and the administrators see the list; a side
 * can add while the deal allows it and take back what it added while the sale is open.
 *
 * @param {Object} props
 * @param {string} props.dealId
 * @param {object} props.deal - As returned by GET /deals/:id (`documents`, `canAddDocument`).
 * @param {Function} props.onDeal - Receives the deal returned after adding or removing.
 * @param {Function} [props.onReload] - Loads the deal again.
 */
export default function DealDocuments({ dealId, deal, onDeal, onReload }) {
  const { t, i18n } = useTranslation();
  const documents = Array.isArray(deal.documents) ? deal.documents : NO_DOCUMENTS;
  const links = useDocumentLinks(documents, onReload);

  const [kind, setKind] = useState(KINDS[0]);
  const [file, setFile] = useState(null);
  const [pickerKey, setPickerKey] = useState(0); // a new key empties the file picker
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState(null);
  const [removingId, setRemovingId] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const uid = useId();

  const problem = fileProblem(file);

  const failed = (err, fallback) => {
    setError(documentError(err, t, fallback));
    // The deal moved on, or the list is not what this page shows: show what is true.
    if ([404, 409].includes(err?.response?.status)) onReload?.();
  };

  const add = async (e) => {
    e.preventDefault();
    if (!file || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const upload = await backend.uploadMedia({ file, purpose: 'deal_document' });
      const res = await backend.addDealDocument(dealId, { uploadId: upload.id, kind });
      onDeal(res.deal);
      setFile(null);
      setPickerKey((key) => key + 1);
      setNotice(t('deals.documents.added'));
    } catch (err) {
      failed(err, t('deals.documents.addFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (documentId) => {
    setRemovingId(documentId);
    setError('');
    setNotice('');
    try {
      const res = await backend.removeDealDocument(dealId, documentId);
      onDeal(res.deal);
      setNotice(t('deals.documents.removed'));
    } catch (err) {
      failed(err, t('deals.documents.removeFailed'));
    } finally {
      setRemovingId(null);
      setConfirmId(null);
    }
  };

  return (
    <div className={PANEL}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-white">{t('deals.documents.title')}</h2>
        <p className="text-sm text-slate-400">{t('deals.documents.intro')}</p>
      </div>

      {documents.length === 0 ? (
        <div className="text-sm text-slate-400">{t('deals.documents.empty')}</div>
      ) : (
        <ul className="divide-y divide-white/5">
          {documents.map((doc) => {
            const url = links.get(doc.id)?.url || doc.url;
            const kindLabel = t(`deals.documents.kind.${doc.kind}`, { defaultValue: t('deals.documents.kind.other') });
            const byLabel = t(`deals.documents.by.${doc.byYou ? 'you' : doc.by}`);
            const openLabel = `${t('deals.documents.open')}: ${kindLabel}`;
            const isPdf = doc.contentType === 'application/pdf';
            return (
              <li key={doc.id} className="py-3 space-y-2">
                <div className="flex items-center gap-3 min-w-0">
                  {/* A picture is named by its alt text (what the paper is, and whose); the PDF tile by the label. */}
                  <a href={url} target="_blank" rel="noopener noreferrer" aria-label={isPdf ? `${t('deals.documents.pdf')}, ${kindLabel}, ${byLabel}` : undefined} className="shrink-0">
                    {isPdf ? (
                      <span className="flex h-16 w-16 items-center justify-center rounded-xl border border-white/10 bg-slate-800/70 text-xs font-bold text-cyan-200">
                        {t('deals.documents.pdf')}
                      </span>
                    ) : (
                      <img src={url} alt={`${kindLabel}, ${byLabel}`} loading="lazy" className="h-16 w-16 rounded-xl border border-white/10 bg-slate-800/70 object-cover" />
                    )}
                  </a>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-sm font-semibold text-white break-words">{kindLabel}</div>
                    <div className="text-xs text-slate-400">
                      {byLabel}
                      {' · '}
                      {formatDateTime(doc.createdAt, i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}
                    </div>
                    <a href={url} target="_blank" rel="noopener noreferrer" aria-label={openLabel} className="inline-block text-xs font-semibold text-cyan-300 hover:underline">
                      {t('deals.documents.open')}
                    </a>
                  </div>
                  {/* Stays in place while the question is open, so that focus is not dropped. */}
                  {doc.canRemove && (
                    <button
                      type="button"
                      data-remove-document
                      disabled={removingId !== null}
                      aria-expanded={confirmId === doc.id}
                      aria-label={t('a11y.pages.actionOn', { action: t('common.remove'), target: kindLabel })}
                      onClick={() => setConfirmId(confirmId === doc.id ? null : doc.id)}
                      className={`${SMALL_BTN} shrink-0 border border-red-400/40 text-red-200 hover:bg-red-500/10`}
                    >
                      {t('common.remove')}
                    </button>
                  )}
                </div>
                {doc.canRemove && confirmId === doc.id && (
                  <div role="group" aria-labelledby={`${uid}-confirm`} className="rounded-xl border border-red-400/40 bg-red-500/10 p-3 space-y-2 text-sm text-red-50">
                    <div id={`${uid}-confirm`}>{t('deals.documents.removeConfirm')}</div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={removingId !== null} onClick={() => remove(doc.id)} className={`${SMALL_BTN} bg-red-600 text-white`}>
                        {t('deals.documents.removeYes')}
                      </button>
                      <button
                        type="button"
                        disabled={removingId !== null}
                        onClick={(e) => {
                          const opener = e.currentTarget.closest('li')?.querySelector('[data-remove-document]');
                          setConfirmId(null);
                          opener?.focus();
                        }}
                        className={`${SMALL_BTN} border border-white/20 text-white`}
                      >
                        {t('deals.documents.removeNo')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {notice && <div role="status" className="text-sm text-emerald-200">{notice}</div>}
      {error && <div role="alert" className="text-sm text-red-400">{error}</div>}

      {deal.canAddDocument && (
        <form onSubmit={add} className="rounded-2xl border border-white/10 bg-slate-800/40 p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">{t('deals.documents.add.title')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-sm text-slate-300 min-w-0">
              {t('deals.documents.add.kind')}
              <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy} className={`${FIELD} mt-1`}>
                {KINDS.map((value) => (
                  <option key={value} value={value}>{t(`deals.documents.kind.${value}`)}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm text-slate-300 min-w-0">
              {t('deals.documents.add.file')}
              <input
                key={pickerKey}
                type="file"
                accept={ACCEPTED_TYPES.join(',')}
                disabled={busy}
                aria-invalid={problem ? 'true' : undefined}
                aria-describedby={problem ? `${uid}-hint ${uid}-problem` : `${uid}-hint`}
                onChange={(e) => {
                  setFile(e.target.files?.[0] || null);
                  setError('');
                  setNotice('');
                }}
                className="mt-1 block w-full min-w-0 text-sm text-slate-300 file:me-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-white/20"
              />
            </label>
          </div>
          <p id={`${uid}-hint`} className="text-xs text-slate-400">{t('deals.documents.add.hint')}</p>
          {problem && <div id={`${uid}-problem`} role="alert" className="text-sm text-red-400">{t(`deals.documents.errors.${problem}`)}</div>}
          <button
            disabled={busy || !file || Boolean(problem)}
            className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white font-semibold disabled:opacity-60"
          >
            {busy ? t('deals.documents.add.uploading') : t('deals.documents.add.submit')}
          </button>
        </form>
      )}
    </div>
  );
}
