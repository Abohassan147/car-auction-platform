/**
 * Determines whether an event target is a text-entry element (input, textarea, or
 * contenteditable), used to avoid triggering keyboard shortcuts while typing.
 * @param {EventTarget} target - The element to test.
 * @returns {boolean} True if the target accepts text input.
 */
export const isTextInputTarget = (target) => {
  if (!target || target.nodeType !== 1) return false;
  const element = target;
  if (element.isContentEditable) return true;
  const tagName = element.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA') return true;
  return Boolean(element.closest('input, textarea, [contenteditable="true"]'));
};
