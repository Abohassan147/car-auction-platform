/**
 * Reads pictures of documents exactly as the server does, and says what it found.
 * For trying real photographs before trusting the reader:
 *
 *   npx tsx scripts/read-document.ts photo1.jpg photo2.png
 *
 * Nothing leaves this machine, and nothing is stored.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createDocumentReader } from '../src/services/documentReader.ts';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Give one or more pictures: npx tsx scripts/read-document.ts photo.jpg');
  process.exit(1);
}

const read = createDocumentReader();
const rows = [];
for (const file of files) {
  const started = Date.now();
  const type = file.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg';
  const reading = await read(await readFile(file), type);
  rows.push({
    picture: path.basename(file),
    'identity number': reading.idNumber ?? '-',
    'does not check out': reading.rejected.join(', ') || '-',
    'other numbers': reading.numbers.filter((n) => n !== reading.idNumber).join(', ') || '-',
    'leaned (deg)': reading.skew,
    turned: reading.quarterTurns * 90,
    note: reading.read ? '' : (reading.reason ?? ''),
    ms: Date.now() - started,
  });
}
console.table(rows);
await read.close();
