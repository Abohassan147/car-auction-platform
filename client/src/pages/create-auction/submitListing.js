import { backend } from '../../services/backend';
import { getErrorCode, getErrorMessage } from '../../utils/errorHandler';
import { parseNumber } from '../../utils/format';
import { toStoredImageRefs, uploadDataUrls } from '../../utils/uploadImages';

/** Thrown when the photo upload fails; the page shows the media message for it. */
export class UploadFailedError extends Error {}

/**
 * Builds the auction media list from the already-uploaded objects (no second
 * upload). Images added by URL are not CDN objects: they stay on the car record
 * (car.images, which the cards fall back to) and are not turned into media entries,
 * because the server re-signs every media key as a CDN object and an external URL's
 * path would become a broken presigned link.
 * @param {string[]} images
 * @param {Map<string, object>} uploaded
 * @returns {object[]}
 */
function buildAuctionMedia(images, uploaded) {
  const media = [];
  images.forEach((imgRef, index) => {
    const up = uploaded.get(imgRef);
    if (!up) return;
    media.push({ type: 'image', key: up.key, url: up.url, expiresAt: up.expiresAt, cover: index === 0 });
  });
  if (media.length && !media.some((m) => m.cover)) media[0].cover = true;
  return media;
}

/**
 * Uploads the photos once, creates the car, then the auction. If the auction step
 * fails the car is removed again so no orphan listing is left behind.
 *
 * @param {Object} params
 * @param {object} params.car - Car form values.
 * @param {string[]} params.images - Previews, keys or URLs.
 * @param {string} params.startPrice - Formatted price string.
 * @param {string} [params.reservePrice] - Optional secret minimum sale price.
 * @param {string} [params.buyNowPrice] - Optional price that ends the auction at once.
 * @param {Date} params.startsAt
 * @param {Date} params.endsAt
 * @returns {Promise<object>} The created auction.
 */
export async function submitListing({ car, images, startPrice, reservePrice, buyNowPrice, startsAt, endsAt }) {
  // Empty optional prices are left out; the server treats them as "none".
  const optionalPrice = (value) => (parseNumber(value) ? Number(parseNumber(value)) : undefined);
  let uploaded;
  try {
    uploaded = await uploadDataUrls(images, 'car-images');
  } catch (err) {
    throw new UploadFailedError(err?.message || 'upload failed');
  }

  let createdCar = null;
  try {
    createdCar = await backend.createCar({
      ...car,
      year: Number(parseNumber(car.year)),
      mileage: Number(car.mileage),
      hand: car.hand === '' ? undefined : Number(car.hand),
      images: toStoredImageRefs(images, uploaded),
    });
    return await backend.createAuction({
      carId: createdCar._id,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      startPrice: Number(parseNumber(startPrice)),
      reservePrice: optionalPrice(reservePrice),
      buyNowPrice: optionalPrice(buyNowPrice),
      media: buildAuctionMedia(images, uploaded),
    });
  } catch (err) {
    if (createdCar?._id) {
      try {
        await backend.deleteCar(createdCar._id);
      } catch (cleanupErr) {
        // eslint-disable-next-line no-console
        console.error('Failed to rollback car after auction creation error', cleanupErr);
      }
    }
    throw err;
  }
}

/**
 * The message to show for a failed submission: the server's validation code when
 * it has one, else its message, else the generic fallback.
 * @param {*} err
 * @param {Function} t
 * @returns {string}
 */
export function describeListingError(err, t) {
  if (err instanceof UploadFailedError) return t('validation.mediaUploadFailed');
  const code = getErrorCode(err);
  if (code === 'VALIDATION_MEDIA_REQUIRED') return t('validation.mediaUploadFailed');
  if (code === 'VALIDATION_MEDIA_KEY_REQUIRED') return t('validation.mediaKeyRequired');
  // A field-level validation message ("year must be ...") is more useful than the
  // generic line, so it is shown when the server sent one.
  if (code === 'VALIDATION_ERROR') return getErrorMessage(err, t('validation.error'));
  // No card on file, or a fee still owed: both are settled on the payments page.
  if (code === 'PAYMENT_METHOD_REQUIRED' || code === 'OUTSTANDING_FEES') {
    return `${t(`money.errors.${code}`)} ${t('money.settleInBilling')}`;
  }
  // The marketplace asks private sellers to be verified first.
  if (code === 'IDENTITY_REQUIRED') return t('validation.identityRequired');
  if (code === 'INVALID_UPLOAD') return t('validation.mediaUploadFailed');
  return getErrorMessage(err, t('createAuction.failedToCreateAuction'));
}
