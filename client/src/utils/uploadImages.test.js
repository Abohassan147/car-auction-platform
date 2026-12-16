/**
 * The size a photo is sent at, and what the helpers do where there is no browser to
 * draw with.
 */
import { describe, expect, test } from 'vitest';
import { MAX_IMAGE_SIDE, downscaleDataUrl, fitWithin, isPreviewRef, toStoredImageRefs } from './uploadImages';

describe('fitWithin', () => {
  test('a photo larger than the limit is scaled so its longer side is the limit', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: MAX_IMAGE_SIDE, height: 1500, resized: true });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1500, height: MAX_IMAGE_SIDE, resized: true });
  });

  test('a photo within the limit is left alone and never enlarged', () => {
    expect(fitWithin(2000, 1200)).toEqual({ width: 2000, height: 1200, resized: false });
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480, resized: false });
  });
});

describe('downscaleDataUrl', () => {
  test('without a browser to draw with, the picture comes back as it was', async () => {
    const original = 'data:image/jpeg;base64,AAAA';
    expect(await downscaleDataUrl(original)).toBe(original);
  });
});

describe('what reaches the API', () => {
  test('previews are replaced by their keys and anything else unsendable is dropped', () => {
    const preview = 'data:image/jpeg;base64,AAAA';
    const uploaded = new Map([[preview, { key: 'car-images/1.jpg' }]]);
    expect(toStoredImageRefs([preview, 'car-images/0.jpg', 'blob:x', ''], uploaded)).toEqual([
      'car-images/1.jpg',
      'car-images/0.jpg',
    ]);
    expect(isPreviewRef('blob:x')).toBe(true);
  });
});
