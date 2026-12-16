/**
 * Reading identity documents on the server: the check digit, the numbers pulled out
 * of read text, the engine itself on pictures of made-up cards (level, leaning,
 * upside down, forged), and what is kept afterwards: sealed, never in the clear, and
 * enough to tell that two accounts sent in the same identity number.
 */
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { accountTraces, uploads, type User } from '../src/db/schema.ts';
import { readingsOf, saveUpload, type UploadsContext } from '../src/modules/media/uploads.ts';
import { linksAmong, recordIdentityTraces } from '../src/modules/risk/traces.ts';
import {
  createDocumentReader,
  isValidIsraeliId,
  numbersIn,
  type DocumentReader,
  type DocumentReading,
} from '../src/services/documentReader.ts';
import { dataKeyFrom, fingerprint } from '../src/services/encryptedStorage.ts';
import { createMemoryStorage } from '../src/services/storage.ts';
import { makeUser, openTestDatabase, resetDatabase } from './support/db.ts';

/** A made-up number with a correct check digit, and the same with one digit changed. */
const REAL = '034567123';
const FORGED = '034597123';

describe('the check digit of an identity number', () => {
  test('accepts numbers that fit the rule and refuses those that do not', () => {
    expect(isValidIsraeliId(REAL)).toBe(true);
    expect(isValidIsraeliId('000000018')).toBe(true);
    expect(isValidIsraeliId(FORGED)).toBe(false);
    expect(isValidIsraeliId('123456789')).toBe(false);
    expect(isValidIsraeliId('12345678')).toBe(false);
    expect(isValidIsraeliId('03456712a')).toBe(false);
  });

  test('every single misread digit is caught', () => {
    for (let position = 0; position < 9; position += 1) {
      for (let digit = 0; digit < 10; digit += 1) {
        if (String(digit) === REAL[position]) continue;
        const misread = REAL.slice(0, position) + digit + REAL.slice(position + 1);
        expect(isValidIsraeliId(misread), misread).toBe(false);
      }
    }
  });
});

describe('the numbers in a page of read text', () => {
  test('digits printed with spaces or dashes are one number', () => {
    expect(numbersIn('ID Number\n0 3456712 3\n14.03.1988')).toMatchObject({ idNumbers: [REAL], rejected: [] });
    expect(numbersIn('0-3456712-3').idNumbers).toEqual([REAL]);
  });

  test('a nine-digit number that does not check out is reported, not kept as the identity number', () => {
    expect(numbersIn(`number ${FORGED}`)).toMatchObject({ idNumbers: [], rejected: [FORGED] });
  });

  test('other numbers on the page are listed for comparing with what was typed', () => {
    const found = numbersIn('Licence 51-234567/8 issued 02.11.2021, ref 9981');
    expect(found.numbers).toContain('512345678');
    expect(found.numbers).toContain('02112021');
    // Too short to say anything.
    expect(found.numbers).not.toContain('9981');
  });
});

/** A picture of a card lying on a desk, with the number printed the way cards print it. */
async function photograph(id: string, options: { tilt?: number; glare?: boolean } = {}): Promise<Buffer> {
  const spaced = `${id[0]} ${id.slice(1, 8)} ${id[8]}`;
  const lamp = options.glare
    ? '<defs><radialGradient id="r"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><ellipse cx="800" cy="235" rx="230" ry="120" fill="url(#r)"/>'
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1010" height="640">
    <rect width="1010" height="640" rx="36" fill="#d6e3f1"/>
    <rect x="40" y="150" width="270" height="340" rx="10" fill="#9fb3c8"/>
    <text x="40" y="80" font-family="Arial, sans-serif" font-size="30" fill="#1b2a41">SPECIMEN - NOT A REAL DOCUMENT</text>
    <text x="970" y="190" text-anchor="end" font-family="Arial, sans-serif" font-size="28" fill="#33475b">ID Number</text>
    <text x="970" y="250" text-anchor="end" font-family="Arial, sans-serif" font-size="56" font-weight="700" fill="#0b1524">${spaced}</text>
    <text x="970" y="430" text-anchor="end" font-family="Arial, sans-serif" font-size="28" fill="#33475b">Date of birth</text>
    <text x="970" y="475" text-anchor="end" font-family="Arial, sans-serif" font-size="40" fill="#0b1524">14.03.1988</text>
    ${lamp}
  </svg>`;
  let card = await sharp(Buffer.from(svg)).png().toBuffer();
  if (options.tilt) card = await sharp(card).rotate(options.tilt, { background: '#5b5347' }).png().toBuffer();
  const meta = await sharp(card).metadata();
  return sharp({
    create: { width: meta.width + 240, height: meta.height + 240, channels: 3, background: '#5b5347' },
  })
    .composite([{ input: card, left: 120, top: 120 }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

describe('the engine, on pictures of made-up cards', () => {
  let read: ReturnType<typeof createDocumentReader>;
  beforeAll(() => {
    read = createDocumentReader();
  });
  afterAll(() => read.close());

  test('a level picture and a leaning one give the same, valid number', { timeout: 90_000 }, async () => {
    const level = await read(await photograph(REAL), 'image/jpeg');
    expect(level).toMatchObject({ read: true, idNumber: REAL, rejected: [], quarterTurns: 0 });
    const leaning = await read(await photograph(REAL, { tilt: 12 }), 'image/jpeg');
    expect(leaning).toMatchObject({ read: true, idNumber: REAL });
    expect(Math.abs(leaning.skew)).toBeGreaterThan(8);
  });

  test('an upside-down picture is turned and read', { timeout: 90_000 }, async () => {
    const result = await read(await photograph(REAL, { tilt: 180 }), 'image/jpeg');
    expect(result).toMatchObject({ idNumber: REAL, quarterTurns: 2 });
  });

  test('a forged number is read, found not to check out, and not accepted', { timeout: 90_000 }, async () => {
    const result = await read(await photograph(FORGED), 'image/jpeg');
    expect(result.idNumber).toBeNull();
    expect(result.rejected).toContain(FORGED);
  });

  test('a number hidden by a reflection gives no number rather than a guess', { timeout: 90_000 }, async () => {
    const result = await read(await photograph(REAL, { glare: true }), 'image/jpeg');
    expect(result.idNumber).toBeNull();
  });

  test('a PDF and bytes that are no picture are reported as unread, without failing', async () => {
    expect(await read(Buffer.from('%PDF-1.7'), 'application/pdf')).toMatchObject({ read: false, reason: 'pdf' });
    expect(await read(Buffer.from('not a picture'), 'image/jpeg')).toMatchObject({ read: false, reason: 'error' });
  });
});

describe('what is kept of a reading', () => {
  let database: Database;
  let alice: User;
  let bob: User;
  let carol: User;
  let ctx: UploadsContext;
  const dataKey = dataKeyFrom({ AUTH_SECRET: 'test-secret-test-secret-test-secret-0123' });
  const PDF = (salt: string) => Buffer.from(`%PDF-1.7\n% ${salt}\n1 0 obj\n<<>>\nendobj\n%%EOF\n`);

  /** A reader that "reads" the number written in the file, so these tests need no engine. */
  const reader: DocumentReader = async (bytes) => {
    const idNumber = bytes.toString('utf8').match(/id=(\d{9})/)?.[1] ?? null;
    const reading: DocumentReading = {
      read: true,
      idNumber: idNumber && isValidIsraeliId(idNumber) ? idNumber : null,
      rejected: idNumber && !isValidIsraeliId(idNumber) ? [idNumber] : [],
      numbers: idNumber ? [idNumber] : [],
      skew: 0,
      quarterTurns: 0,
      engine: 'tesseract',
      readAt: new Date(0).toISOString(),
    };
    return reading;
  };

  beforeAll(() => {
    database = openTestDatabase();
  });
  afterAll(() => database.close());
  beforeEach(async () => {
    await resetDatabase(database.db);
    [alice, bob, carol] = await Promise.all([makeUser(database.db), makeUser(database.db), makeUser(database.db)]);
    ctx = {
      db: database.db,
      storage: createMemoryStorage(),
      baseUrl: 'http://media.test',
      secret: 'x'.repeat(32),
      reader,
      dataKey,
    };
  });

  const attach = (id: string) => database.db.update(uploads).set({ attachedAt: new Date() }).where(eq(uploads.id, id));
  const send = async (user: User, text: string) => {
    const row = await saveUpload(ctx, user, 'verification_document', PDF(text));
    await attach(row.id);
    return row;
  };

  test('the number is sealed: it is nowhere in the row in the clear, and an administrator reads it back', async () => {
    const row = await send(alice, `id=${REAL} first photo`);
    expect(row.readingSealed).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(REAL);
    expect(row.idFingerprint).toBe(fingerprint(dataKey, 'israeli-id', REAL));
    expect((await readingsOf(ctx, [row.id])).get(row.id)).toMatchObject({ idNumber: REAL, rejected: [] });
    // With another key it does not open.
    const stranger = { ...ctx, dataKey: dataKeyFrom({ AUTH_SECRET: 'another-secret-another-secret-0123456789' }) };
    expect((await readingsOf(stranger, [row.id])).get(row.id)).toBeNull();
  });

  test('two accounts that sent different pictures of the same identity number are linked', async () => {
    await send(alice, `id=${REAL} photographed at home`);
    await send(bob, `id=${REAL} photographed again, another day`);
    await send(carol, 'id=000000018 somebody else');
    await recordIdentityTraces(database.db);
    expect(await linksAmong(database.db, [alice.id, bob.id, carol.id])).toEqual([
      { a: [alice.id, bob.id].sort()[0], b: [alice.id, bob.id].sort()[1], kind: 'document' },
    ]);
    // What links them is a fingerprint, not the number.
    const traces = await database.db.select().from(accountTraces);
    expect(traces.some((trace) => trace.value.includes(REAL))).toBe(false);
  });

  test('a number that does not check out links nobody, and is shown to the administrator as rejected', async () => {
    const first = await send(alice, `id=${FORGED}`);
    await send(bob, `id=${FORGED} other`);
    expect(first.idFingerprint).toBeNull();
    await recordIdentityTraces(database.db);
    expect(await linksAmong(database.db, [alice.id, bob.id])).toEqual([]);
    expect((await readingsOf(ctx, [first.id])).get(first.id)).toMatchObject({ idNumber: null, rejected: [FORGED] });
  });

  test('other kinds of file are not read, and without a reader nothing is kept', async () => {
    const deal = await saveUpload(ctx, alice, 'deal_document', PDF(`id=${REAL}`));
    expect(deal).toMatchObject({ readingSealed: null, idFingerprint: null });
    const off = await saveUpload({ ...ctx, reader: null }, alice, 'verification_document', PDF(`id=${REAL} x`));
    expect(off).toMatchObject({ readingSealed: null, idFingerprint: null });
  });
});
