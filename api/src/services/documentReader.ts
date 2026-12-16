/**
 * Reads the numbers off a photographed document, on this server.
 *
 * A seller proves who they are with a picture of an identity card or a trade licence.
 * The picture is levelled, cleaned up and read by an OCR engine that runs in this
 * process, with its language files from node_modules: the picture is never sent
 * anywhere. What comes out is the numbers printed on the document, and, for an
 * identity card, the identity number, accepted only if its check digit fits. A number
 * that does not check out is a misread or a forgery, and is reported as such rather
 * than stored as if it were right.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import { createWorker, type Worker } from 'tesseract.js';

export interface DocumentReading {
  /** False when nothing could be read at all (a PDF, an unreadable picture, an error). */
  read: boolean;
  /** Why not, when `read` is false. */
  reason?: 'pdf' | 'unreadable' | 'error';
  /** The identity number, when one was found whose check digit fits. Otherwise null. */
  idNumber: string | null;
  /** Nine-digit numbers that were read but do not check out: a misread, or a forged number. */
  rejected: string[];
  /** Every run of five to twelve digits on the document, for comparing with what was typed. */
  numbers: string[];
  /** How far the picture leaned, in degrees, and how it had to be turned to be read. */
  skew: number;
  quarterTurns: number;
  engine: 'tesseract';
  readAt: string;
}

/** Reads a stored file; never throws. */
export type DocumentReader = (bytes: Buffer, contentType: string) => Promise<DocumentReading>;

/** The check digit rule of an Israeli identity number: nine digits, weights 1, 2, 1, 2... */
export function isValidIsraeliId(value: string): boolean {
  if (!/^\d{9}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    const step = Number(value[i]) * ((i % 2) + 1);
    sum += step > 9 ? step - 9 : step;
  }
  return sum % 10 === 0;
}

/**
 * The numbers in a page of read text. Digits printed with spaces or dashes between
 * them ("0 3456712 3") are one number.
 */
export function numbersIn(text: string): { idNumbers: string[]; rejected: string[]; numbers: string[] } {
  const numbers = new Set<string>();
  const idNumbers = new Set<string>();
  const rejected = new Set<string>();
  for (const match of text.matchAll(/\d(?:[ \-./]?\d){4,13}/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 5 && digits.length <= 12) numbers.add(digits);
    if (digits.length === 9) (isValidIsraeliId(digits) ? idNumbers : rejected).add(digits);
    // A date or a serial printed right beside the number can run into it.
    else if (digits.length > 9) {
      for (let i = 0; i + 9 <= digits.length; i += 1) {
        const part = digits.slice(i, i + 9);
        if (isValidIsraeliId(part) && (i === 0 || i + 9 === digits.length)) idNumbers.add(part);
      }
    }
  }
  return { idNumbers: [...idNumbers], rejected: [...rejected], numbers: [...numbers] };
}

/**
 * How far the lines of print lean, in degrees. Lines of print are dark rows with light
 * gaps between them, so when the picture is level the darkness changes most from one
 * row to the next. A small copy is turned through every angle and that change measured.
 */
export async function estimateSkew(upright: Buffer): Promise<number> {
  const small = await sharp(upright).resize({ width: 420 }).grayscale().normalize().png().toBuffer();
  const swing = async (angle: number): Promise<number> => {
    const { data, info } = await sharp(small)
      .rotate(angle, { background: '#808080' })
      .threshold(110)
      .raw()
      .toBuffer({ resolveWithObject: true });
    let previous = 0;
    let energy = 0;
    for (let y = 0; y < info.height; y += 1) {
      let dark = 0;
      for (let x = 0; x < info.width; x += 1) if (data[(y * info.width + x) * info.channels] === 0) dark += 1;
      if (y > 0) energy += (dark - previous) ** 2;
      previous = dark;
    }
    return energy / info.width ** 2;
  };
  let best = { angle: 0, score: -1 };
  for (let angle = -45; angle <= 45; angle += 1.5) {
    const score = await swing(angle);
    if (score > best.score) best = { angle, score };
  }
  const coarse = best.angle;
  for (let angle = coarse - 1.5; angle <= coarse + 1.5; angle += 0.5) {
    const score = await swing(angle);
    if (score > best.score) best = { angle, score };
  }
  return best.angle;
}

const require = createRequire(import.meta.url);
/** The folder of the engine's English data, which is all that reading digits needs. */
const languageFolder = (): string =>
  path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

/**
 * The reader the server uses. The engine is started on the first document and kept;
 * documents are read one at a time, in the order they arrive.
 */
export function createDocumentReader(): DocumentReader & { close: () => Promise<void> } {
  let worker: Promise<Worker> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const engine = (): Promise<Worker> =>
    (worker ??= (async () => {
      const started = await createWorker('eng', 1, { langPath: languageFolder(), gzip: true, cacheMethod: 'none' });
      // Only digits are wanted, wherever on the page they are.
      await started.setParameters({ tessedit_char_whitelist: '0123456789 -./' });
      await started.setParameters({ tessedit_pageseg_mode: '11' as never });
      return started;
    })());

  const nothing = (reason: DocumentReading['reason']): DocumentReading => ({
    read: false,
    reason,
    idNumber: null,
    rejected: [],
    numbers: [],
    skew: 0,
    quarterTurns: 0,
    engine: 'tesseract',
    readAt: new Date().toISOString(),
  });

  const readPicture = async (bytes: Buffer): Promise<DocumentReading> => {
    // Upright as the camera meant it, then level.
    const upright = await sharp(bytes).rotate().toBuffer();
    const skew = await estimateSkew(upright);
    const reader = await engine();
    let best: DocumentReading | null = null;
    // Level first. If no number checks out the picture may be upside down or on its side.
    for (const quarterTurns of [0, 2, 1, 3]) {
      const prepared = await sharp(upright)
        .rotate(skew + quarterTurns * 90, { background: '#808080' })
        .resize({ width: 2000 })
        .grayscale()
        .normalize()
        .png()
        .toBuffer();
      const { data } = await reader.recognize(prepared);
      const found = numbersIn(data.text);
      const reading: DocumentReading = {
        read: found.numbers.length > 0,
        ...(found.numbers.length > 0 ? {} : { reason: 'unreadable' as const }),
        idNumber: found.idNumbers[0] ?? null,
        rejected: found.rejected,
        numbers: found.numbers,
        skew,
        quarterTurns,
        engine: 'tesseract',
        readAt: new Date().toISOString(),
      };
      if (reading.idNumber) return reading;
      if (!best || reading.numbers.length > best.numbers.length) best = reading;
    }
    return best ?? nothing('unreadable');
  };

  const read: DocumentReader = (bytes, contentType) => {
    if (contentType === 'application/pdf') return Promise.resolve(nothing('pdf'));
    const next = queue.then(() => readPicture(bytes)).catch(() => nothing('error'));
    queue = next;
    return next;
  };
  return Object.assign(read, {
    close: async () => {
      const running = worker;
      worker = null;
      if (running) await (await running).terminate();
    },
  });
}
