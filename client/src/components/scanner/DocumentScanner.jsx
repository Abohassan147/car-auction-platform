import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { LIMITS, checkFrame, guideRect, levelOf } from './frameChecks';

/** The camera frame is judged on a copy this wide: enough to see edges and print. */
const ANALYSIS_WIDTH = 320;
const ANALYSIS_EVERY_MS = 160;
/** A little of the table around the document is kept, so its edge is in the picture. */
const CROP_MARGIN = 0.04;
const CHECKS = ['level', 'fit', 'light', 'sharp', 'steady'];

/** The part of the video that `object-fit: cover` actually shows in a view of this size. */
function visibleSource(video, viewWidth, viewHeight) {
  const scale = Math.max(viewWidth / video.videoWidth, viewHeight / video.videoHeight);
  const width = viewWidth / scale;
  const height = viewHeight / scale;
  return { x: (video.videoWidth - width) / 2, y: (video.videoHeight - height) / 2, width, height, scale };
}

/**
 * A guided camera for photographing a document, the way a banking app photographs a
 * cheque: a frame to fit the document in, a level that is red until the phone is
 * held flat, and a shutter that releases by itself once the picture is level, close
 * enough, sharp, well lit and still. The picture is cropped to the frame and handed
 * back as a file; nothing is uploaded here.
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {('card'|'page')} [props.shape] - The guide to start with.
 * @param {(file: File) => void} props.onCapture - Called with the accepted picture.
 * @param {() => void} props.onClose
 * @param {() => void} [props.onUseFile] - Offered when the camera cannot be used.
 * @param {(constraints: MediaStreamConstraints) => Promise<MediaStream>} [props.getStream] - For tests.
 */
export default function DocumentScanner({ open, shape: initialShape = 'card', onCapture, onClose, onUseFile, getStream }) {
  const { t } = useTranslation();
  const titleId = useId();
  const videoRef = useRef(null);
  const viewRef = useRef(null);
  const analysisRef = useRef(null);
  const previousLum = useRef(null);
  const orientation = useRef(null);
  const goodSince = useRef(0);
  const streamRef = useRef(null);

  const [shape, setShape] = useState(initialShape);
  const [phase, setPhase] = useState('starting'); // starting | live | preview | blocked | missing
  const [view, setView] = useState({ width: 0, height: 0 });
  const [state, setState] = useState(null);
  const [hold, setHold] = useState(0);
  const [shot, setShot] = useState(null); // { file, url }

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  // The camera: the back one, as sharp as the phone will give.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setPhase('starting');
    setShot(null);
    setState(null);
    const open_ = getStream ?? ((constraints) => navigator.mediaDevices?.getUserMedia?.(constraints));
    (async () => {
      try {
        const stream = await open_({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (!stream) throw Object.assign(new Error('no camera'), { name: 'NotFoundError' });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play().catch(() => {});
        if (!cancelled) setPhase('live');
      } catch (error) {
        if (cancelled) return;
        setPhase(error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'blocked' : 'missing');
      }
    })();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, getStream, stopCamera]);

  // The level: how the phone is held. Absent on a computer, where the check is skipped.
  useEffect(() => {
    if (!open) return undefined;
    const onTilt = (event) => {
      orientation.current = { beta: event.beta, gamma: event.gamma };
    };
    window.addEventListener('deviceorientation', onTilt);
    return () => window.removeEventListener('deviceorientation', onTilt);
  }, [open]);

  // The size of the view on screen, which decides where the guide is.
  useEffect(() => {
    if (!open || !viewRef.current) return undefined;
    const measure = () => {
      const box = viewRef.current?.getBoundingClientRect();
      if (box) setView({ width: box.width, height: box.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewRef.current);
    return () => observer.disconnect();
  }, [open]);

  // Worked out once for a size and a shape, so the frame loop below is not restarted by every redraw.
  const guide = useMemo(
    () => (view.width ? guideRect(view.width, view.height, shape) : null),
    [view.width, view.height, shape]
  );

  const capture = useCallback(() => {
    const video = videoRef.current;
    if (!video?.videoWidth || !guide) return;
    const source = visibleSource(video, view.width, view.height);
    const margin = Math.min(guide.width, guide.height) * CROP_MARGIN;
    const sx = Math.max(0, source.x + (guide.x - margin) / source.scale);
    const sy = Math.max(0, source.y + (guide.y - margin) / source.scale);
    const sw = Math.min(video.videoWidth - sx, (guide.width + margin * 2) / source.scale);
    const sh = Math.min(video.videoHeight - sy, (guide.height + margin * 2) / source.scale);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sw);
    canvas.height = Math.round(sh);
    canvas.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `document-${Date.now()}.jpg`, { type: 'image/jpeg' });
        setShot({ file, url: URL.createObjectURL(blob) });
        setPhase('preview');
      },
      'image/jpeg',
      0.92
    );
  }, [guide, view.width, view.height]);

  // Each frame is judged; when it has been good for long enough the picture is taken.
  useEffect(() => {
    if (!open || phase !== 'live' || !guide) return undefined;
    goodSince.current = 0;
    previousLum.current = null;
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video?.videoWidth) return;
      const canvas = (analysisRef.current ??= document.createElement('canvas'));
      const width = ANALYSIS_WIDTH;
      const height = Math.max(1, Math.round((view.height / view.width) * width));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const source = visibleSource(video, view.width, view.height);
      context.drawImage(video, source.x, source.y, source.width, source.height, 0, 0, width, height);
      const factor = width / view.width;
      const rect = { x: guide.x * factor, y: guide.y * factor, width: guide.width * factor, height: guide.height * factor };
      const result = checkFrame(context.getImageData(0, 0, width, height), rect, previousLum.current, orientation.current);
      previousLum.current = result.lum;

      const now = performance.now();
      if (!result.good) goodSince.current = 0;
      else if (!goodSince.current) goodSince.current = now;
      const held = goodSince.current ? now - goodSince.current : 0;
      setHold(Math.min(1, held / LIMITS.holdMs));
      setState({ checks: result.checks, advice: result.advice, level: result.level, good: result.good });
      if (held >= LIMITS.holdMs) capture();
    }, ANALYSIS_EVERY_MS);
    return () => clearInterval(timer);
  }, [open, phase, guide, view.width, view.height, capture]);

  // Leaving: Escape closes, and a preview's picture is let go of.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  useEffect(() => () => shot && URL.revokeObjectURL(shot.url), [shot]);

  if (!open) return null;

  const level = state?.level ?? levelOf(null);
  const good = Boolean(state?.good);
  const tone = good ? '#34d399' : '#f87171';
  const retake = () => {
    setShot(null);
    setPhase('live');
  };
  const accept = () => {
    if (!shot) return;
    onCapture(shot.file);
    onClose();
  };

  // Drawn straight into the page's body: inside a card that moves, `fixed` would be measured from the card.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-[70] flex flex-col bg-black text-white">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 id={titleId} className="text-base font-semibold">{t('scanner.title')}</h2>
        <button
          type="button"
          onClick={onClose}
          className="min-h-tap min-w-tap rounded-full border border-white/20 px-4 text-sm font-semibold hover:bg-white/10"
        >
          {t('scanner.close')}
        </button>
      </div>

      <div ref={viewRef} className="relative min-h-0 flex-1 overflow-hidden bg-slate-950">
        <video
          ref={videoRef}
          playsInline
          muted
          aria-hidden="true"
          className={`absolute inset-0 h-full w-full object-cover ${phase === 'live' ? '' : 'invisible'}`}
        />

        {phase === 'live' && guide && (
          <>
            {/* Everything outside the frame is dimmed; the frame's colour says whether the picture is good. */}
            <svg aria-hidden="true" className="absolute inset-0 h-full w-full" width={view.width} height={view.height}>
              <defs>
                <mask id={`${titleId}-mask`}>
                  <rect width="100%" height="100%" fill="#fff" />
                  <rect x={guide.x} y={guide.y} width={guide.width} height={guide.height} rx="14" fill="#000" />
                </mask>
              </defs>
              <rect width="100%" height="100%" fill="rgba(2,6,23,.62)" mask={`url(#${titleId}-mask)`} />
              <rect
                x={guide.x}
                y={guide.y}
                width={guide.width}
                height={guide.height}
                rx="14"
                fill="none"
                stroke={tone}
                strokeWidth="3"
                style={{ transition: 'stroke .2s' }}
              />
              {/* The level: a ring in the middle, and a bubble that sits in it when the phone is flat. */}
              <g transform={`translate(${view.width / 2} ${view.height / 2})`}>
                <circle r="24" fill="rgba(2,6,23,.18)" stroke={tone} strokeWidth="2.5" style={{ transition: 'stroke .2s' }} />
                <line x1="-36" x2="-28" stroke={tone} strokeWidth="2" />
                <line x1="28" x2="36" stroke={tone} strokeWidth="2" />
                <line y1="-36" y2="-28" stroke={tone} strokeWidth="2" />
                <line y1="28" y2="36" stroke={tone} strokeWidth="2" />
                <circle cx={level.x * 40} cy={level.y * 40} r="8" fill={tone} fillOpacity=".85" style={{ transition: 'cx .12s, cy .12s, fill .2s' }} />
                {/* Fills as the picture stays good, then the shutter releases. */}
                <circle
                  r="31"
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray={`${hold * 194.78} 194.78`}
                  transform="rotate(-90)"
                />
              </g>
            </svg>

            <div className="absolute inset-x-0 top-3 flex justify-center px-4">
              <p
                role="status"
                aria-live="polite"
                className={`rounded-full px-4 py-2 text-center text-sm font-semibold shadow-lg ${
                  good ? 'bg-emerald-500 text-emerald-950' : 'bg-slate-950/85 text-white'
                }`}
              >
                {t(`scanner.advice.${state?.advice ?? 'starting'}`)}
              </p>
            </div>

            <ul role="list" className="absolute inset-x-0 bottom-3 flex flex-wrap justify-center gap-2 px-3">
              {CHECKS.filter((name) => name !== 'level' || level.known).map((name) => {
                const ok = Boolean(state?.checks?.[name]);
                return (
                  <li
                    key={name}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                      ok ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100' : 'border-red-300/50 bg-red-500/25 text-red-100'
                    }`}
                  >
                    <span aria-hidden="true">{ok ? '✓' : '✕'}</span>
                    {t(`scanner.check.${name}`)}
                    <span className="sr-only">: {t(ok ? 'scanner.ok' : 'scanner.notYet')}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {phase === 'starting' && (
          <div role="status" className="absolute inset-0 flex items-center justify-center text-sm text-slate-300">
            {t('scanner.advice.starting')}
          </div>
        )}

        {(phase === 'blocked' || phase === 'missing') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <p role="alert" className="max-w-sm text-sm text-slate-200">
              {t(phase === 'blocked' ? 'scanner.blocked' : 'scanner.missing')}
            </p>
            {onUseFile && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onUseFile();
                }}
                className="min-h-tap rounded-xl bg-cyan-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-cyan-800"
              >
                {t('scanner.useFile')}
              </button>
            )}
          </div>
        )}

        {phase === 'preview' && shot && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950 p-4">
            <img src={shot.url} alt={t('scanner.previewAlt')} className="max-h-full max-w-full rounded-xl border border-white/15 object-contain" />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3 px-4 py-4">
        {phase === 'live' && (
          <>
            <p className="w-full text-center text-xs text-slate-300">{t('scanner.hint')}</p>
            <div role="group" aria-label={t('scanner.shape.label')} className="flex rounded-full border border-white/20 p-1">
              {['card', 'page'].map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={shape === name}
                  onClick={() => setShape(name)}
                  className={`min-h-tap rounded-full px-4 text-sm font-semibold ${shape === name ? 'bg-cyan-700 text-white' : 'text-slate-200 hover:bg-white/10'}`}
                >
                  {t(`scanner.shape.${name}`)}
                </button>
              ))}
            </div>
          </>
        )}
        {phase === 'preview' && (
          <>
            <button type="button" onClick={retake} className="min-h-tap rounded-xl border border-white/25 px-5 py-2.5 text-sm font-semibold hover:bg-white/10">
              {t('scanner.retake')}
            </button>
            <button type="button" onClick={accept} className="min-h-tap rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              {t('scanner.use')}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
