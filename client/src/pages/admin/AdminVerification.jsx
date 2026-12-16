import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend } from '../../services/backend';
import { getErrorCode, getErrorMessage } from '../../utils/errorHandler';
import { formatDateTime } from '../../utils/formatTime';
import { AdminSection } from './AdminSections';

const FILTERS = ['pending', 'approved', 'rejected', 'all'];

const digitsOf = (value) => String(value || '').replace(/\D/g, '');

/**
 * What the server read off each document: the identity number when its check digit
 * fits, a number that does not check out (a misread or a forgery), and whether the
 * numbers the applicant typed are on the paper. A help for the eye, not a verdict.
 */
function DocumentReadings({ documents, details }) {
  const { t } = useTranslation();
  const read = documents.filter((doc) => doc.reading);
  if (read.length === 0) return null;
  const typed = [details?.businessNumber, details?.licenceNumber].map(digitsOf).filter((value) => value.length >= 5);
  return (
    <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs">
      <div className="font-semibold text-slate-700">{t('admin.verification.reading.title')}</div>
      <ul className="space-y-1">
        {documents.map((doc, index) => {
          const reading = doc.reading;
          if (!reading) return null;
          const number = index + 1;
          const lines = [];
          if (reading.idNumber) {
            lines.push(['text-emerald-700', t('admin.verification.reading.valid', { number, id: reading.idNumber })]);
          }
          for (const rejected of reading.rejected || []) {
            lines.push(['text-red-700 font-semibold', t('admin.verification.reading.rejected', { number, id: rejected })]);
          }
          for (const value of typed) {
            const found = (reading.numbers || []).some((seen) => seen.includes(value) || value.includes(seen));
            lines.push([
              found ? 'text-emerald-700' : 'text-amber-700',
              t(found ? 'admin.verification.reading.typedFound' : 'admin.verification.reading.typedMissing', { number, value }),
            ]);
          }
          if (lines.length === 0) {
            lines.push([
              'text-amber-700',
              t(reading.reason === 'pdf' ? 'admin.verification.reading.pdf' : 'admin.verification.reading.unread', { number }),
            ]);
          }
          return lines.map(([tone, text]) => (
            <li key={`${doc.id}-${text}`} className={tone}>
              <span dir="auto">{text}</span>
            </li>
          ));
        })}
      </ul>
    </div>
  );
}
const DETAIL_FIELDS = ['fullName', 'businessName', 'businessNumber', 'licenceNumber'];
/** Shown left to right whatever the language: they are numbers, not words. */
const LTR_FIELDS = ['businessNumber', 'licenceNumber'];
const MIN_REJECT_NOTE = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const STATUS_TONE = {
  pending: 'text-cyan-700 bg-cyan-50 border-cyan-200',
  approved: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  rejected: 'text-red-700 bg-red-100 border-red-200',
};
const KIND_TONE = {
  identity: 'text-slate-600 bg-slate-100 border-slate-200',
  dealer: 'text-indigo-700 bg-indigo-50 border-indigo-200',
};
const LABEL = 'text-[11px] font-semibold text-slate-600';
const ERROR_BOX = 'text-sm text-red-700 bg-red-50 border border-red-100 px-3 py-2 rounded break-words';

const Tag = ({ tone, children }) => (
  <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{children}</span>
);

/**
 * How long ago an account was opened, in the words of the language ("3 days ago").
 * Empty for an account opened today or an unreadable date.
 * @param {string} createdAt
 * @param {string} locale
 * @returns {string}
 */
function accountAge(createdAt, locale) {
  const days = Math.floor((Date.now() - new Date(createdAt).getTime()) / DAY_MS);
  if (!Number.isFinite(days) || days < 1) return '';
  const relative = new Intl.RelativeTimeFormat(locale || undefined, { numeric: 'always' });
  if (days < 60) return relative.format(-days, 'day');
  if (days < 730) return relative.format(-Math.floor(days / 30), 'month');
  return relative.format(-Math.floor(days / 365), 'year');
}

/** Who sent the request: a new account asking to be trusted deserves a second look. */
function Account({ user }) {
  const { t, i18n } = useTranslation();
  const age = accountAge(user.createdAt, i18n.language);
  return (
    <div className="min-w-0 rounded-xl border border-slate-100 p-3 space-y-0.5">
      <div className={LABEL}>{t('admin.verification.account')}</div>
      <div className="font-semibold break-words">
        {user.name}{' '}
        <span className="text-xs font-normal text-slate-600">({t(`admin.verification.role.${user.role}`, { defaultValue: user.role })})</span>
      </div>
      <div className="text-xs text-slate-600 break-all"><span dir="ltr">{user.email}</span></div>
      {user.phone && <div className="text-xs text-slate-600 break-all"><span dir="ltr">{user.phone}</span></div>}
      <div className="text-xs text-slate-600">
        {age
          ? t('admin.verification.memberSince', { date: formatDateTime(user.createdAt, i18n.language, { dateStyle: 'medium' }), ago: age })
          : t('admin.verification.memberToday')}
      </div>
    </div>
  );
}

/** The files sent with a request: a thumbnail for a picture, a link for a PDF. */
function Documents({ item }) {
  const { t } = useTranslation();
  const documents = item.documents || [];
  return (
    <div className="space-y-2">
      <div className={LABEL}>{t('admin.verification.documents.title')}</div>
      {documents.length === 0 ? (
        <div className="text-xs text-slate-600">
          {t(item.status === 'pending' ? 'admin.verification.documents.none' : 'admin.verification.documents.deleted')}
        </div>
      ) : (
        <>
          <ul className="flex flex-wrap gap-2">
            {documents.map((doc, index) => {
              const label = t('admin.verification.documents.open', { number: index + 1 });
              // What the file is and whose, which is also what the link is called.
              const what = t('a11y.pages.admin.verification.documentAlt', {
                number: index + 1,
                name: item.user?.name,
                kind: t(`verification.kind.${item.kind}`, { defaultValue: item.kind }),
              });
              return (
                <li key={doc.id}>
                  <a
                    href={doc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={label}
                    className="block h-24 w-24 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 hover:border-indigo-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    {String(doc.contentType || '').startsWith('image/') ? (
                      <img src={doc.url} alt={what} loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-sm font-bold text-indigo-600">
                        {t('admin.verification.documents.pdf')}
                        <span className="sr-only">, {what}</span>
                      </span>
                    )}
                  </a>
                </li>
              );
            })}
          </ul>
          <DocumentReadings documents={documents} details={item.details} />
          <p className="text-[11px] text-slate-600">{t('admin.verification.documents.linksExpire')}</p>
        </>
      )}
    </div>
  );
}

/**
 * The administrators' queue of verification requests (new server only): private
 * sellers proving who they are and dealers proving their trade licence. Each waiting
 * request is approved or rejected here, and the switch at the top says whether a
 * private seller must be verified before listing. Loads by itself; renders nothing
 * on the old server.
 */
export default function AdminVerification({ canChangeSettings = true }) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState('pending');
  const [data, setData] = useState(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState(null); // { id, text } | null
  const [notes, setNotes] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [savingSetting, setSavingSetting] = useState(false);
  const [settingError, setSettingError] = useState('');
  const uid = useId();
  // Only the answer to the latest question is shown: the filter may change mid-flight.
  const latestLoad = useRef(0);

  const load = useCallback(async () => {
    latestLoad.current += 1;
    const call = latestLoad.current;
    try {
      const res = await backend.adminVerification({ status: filter });
      if (call !== latestLoad.current) return;
      setData(res);
      setError('');
    } catch (err) {
      if (call !== latestLoad.current) return;
      if (err?.response?.status === 404) setMissing(true);
      else setError(getErrorMessage(err, t('admin.verification.failedToLoad')));
    }
  }, [filter, t]);
  useEffect(() => { load(); }, [load]);

  // Both switches are saved together, so changing one never resets the other.
  const saveSettings = async (change) => {
    setSavingSetting(true);
    setSettingError('');
    try {
      const settings = await backend.adminUpdateVerificationSettings({
        sellerIdentityRequired: Boolean(data.settings.sellerIdentityRequired),
        listingReviewRequired: Boolean(data.settings.listingReviewRequired),
        ...change,
      });
      setData((prev) => (prev ? { ...prev, settings } : prev));
    } catch (err) {
      setSettingError(
        getErrorCode(err) === 'MEDIA_UNAVAILABLE'
          ? t('admin.verification.setting.uploadsOff')
          : getErrorMessage(err, t('admin.verification.setting.failedToSave'))
      );
    } finally {
      setSavingSetting(false);
    }
  };
  const toggleRequired = () => saveSettings({ sellerIdentityRequired: !data.settings.sellerIdentityRequired });
  const toggleReview = () => saveSettings({ listingReviewRequired: !data.settings.listingReviewRequired });

  const decide = async (item, decision) => {
    const note = (notes[item.id] || '').trim();
    setBusyId(item.id);
    setActionError(null);
    try {
      await backend.adminDecideVerification(item.id, { decision, ...(note ? { note } : {}) });
      setNotes((prev) => ({ ...prev, [item.id]: '' }));
    } catch (err) {
      setActionError({
        id: item.id,
        text:
          getErrorCode(err) === 'ALREADY_DECIDED'
            ? t('admin.verification.errors.ALREADY_DECIDED')
            : getErrorMessage(err, t('admin.verification.failedToSave')),
      });
    } finally {
      await load();
      setBusyId(null);
    }
  };

  if (missing) return null;
  const items = data?.items || [];
  const required = Boolean(data?.settings?.sellerIdentityRequired);
  const review = Boolean(data?.settings?.listingReviewRequired);
  const date = (value) => formatDateTime(value, i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  // A failure is shown on its request while that one is still listed, above the list once it is not.
  const failedOnItem = actionError && items.some((item) => item.id === actionError.id) ? actionError.id : null;

  return (
    <AdminSection
      id="verification"
      title={t('admin.verification.title')}
      description={t('admin.verification.description')}
      action={<button type="button" onClick={load} className="min-h-tap sm:min-h-0 text-xs font-semibold text-indigo-600 flex-shrink-0">{t('common.refresh')}</button>}
    >
      {data && canChangeSettings && (
        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 space-y-2">
          <div className="flex items-start gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={required}
              aria-labelledby="admin-verification-required"
              aria-describedby="admin-verification-required-hint"
              disabled={savingSetting}
              onClick={toggleRequired}
              className={`mt-0.5 flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 disabled:opacity-60 ${
                required ? 'justify-end bg-indigo-600' : 'justify-start bg-slate-300'
              }`}
            >
              <span aria-hidden="true" className="h-5 w-5 rounded-full bg-white shadow" />
            </button>
            <div className="min-w-0">
              <div id="admin-verification-required" className="text-sm font-semibold text-slate-900">{t('admin.verification.setting.label')}</div>
              <div id="admin-verification-required-hint" className="text-xs text-slate-600">{t('admin.verification.setting.hint')}</div>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={review}
              aria-labelledby="admin-listing-review"
              aria-describedby="admin-listing-review-hint"
              disabled={savingSetting}
              onClick={toggleReview}
              className={`mt-0.5 flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 disabled:opacity-60 ${
                review ? 'justify-end bg-indigo-600' : 'justify-start bg-slate-300'
              }`}
            >
              <span aria-hidden="true" className="h-5 w-5 rounded-full bg-white shadow" />
            </button>
            <div className="min-w-0">
              <div id="admin-listing-review" className="text-sm font-semibold text-slate-900">{t('admin.verification.setting.reviewLabel')}</div>
              <div id="admin-listing-review-hint" className="text-xs text-slate-600">{t('admin.verification.setting.reviewHint')}</div>
            </div>
          </div>
          {settingError && <div role="alert" className={ERROR_BOX}>{settingError}</div>}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`px-3 py-1 rounded-full text-xs font-semibold border ${filter === key ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            {t(`admin.verification.filter.${key}`)}
            {key === 'pending' && data ? ` (${data.pending})` : ''}
          </button>
        ))}
      </div>

      {error && <div role="alert" className={ERROR_BOX}>{error}</div>}
      {actionError && !failedOnItem && <div role="alert" className={ERROR_BOX}>{actionError.text}</div>}

      {!data ? (
        !error && <div role="status" className="text-sm text-slate-600">{t('common.loading')}</div>
      ) : items.length === 0 ? (
        <div className="text-sm text-slate-600">{t('admin.verification.empty')}</div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {items.map((item) => {
            const note = notes[item.id] || '';
            const busy = busyId === item.id;
            const details = DETAIL_FIELDS.filter((field) => item.details?.[field]);
            const hintId = `${uid}-hint-${item.id}`;
            const actionOn = (action) => t('a11y.pages.actionOn', { action, target: item.user?.name });
            return (
              <li key={item.id} className="py-4 space-y-3 text-sm min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone={KIND_TONE[item.kind] || KIND_TONE.identity}>
                    {t(`verification.kind.${item.kind}`, { defaultValue: item.kind })}
                  </Tag>
                  <Tag tone={STATUS_TONE[item.status] || STATUS_TONE.pending}>
                    {t(`verification.requestStatus.${item.status}`, { defaultValue: item.status })}
                  </Tag>
                  <span className="text-xs text-slate-600">{t('admin.verification.sent', { date: date(item.createdAt) })}</span>
                  {item.reviewedAt && (
                    <span className="text-xs text-slate-600">{t('admin.verification.decided', { date: date(item.reviewedAt) })}</span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Account user={item.user} />
                  <div className="min-w-0 rounded-xl border border-slate-100 p-3 space-y-1.5">
                    <div className={LABEL}>{t('admin.verification.entered')}</div>
                    <dl className="space-y-1.5">
                      {details.map((field) => (
                        <div key={field} className="min-w-0">
                          <dt className="text-xs text-slate-600">{t(`admin.verification.details.${field}`)}</dt>
                          <dd className={`font-semibold ${LTR_FIELDS.includes(field) ? 'break-all' : 'break-words'}`}>
                            <span dir={LTR_FIELDS.includes(field) ? 'ltr' : 'auto'}>{item.details[field]}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </div>

                <Documents item={item} />

                {item.reviewNote && (
                  <div className="text-xs text-slate-600 break-words">
                    <b>{t('admin.verification.note')}:</b> {item.reviewNote}
                  </div>
                )}

                {item.status === 'pending' && (
                  <div className="space-y-2">
                    <textarea
                      value={note}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      rows={2}
                      maxLength={1000}
                      disabled={busy}
                      placeholder={t('admin.verification.notePlaceholder')}
                      aria-label={actionOn(t('admin.verification.notePlaceholder'))}
                      aria-describedby={hintId}
                      className="block w-full text-sm"
                    />
                    <div id={hintId} className="text-xs text-slate-600">{t('admin.verification.noteHint')}</div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => decide(item, 'approved')}
                        aria-label={actionOn(t('admin.verification.approve'))}
                        className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-700 text-white disabled:opacity-60"
                      >
                        {t('admin.verification.approve')}
                      </button>
                      <button
                        type="button"
                        disabled={busy || note.trim().length < MIN_REJECT_NOTE}
                        onClick={() => decide(item, 'rejected')}
                        aria-label={actionOn(t('admin.verification.reject'))}
                        className="min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {t('admin.verification.reject')}
                      </button>
                    </div>
                  </div>
                )}
                {failedOnItem === item.id && <div role="alert" className={ERROR_BOX}>{actionError.text}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </AdminSection>
  );
}
