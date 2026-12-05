/**
 * Minimal stand-in for a Mongoose document used by the pure verification-code tests:
 * get/set by dotted path and a counted, no-op save(). No database.
 * @param {object} fields - Initial document contents (deep-cloned).
 * @returns {{ saves: number, data: object, get: Function, set: Function, save: Function }}
 */
export function fakeDocument(fields) {
  const data = structuredClone(fields);
  const doc = {
    saves: 0,
    data,
    get(path) {
      return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data);
    },
    set(path, value) {
      const keys = path.split('.');
      const last = keys.pop();
      const target = keys.reduce((o, k) => (o[k] ??= {}), data);
      target[last] = value;
    },
    async save() {
      doc.saves += 1;
    },
  };
  return doc;
}
