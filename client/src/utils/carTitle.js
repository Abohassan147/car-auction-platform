/**
 * The display title of a listed car: "2021 SEAT Arona", or "Unknown car" when the
 * record is missing. Seven components used to assemble this string themselves.
 * @param {object|null|undefined} car - Car (or populated carId) with year, make, model.
 * @param {Function} t - i18next translate function.
 * @returns {string}
 */
export function carTitle(car, t) {
  const c = car || {};
  const year = c.year ? `${c.year} ` : '';
  return `${year}${c.make || t('auctionCard.unknownCar')} ${c.model || ''}`.trim();
}
