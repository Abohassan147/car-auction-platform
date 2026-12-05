// React installs its own `value` descriptor on each input to track changes. Writing through
// the prototype setter bypasses that tracker, so React still sees the value as changed and
// fires onChange — without it, a programmatic step would update the DOM but not the state.
const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

/**
 * Reads a numeric attribute off an input, falling back when it is absent or not a number.
 * @param {HTMLInputElement} el - The input to read from.
 * @param {string} name - The attribute name.
 * @param {number} fallback - Value to use when the attribute is missing or unparsable.
 * @returns {number} The parsed attribute value, or the fallback.
 */
function numericAttr(el, name, fallback) {
  const parsed = parseFloat(el.getAttribute(name));
  return Number.isFinite(parsed) ? parsed : fallback;
}

const stopWheel = (event) => {
  const el = event.currentTarget;
  // An unfocused number input ignores the wheel anyway, and swallowing the event there would
  // trap the page scroll under the cursor.
  if (el !== document.activeElement) return;

  // Take over the gesture: step the value without also scrolling the page away from the field.
  event.preventDefault();
  if (el.disabled || el.readOnly) return;

  const step = Math.abs(numericAttr(el, 'step', 1)) || 1;
  const min = numericAttr(el, 'min', -Infinity);
  const max = numericAttr(el, 'max', Infinity);
  const current = Number.isFinite(parseFloat(el.value))
    ? parseFloat(el.value)
    : (Number.isFinite(min) ? min : 0);

  const direction = event.deltaY < 0 ? 1 : -1; // wheel up raises the value, as the spinners do
  const stepped = current + direction * step;
  // Steps like 0.1 accumulate float error; round to the step's own precision.
  const decimals = (String(step).split('.')[1] || '').length;
  const next = Math.min(max, Math.max(min, Number(stepped.toFixed(decimals))));
  if (next === current) return;

  if (nativeValueSetter) {
    nativeValueSetter.call(el, String(next));
  } else {
    el.value = String(next);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

/**
 * Ref callback for a `<input type="number">` that takes over the mouse wheel while the field is
 * focused: the wheel steps the value (like the spinner arrows) but no longer scrolls the page out
 * from under the field. React attaches its own wheel handlers passively at the root, so
 * preventDefault has to come from a native non-passive listener.
 *
 * Usage: `<input type="number" ref={noWheel} ... />`
 *
 * @param {HTMLInputElement|null} el - The input node, or null when React detaches the ref.
 * @returns {void}
 */
export function noWheel(el) {
  if (!el || el.dataset.noWheelGuard === 'on') return;
  el.dataset.noWheelGuard = 'on';
  el.addEventListener('wheel', stopWheel, { passive: false });
}
