/**
 * What makes a photo of a document good enough to read, measured on a small copy of
 * each camera frame: is the phone level, does the document fill the guide, is it
 * sharp, is there enough light, is a lamp reflected in it, is the hand steady.
 *
 * Everything here is plain arithmetic on pixels, so it can be tested without a camera.
 */

/** The shapes a guide can have: a plastic card, or a sheet of paper held upright. */
export const SHAPES = {
  card: 85.6 / 54,
  page: 1 / Math.SQRT2,
};

export const LIMITS = {
  /** Degrees the phone may lean and still count as level. */
  tilt: 8,
  /** Average brightness (0-255) under which the picture is too dark to read. */
  dark: 62,
  /** Share of blown-out pixels over which a reflection is hiding part of the document. */
  glare: 0.035,
  /** Average edge strength under which the picture is out of focus or moving. */
  sharp: 4.2,
  /** Brightness step across the guide's border that says "the document's edge is here". */
  edge: 14,
  /** Sides of the guide the document's edge must be found on. One may be under a thumb. */
  sides: 3,
  /** Average change between two frames over which the hand is still moving. */
  steady: 7,
  /** How long everything must stay good before the picture is taken, in milliseconds. */
  holdMs: 900,
};

/**
 * The guide rectangle inside a view of the given size: as large as fits with a margin,
 * in the proportions of the shape.
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function guideRect(viewWidth, viewHeight, shape = 'card', margin = 0.07) {
  const ratio = SHAPES[shape] ?? SHAPES.card;
  const maxWidth = viewWidth * (1 - margin * 2);
  const maxHeight = viewHeight * (1 - margin * 2) * 0.82;
  let width = maxWidth;
  let height = width / ratio;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * ratio;
  }
  return { x: (viewWidth - width) / 2, y: (viewHeight - height) / 2, width, height };
}

/** Brightness of each pixel of an RGBA buffer, 0-255. */
export function luminance(data, width, height) {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  }
  return out;
}

const clampRect = (rect, width, height) => {
  const x0 = Math.max(0, Math.min(width - 1, Math.round(rect.x)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round(rect.y)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.round(rect.x + rect.width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.round(rect.y + rect.height)));
  return { x0, y0, x1, y1 };
};

function mean(lum, width, height, rect) {
  const { x0, y0, x1, y1 } = clampRect(rect, width, height);
  let sum = 0;
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) sum += lum[y * width + x];
  return sum / ((x1 - x0) * (y1 - y0));
}

/**
 * On how many sides of `rect` the brightness steps across the border, which is what the
 * edge of a document lying on a table looks like.
 * @returns {{top: boolean, right: boolean, bottom: boolean, left: boolean, count: number}}
 */
export function edgesAround(lum, width, height, rect) {
  // A thin strip just inside the border against one just outside it, on each side.
  const bandX = Math.max(2, Math.round(rect.width * 0.04));
  const bandY = Math.max(2, Math.round(rect.height * 0.04));
  const inset = { x: rect.x + rect.width * 0.12, width: rect.width * 0.76, y: rect.y + rect.height * 0.12, height: rect.height * 0.76 };
  const step = (inside, outside) => Math.abs(mean(lum, width, height, inside) - mean(lum, width, height, outside)) >= LIMITS.edge;
  const sides = {
    top: step({ x: inset.x, y: rect.y, width: inset.width, height: bandY }, { x: inset.x, y: rect.y - bandY * 1.5, width: inset.width, height: bandY }),
    bottom: step(
      { x: inset.x, y: rect.y + rect.height - bandY, width: inset.width, height: bandY },
      { x: inset.x, y: rect.y + rect.height + bandY * 0.5, width: inset.width, height: bandY }
    ),
    left: step({ x: rect.x, y: inset.y, width: bandX, height: inset.height }, { x: rect.x - bandX * 1.5, y: inset.y, width: bandX, height: inset.height }),
    right: step(
      { x: rect.x + rect.width - bandX, y: inset.y, width: bandX, height: inset.height },
      { x: rect.x + rect.width + bandX * 0.5, y: inset.y, width: bandX, height: inset.height }
    ),
  };
  return { ...sides, count: Object.values(sides).filter(Boolean).length };
}

const scaled = (rect, factor) => ({
  x: rect.x + (rect.width * (1 - factor)) / 2,
  y: rect.y + (rect.height * (1 - factor)) / 2,
  width: rect.width * factor,
  height: rect.height * factor,
});

/**
 * Whether the document sits in the guide, and if not, which way to move.
 * @returns {('fits'|'closer'|'farther'|'none')}
 */
export function distance(lum, width, height, rect) {
  if (edgesAround(lum, width, height, rect).count >= LIMITS.sides) return 'fits';
  // Its edges are outside the guide: it is too close. Looked for first, because the
  // block of print inside a document that is too close can pass for a smaller document.
  for (const factor of [1.1, 1.2, 1.32]) {
    if (edgesAround(lum, width, height, scaled(rect, factor)).count >= LIMITS.sides) return 'farther';
  }
  // Its edges are well inside the guide: it is too far away.
  for (const factor of [0.9, 0.8, 0.68, 0.56]) {
    if (edgesAround(lum, width, height, scaled(rect, factor)).count >= LIMITS.sides) return 'closer';
  }
  return 'none';
}

/** Average strength of the fine detail inside `rect`: high for crisp print, low for a blur. */
export function sharpness(lum, width, height, rect) {
  const { x0, y0, x1, y1 } = clampRect(scaled(rect, 0.9), width, height);
  let sum = 0;
  let count = 0;
  for (let y = Math.max(1, y0); y < Math.min(height - 1, y1); y += 1) {
    for (let x = Math.max(1, x0); x < Math.min(width - 1, x1); x += 1) {
      const i = y * width + x;
      sum += Math.abs(4 * lum[i] - lum[i - 1] - lum[i + 1] - lum[i - width] - lum[i + width]);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

/** Average brightness inside `rect`, and the share of its pixels that are blown out. */
export function light(lum, width, height, rect) {
  const { x0, y0, x1, y1 } = clampRect(scaled(rect, 0.92), width, height);
  let sum = 0;
  let burnt = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const value = lum[y * width + x];
      sum += value;
      if (value >= 250) burnt += 1;
    }
  }
  const count = (x1 - x0) * (y1 - y0);
  return { brightness: sum / count, glare: burnt / count };
}

/** Average change inside `rect` between two frames of the same size. */
export function motion(lum, previous, width, height, rect) {
  if (!previous || previous.length !== lum.length) return Infinity;
  const { x0, y0, x1, y1 } = clampRect(rect, width, height);
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = y * width + x;
      sum += Math.abs(lum[i] - previous[i]);
      count += 1;
    }
  }
  return count ? sum / count : Infinity;
}

/**
 * Where the bubble of the level sits and whether the phone is level. A phone lying
 * flat above a table has both angles near zero.
 * @param {{beta: number|null, gamma: number|null}|null} orientation - From a deviceorientation event; null when the device has no sensor.
 * @returns {{known: boolean, level: boolean, x: number, y: number}} x and y are -1..1.
 */
export function levelOf(orientation) {
  if (!orientation || !Number.isFinite(orientation.beta) || !Number.isFinite(orientation.gamma)) {
    return { known: false, level: true, x: 0, y: 0 };
  }
  const clamp = (value) => Math.max(-1, Math.min(1, value / 30));
  return {
    known: true,
    level: Math.abs(orientation.beta) <= LIMITS.tilt && Math.abs(orientation.gamma) <= LIMITS.tilt,
    x: clamp(orientation.gamma),
    y: clamp(orientation.beta),
  };
}

/**
 * Everything about one frame.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} frame - RGBA pixels.
 * @param {{x: number, y: number, width: number, height: number}} rect - The guide, in the frame's pixels.
 * @param {Uint8ClampedArray|null} previousLum - The brightness of the frame before, for the steadiness check.
 * @param {{beta: number|null, gamma: number|null}|null} orientation
 */
export function checkFrame(frame, rect, previousLum, orientation) {
  const lum = luminance(frame.data, frame.width, frame.height);
  const { brightness, glare } = light(lum, frame.width, frame.height, rect);
  const place = distance(lum, frame.width, frame.height, rect);
  const detail = sharpness(lum, frame.width, frame.height, rect);
  const moved = motion(lum, previousLum, frame.width, frame.height, rect);
  const level = levelOf(orientation);
  const checks = {
    level: level.level,
    fit: place === 'fits',
    light: brightness >= LIMITS.dark && glare <= LIMITS.glare,
    sharp: detail >= LIMITS.sharp,
    steady: moved <= LIMITS.steady,
  };
  // The one thing to say, most useful first.
  let advice = 'ready';
  if (!checks.level) advice = 'tilt';
  else if (brightness < LIMITS.dark) advice = 'dark';
  else if (place === 'closer') advice = 'closer';
  else if (place === 'farther') advice = 'farther';
  else if (place === 'none') advice = 'fit';
  else if (glare > LIMITS.glare) advice = 'glare';
  else if (!checks.sharp) advice = 'blurry';
  else if (!checks.steady) advice = 'hold';
  return {
    lum,
    level,
    checks,
    advice,
    good: Object.values(checks).every(Boolean),
    numbers: { brightness, glare, sharpness: detail, motion: moved, place },
  };
}
