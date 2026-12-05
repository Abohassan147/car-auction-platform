import { useCallback, useMemo, useState } from 'react';
import {
  durationPartsToMinutes,
  minutesToDHm,
  normalizeDurationPart,
  splitMinutes,
  toDateOrNull,
  toLocalInputValue,
} from '../../utils/datetime';

// How far ahead an "as soon as possible" auction starts, leaving the server-side
// "start must be in the future" check comfortable margin for upload time.
const ASAP_START_OFFSET_MS = 5 * 60_000;
const MIN_LEAD_MS = 60_000;
const DEFAULT_DURATION_MINUTES = 180;

/**
 * Start time and duration of a new auction. '' for startAt means "as soon as
 * possible": the actual start is computed at render and again at submit time.
 * Capturing a default date at mount made a slow submission (plate check + photo
 * uploads) fail with "start time must be at least 1 minute ahead" even though the
 * seller never touched the field.
 */
export default function useAuctionSchedule() {
  const [durationParts, setDurationParts] = useState(() => splitMinutes(DEFAULT_DURATION_MINUTES));
  const [startAt, setStartAt] = useState('');
  const [startImmediately, setStartImmediately] = useState(false);

  const durationMinutes = useMemo(() => durationPartsToMinutes(durationParts), [durationParts]);
  const durationLabel = useMemo(() => minutesToDHm(durationMinutes), [durationMinutes]);
  const durationInvalid = durationMinutes <= 0;

  const startAtDate = useMemo(() => toDateOrNull(startAt), [startAt]);
  const startAsap = startImmediately || !startAtDate;
  // Not memoized on purpose: an ASAP start must track the clock.
  const computeStartAt = useCallback(
    () => (startAsap ? new Date(Date.now() + ASAP_START_OFFSET_MS) : startAtDate),
    [startAsap, startAtDate]
  );
  const effectiveStartAtDate = computeStartAt();
  const startAtInvalid = !startAsap && startAtDate.getTime() < Date.now() + MIN_LEAD_MS;
  const endsAtDate = new Date(effectiveStartAtDate.getTime() + durationMinutes * 60_000);

  const setDurationPart = useCallback((field, max) => (event) => {
    const value = normalizeDurationPart(event.target.value, max);
    setDurationParts((prev) => ({ ...prev, [field]: value }));
  }, []);

  const handleStartAtChange = useCallback((event) => {
    const next = toDateOrNull(event.target.value);
    setStartAt(next ? next.toISOString() : '');
  }, []);

  // Checking "start immediately" discards any chosen time so the start is computed
  // fresh when the form is submitted.
  const handleStartImmediatelyChange = useCallback((event) => {
    const immediate = event.target.checked;
    setStartImmediately(immediate);
    if (immediate) setStartAt('');
  }, []);

  return {
    durationParts,
    setDurationPart,
    durationMinutes,
    durationLabel,
    durationInvalid,
    startImmediately,
    startAtInvalid,
    startAtInputValue: toLocalInputValue(effectiveStartAtDate),
    minStartAtInput: toLocalInputValue(new Date(Date.now() + MIN_LEAD_MS)),
    effectiveStartAtDate,
    endsAtDate,
    computeStartAt,
    handleStartAtChange,
    handleStartImmediatelyChange,
  };
}
