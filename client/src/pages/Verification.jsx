import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import SectionTag from '../components/SectionTag';
import DocumentScanner from '../components/scanner/DocumentScanner';
import { useRealtimeEvent } from '../hooks/useRealtime';
import { backend } from '../services/backend';
import { getErrorCode, getErrorMessage } from '../utils/errorHandler';
import { formatDateTime } from '../utils/formatTime';
import usePageTitle from '../hooks/usePageTitle';

const PANEL = 'rounded-3xl border border-white/10 bg-slate-900/70 shadow-xl p-4 sm:p-6 space-y-4 min-w-0';
const INPUT =
  'w-full rounded-xl border border-white/10 bg-slate-800/70 px-3 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-cyan-400 disabled:opacity-60';
const ERROR_BOX = 'text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl p-3 break-words';

const MAX_FILES = 4;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const STATUS_TONE = {
  pending: 'bg-cyan-500/20 text-cyan-100 border-cyan-400/40',
  approved: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  rejected: 'bg-red-500/20 text-red-200 border-red-400/40',
};
/** The failures the page has its own words for; anything else shows the server's message. */
const ERROR_CODES = [
  'REQUEST_PENDING',
  'ALREADY_VERIFIED',
  'INVALID_UPLOAD',
  'ACCOUNT_NOT_VERIFIED',
  'UNSUPPORTED_FILE_TYPE',
  'FILE_TOO_LARGE',
  'TOO_MANY_UPLOADS',
  'MEDIA_UNAVAILABLE',
];
/** The request no longer makes sense: the page reloads and the form goes away. */
const STALE_CODES = ['REQUEST_PENDING', 'ALREADY_VERIFIED'];

const idNumber = (max) => (value) => new RegExp(`^[0-9A-Za-z/-]{4,${max}}$`).test(value);
/** What each kind of request asks for, with the same limits the server applies. */
const FIELDS = {
  identity: [{ name: 'fullName', maxLength: 120, autoComplete: 'name', valid: (value) => value.length >= 1 }],
  dealer: [
    { name: 'businessName', maxLength: 120, autoComplete: 'organization', valid: (value) => value.length >= 2 },
    { name: 'businessNumber', maxLength: 20, ltr: true, hint: true, valid: idNumber(20) },
    { name: 'licenceNumber', maxLength: 30, ltr: true, hint: true, valid: idNumber(30) },
  ],
};

const fileKey = (file) => `${file.name}:${file.size}:${file.lastModified}`;
const megabytes = (bytes) => Math.max(0.1, bytes / (1024 * 1024)).toFixed(1);

/**
 * The words for a failed upload or request: the page's own for the codes it knows,
 * the server's otherwise (a validation error says which field is wrong).
 */
function errorText(err, t) {
  const code = getErrorCode(err);
  if (code && ERROR_CODES.includes(code)) return t(`verification.errors.${code}`);
  return getErrorMessage(err, t('verification.errors.generic'));
}

/** One line of the summary at the top: what it is about and where it stands. */
function Standing({ label, value, tone }) {
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-slate-800/60 px-3 py-3">
      <div className="text-xs text-slate-400">{label}</div>
      <div className={`text-sm font-semibold break-words ${tone}`}>{value}</div>
    </div>
  );
}

/**
 * The form of one kind of request: what the user types, the documents they pick, and
 * a submit that uploads the documents one after another and then sends the request.
 */
function RequestForm({ kind, onSent, onStale }) {
  const { t } = useTranslation();
  const fields = FIELDS[kind];
  const [values, setValues] = useState({});
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setErrorText] = useState('');
  // Which control the error is about: a field's name, 'files', or null when it is about the whole request.
  const [errorField, setErrorField] = useState(null);
  const uid = useId();
  const setError = (text, field = null) => {
    setErrorText(text);
    setErrorField(text ? field : null);
  };
  // Files already sent, so that trying again after a failure does not upload them twice.
  const uploaded = useRef(new Map());
  const [scanning, setScanning] = useState(false);
  const fileInput = useRef(null);

  const addFiles = (e) => {
    const picked = Array.from(e.target.files || []);
    // So that picking the same file again after removing it is noticed.
    e.target.value = '';
    addPicked(picked);
  };

  /** Adds files from the file chooser, or a picture from the camera, with the same checks. */
  const addPicked = (picked) => {
    if (!picked.length) return;
    const next = [...files];
    let problem = '';
    for (const file of picked) {
      if (next.some((kept) => fileKey(kept) === fileKey(file))) continue;
      if (file.type && !FILE_TYPES.includes(file.type)) {
        problem = t('verification.validation.fileType', { name: file.name });
      } else if (file.size > MAX_FILE_BYTES) {
        problem = t('verification.validation.fileTooLarge', { name: file.name });
      } else if (next.length >= MAX_FILES) {
        problem = t('verification.validation.tooManyFiles');
        break;
      } else {
        next.push(file);
      }
    }
    setFiles(next);
    setError(problem, 'files');
  };

  const removeFile = (file) => {
    uploaded.current.delete(file);
    setFiles((prev) => prev.filter((kept) => kept !== file));
    setError('');
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const typed = {};
    for (const field of fields) {
      const value = (values[field.name] || '').replace(/\s+/g, ' ').trim();
      if (!field.valid(value)) {
        setError(t(`verification.validation.${field.name}`), field.name);
        return;
      }
      typed[field.name] = value;
    }
    if (files.length === 0) {
      setError(t('verification.validation.noFiles'), 'files');
      return;
    }
    if (files.length > MAX_FILES) {
      setError(t('verification.validation.tooManyFiles'), 'files');
      return;
    }

    setBusy(true);
    setError('');
    let uploading = null;
    try {
      const documents = [];
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        let id = uploaded.current.get(file);
        if (!id) {
          uploading = file;
          setProgress(t('verification.submit.uploading', { current: i + 1, total: files.length }));
          ({ id } = await backend.uploadMedia({ file, purpose: 'verification_document' }));
          uploaded.current.set(file, id);
          uploading = null;
        }
        documents.push(id);
      }
      setProgress(t('verification.submit.sending'));
      await backend.requestVerification({ kind, ...typed, documents });
      await onSent();
    } catch (err) {
      const code = getErrorCode(err);
      const text = errorText(err, t);
      // The server no longer knows the files: the next try sends them again.
      if (code === 'INVALID_UPLOAD') uploaded.current.clear();
      if (STALE_CODES.includes(code)) onStale(text);
      else setError(uploading && files.length > 1 ? `${uploading.name}: ${text}` : text);
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4 text-slate-200">
      {fields.map((field) => (
        <label key={field.name} className="block text-sm text-slate-300">
          {t(`verification.fields.${field.name}`)}
          <input
            value={values[field.name] || ''}
            onChange={(e) => setValues((prev) => ({ ...prev, [field.name]: e.target.value }))}
            maxLength={field.maxLength}
            autoComplete={field.autoComplete || 'off'}
            dir={field.ltr ? 'ltr' : undefined}
            disabled={busy}
            required
            aria-invalid={errorField === field.name ? 'true' : undefined}
            aria-describedby={errorField === field.name ? `${uid}-error` : undefined}
            className={`${INPUT} mt-1`}
          />
          {field.hint && (
            <span className="mt-1 block text-xs font-normal text-slate-400">{t(`verification.fields.${field.name}Hint`)}</span>
          )}
        </label>
      ))}

      <div className="space-y-2">
        <div className="text-sm font-medium text-slate-300">{t('verification.documents.label')}</div>
        <p id={`${uid}-files-hint`} className="text-xs text-slate-400">{t('verification.documents.hint')}</p>
        {files.length > 0 && (
          <ul className="space-y-2">
            {files.map((file) => (
              <li
                key={fileKey(file)}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-800/60 px-3 py-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate text-white" dir="auto">{file.name}</span>
                  <span className="block text-xs text-slate-400">{t('verification.documents.size', { size: megabytes(file.size) })}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => removeFile(file)}
                  aria-label={t('verification.documents.remove', { name: file.name })}
                  className="shrink-0 min-h-tap sm:min-h-0 px-3 py-1.5 rounded-lg border border-red-400/40 text-xs font-semibold text-red-200 hover:bg-red-500/10 disabled:opacity-60"
                >
                  {t('common.remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {files.length < MAX_FILES && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setScanning(true)}
            className="me-2 inline-flex min-h-tap items-center gap-2 rounded-xl bg-cyan-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-800 disabled:opacity-60"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
            {t('scanner.open')}
          </button>
        )}
        {files.length < MAX_FILES && (
          <label
            className={`inline-flex items-center rounded-xl border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-100 hover:bg-white/10 focus-within:ring-2 focus-within:ring-cyan-400 ${
              busy ? 'pointer-events-none opacity-60' : 'cursor-pointer'
            }`}
          >
            {t(files.length ? 'verification.documents.addMore' : 'verification.documents.choose')}
            <input
              type="file"
              multiple
              accept={FILE_TYPES.join(',')}
              className="sr-only"
              ref={fileInput}
              onChange={addFiles}
              disabled={busy}
              aria-invalid={errorField === 'files' ? 'true' : undefined}
              aria-describedby={errorField === 'files' ? `${uid}-files-hint ${uid}-error` : `${uid}-files-hint`}
            />
          </label>
        )}
        <DocumentScanner
          open={scanning}
          shape={kind === 'identity' ? 'card' : 'page'}
          onCapture={(file) => addPicked([file])}
          onClose={() => setScanning(false)}
          onUseFile={() => fileInput.current?.click()}
        />
      </div>

      {error && <div id={`${uid}-error`} role="alert" className={ERROR_BOX}>{error}</div>}
      {/* The button's own words change while it works; this says them aloud as they change. */}
      <span role="status" className="sr-only">{busy ? progress : ''}</span>

      <button
        disabled={busy}
        className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white font-semibold disabled:opacity-60"
      >
        {busy ? progress || t('verification.submit.sending') : t('verification.submit.send')}
      </button>
    </form>
  );
}

/**
 * Seller verification (route: /verification, protected; new server only). Where a
 * private seller sends in an identity document and a dealer their trade licence, and
 * where both see what an administrator decided. The decision arrives live.
 */
export default function Verification() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null); // { ok: boolean, text: string } | null
  usePageTitle(t('verification.title'));

  const load = useCallback(async () => {
    try {
      setData(await backend.verification());
      setError('');
    } catch (err) {
      setError(getErrorMessage(err, t('verification.failedToLoad')));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);
  // An administrator decided: what was said about the request before no longer holds.
  useRealtimeEvent('me:verification', () => {
    setNotice(null);
    load();
  });

  if (!data) return <div role={error ? 'alert' : 'status'} className="py-10 text-center text-sm text-slate-300">{error || t('common.loading')}</div>;

  const { identityVerified, role, dealer, requiredToList, uploadsAvailable, requests } = data;
  const waiting = (kind) => requests.some((request) => request.kind === kind && request.status === 'pending');
  const identityPending = waiting('identity');
  const dealerPending = waiting('dealer');
  const isDealer = role === 'dealer';
  const forms = {
    identity: uploadsAvailable && !identityVerified && !identityPending,
    dealer: uploadsAvailable && role === 'user' && !dealerPending,
  };
  const date = (value) => formatDateTime(value, i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  /** A refused request can be sent again when it is the last of its kind and its form is there. */
  const canResend = (request) => forms[request.kind] && requests.find((other) => other.kind === request.kind) === request;

  // The form that was just used goes away, so what happened is said at the top of the page.
  const announce = (next) => {
    setNotice(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const sent = async () => {
    announce({ ok: true, text: t('verification.submitted') });
    await load();
  };
  const stale = (text) => {
    announce({ ok: false, text });
    load();
  };

  return (
    <section className="w-full max-w-full min-w-0 overflow-x-hidden py-12 px-4 sm:px-6 lg:max-w-3xl mx-auto space-y-6">
      <div className="space-y-2">
        <SectionTag label={t('nav.verification')} />
        <h1 className="text-3xl font-bold text-white">{t('verification.title')}</h1>
        <p className="text-slate-400 text-sm">{t('verification.subtitle')}</p>
      </div>

      {requiredToList && (
        <div role="alert" className="rounded-xl border border-amber-300/40 bg-amber-400/10 px-4 py-3 text-sm font-semibold text-amber-100">
          {t('verification.requiredToList')}
        </div>
      )}
      {error && <div role="alert" className={ERROR_BOX}>{error}</div>}
      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={
            notice.ok
              ? 'rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100'
              : ERROR_BOX
          }
        >
          {notice.text}
        </div>
      )}

      <div className={PANEL}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Standing
            label={t('verification.summary.identity')}
            value={t(
              identityVerified
                ? 'verification.summary.identityVerified'
                : identityPending
                  ? 'verification.summary.underReview'
                  : 'verification.summary.identityNotVerified'
            )}
            tone={identityVerified ? 'text-emerald-300' : identityPending ? 'text-cyan-200' : 'text-slate-200'}
          />
          <Standing
            label={t('verification.summary.dealer')}
            value={
              isDealer
                ? dealer?.businessName
                  ? t('verification.summary.dealerNamed', { name: dealer.businessName })
                  : t('verification.summary.dealerVerified')
                : t(dealerPending ? 'verification.summary.underReview' : 'verification.summary.dealerNone')
            }
            tone={isDealer ? 'text-emerald-300' : dealerPending ? 'text-cyan-200' : 'text-slate-200'}
          />
        </div>
        {!uploadsAvailable && (
          <div className="rounded-xl border border-white/10 bg-slate-800/70 px-4 py-3 text-sm text-slate-200">
            {t('verification.unavailable')}
          </div>
        )}
        {(forms.identity || forms.dealer) && <p className="text-xs text-slate-400">{t('verification.privacy')}</p>}
      </div>

      {forms.identity && (
        <div className={PANEL}>
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-white">{t('verification.identity.title')}</h2>
            <p className="text-sm text-slate-300">{t('verification.identity.intro')}</p>
          </div>
          <RequestForm kind="identity" onSent={sent} onStale={stale} />
        </div>
      )}

      {forms.dealer && (
        <div className={PANEL}>
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-white">{t('verification.dealer.title')}</h2>
            <p className="text-sm text-slate-300">{t('verification.dealer.intro')}</p>
            {!identityVerified && <p className="text-xs text-slate-400">{t('verification.dealer.alsoIdentity')}</p>}
          </div>
          <RequestForm kind="dealer" onSent={sent} onStale={stale} />
        </div>
      )}

      <div className={PANEL}>
        <h2 className="text-lg font-semibold text-white">{t('verification.requests.title')}</h2>
        {requests.length === 0 ? (
          <div className="text-sm text-slate-400">{t('verification.requests.empty')}</div>
        ) : (
          <ul className="divide-y divide-white/5">
            {requests.map((request) => {
              const name = request.details?.businessName || request.details?.fullName;
              const resend = request.status === 'rejected' && canResend(request);
              return (
                <li key={request.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-white text-sm font-semibold break-words">
                        {t(`verification.kind.${request.kind}`, { defaultValue: request.kind })}
                        {name ? ` · ${name}` : ''}
                      </div>
                      <div className="text-xs text-slate-400">{t('verification.requests.sent', { date: date(request.createdAt) })}</div>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold ${STATUS_TONE[request.status] || STATUS_TONE.pending}`}>
                      {t(`verification.requestStatus.${request.status}`, { defaultValue: request.status })}
                    </span>
                  </div>
                  {request.status === 'rejected' && (request.reviewNote || resend) && (
                    <div className="rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-100 space-y-1">
                      {request.reviewNote && (
                        <div className="break-words">
                          <span className="font-semibold">{t('verification.requests.note')}:</span> {request.reviewNote}
                        </div>
                      )}
                      {resend && <div className="text-xs text-red-100/80">{t('verification.requests.resendHint')}</div>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
