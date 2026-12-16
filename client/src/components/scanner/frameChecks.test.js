import { describe, expect, test } from 'vitest';
import { LIMITS, checkFrame, guideRect, levelOf } from './frameChecks';

const WIDTH = 320;
const HEIGHT = 420;
const guide = guideRect(WIDTH, HEIGHT, 'card');
const FLAT = { beta: 1, gamma: -2 };

/**
 * A camera frame: a table, and on it a card with lines of print. `scale` makes the
 * card larger or smaller than the guide; `blur` smears it; `light` dims everything.
 */
function frame({ scale = 1, blur = 0, light = 1, glare = false, shift = 0, table = 70, paper = 205 } = {}) {
  const card = {
    x: guide.x + (guide.width * (1 - scale)) / 2 + shift,
    y: guide.y + (guide.height * (1 - scale)) / 2,
    width: guide.width * scale,
    height: guide.height * scale,
  };
  let lum = new Float32Array(WIDTH * HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      let value = table;
      const inside = x >= card.x && x < card.x + card.width && y >= card.y && y < card.y + card.height;
      if (inside) {
        value = paper;
        // Print: short dark dashes in rows, like words in lines.
        const row = Math.floor((y - card.y) / (6 * scale));
        const column = Math.floor((x - card.x) / (3 * scale));
        const inMargins = x > card.x + card.width * 0.14 && x < card.x + card.width * 0.86 && y > card.y + card.height * 0.16 && y < card.y + card.height * 0.84;
        if (inMargins && row % 2 === 0 && column % 3 !== 0) value = 45;
        if (glare && Math.hypot(x - (card.x + card.width * 0.6), y - (card.y + card.height * 0.5)) < card.width * 0.2) value = 255;
      }
      lum[y * WIDTH + x] = value * light;
    }
  }
  for (let pass = 0; pass < blur; pass += 1) {
    const next = new Float32Array(lum.length);
    for (let y = 1; y < HEIGHT - 1; y += 1) {
      for (let x = 1; x < WIDTH - 1; x += 1) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) sum += lum[(y + dy) * WIDTH + x + dx];
        next[y * WIDTH + x] = sum / 9;
      }
    }
    lum = next;
  }
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < lum.length; i += 1) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = lum[i];
    data[i * 4 + 3] = 255;
  }
  return { data, width: WIDTH, height: HEIGHT };
}

/** The same frame seen twice, so that the steadiness check has something to compare. */
const steadyCheck = (options, orientation = FLAT) => {
  const picture = frame(options);
  const first = checkFrame(picture, guide, null, orientation);
  return checkFrame(picture, guide, first.lum, orientation);
};

describe('a frame that is good to read', () => {
  test('a card filling the guide, level, sharp, lit and still is accepted', () => {
    const result = steadyCheck();
    expect(result.checks).toEqual({ level: true, fit: true, light: true, sharp: true, steady: true });
    expect(result).toMatchObject({ good: true, advice: 'ready' });
  });

  test('the first frame is never accepted: nothing says the hand is still yet', () => {
    const result = checkFrame(frame(), guide, null, FLAT);
    expect(result.checks.steady).toBe(false);
    expect(result).toMatchObject({ good: false, advice: 'hold' });
  });

  test('a card on a light table is found as well as one on a dark table', () => {
    expect(steadyCheck({ table: 235, paper: 150 }).checks.fit).toBe(true);
  });
});

describe('what stops the shutter, and what the user is told', () => {
  test('a tilted phone', () => {
    const result = steadyCheck({}, { beta: 3, gamma: LIMITS.tilt + 4 });
    expect(result.checks.level).toBe(false);
    expect(result).toMatchObject({ good: false, advice: 'tilt' });
  });

  test('a document too far away', () => {
    expect(steadyCheck({ scale: 0.7 })).toMatchObject({ good: false, advice: 'closer' });
  });

  test('a document too close', () => {
    expect(steadyCheck({ scale: 1.14 })).toMatchObject({ good: false, advice: 'farther' });
  });

  test('no document in the frame at all', () => {
    const empty = steadyCheck({ scale: 0.02 });
    expect(empty.checks.fit).toBe(false);
    expect(empty.advice).toBe('fit');
  });

  test('a document slid half out of the frame', () => {
    expect(steadyCheck({ shift: guide.width * 0.4 }).checks.fit).toBe(false);
  });

  test('too dark', () => {
    expect(steadyCheck({ light: 0.22 })).toMatchObject({ good: false, advice: 'dark' });
  });

  test('a lamp reflected on the document', () => {
    const result = steadyCheck({ glare: true });
    expect(result.checks.light).toBe(false);
    expect(result).toMatchObject({ good: false, advice: 'glare' });
  });

  test('out of focus', () => {
    const result = steadyCheck({ blur: 10 });
    expect(result.checks.sharp).toBe(false);
    expect(result).toMatchObject({ good: false, advice: 'blurry' });
  });

  test('a moving hand', () => {
    const before = checkFrame(frame({ shift: -9 }), guide, null, FLAT);
    const result = checkFrame(frame({ shift: 9 }), guide, before.lum, FLAT);
    expect(result.checks.steady).toBe(false);
  });
});

describe('the level', () => {
  test('a device with no tilt sensor is not held back by it', () => {
    expect(levelOf(null)).toEqual({ known: false, level: true, x: 0, y: 0 });
    expect(steadyCheck({}, null).good).toBe(true);
  });

  test('the bubble sits in the middle when flat and moves with the tilt, no further than the edge', () => {
    expect(levelOf({ beta: 0, gamma: 0 })).toMatchObject({ known: true, level: true, x: 0, y: 0 });
    const leaning = levelOf({ beta: -15, gamma: 15 });
    expect(leaning.level).toBe(false);
    expect(leaning.x).toBeGreaterThan(0);
    expect(leaning.y).toBeLessThan(0);
    expect(levelOf({ beta: 80, gamma: -80 })).toMatchObject({ x: -1, y: 1 });
  });
});

describe('the guide', () => {
  test('a card is wider than tall, a page taller than wide, and both stay inside the view', () => {
    const card = guideRect(390, 700, 'card');
    const page = guideRect(390, 700, 'page');
    expect(card.width / card.height).toBeCloseTo(85.6 / 54, 2);
    expect(page.height / page.width).toBeCloseTo(Math.SQRT2, 2);
    for (const rect of [card, page]) {
      expect(rect.x).toBeGreaterThan(0);
      expect(rect.y).toBeGreaterThan(0);
      expect(rect.x + rect.width).toBeLessThan(390);
      expect(rect.y + rect.height).toBeLessThan(700);
    }
  });
});
