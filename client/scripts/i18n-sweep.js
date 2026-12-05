const fs = require('fs');
const path = require('path');

function walk(dir, acc = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, acc);
    else if (/\.(jsx|js)$/.test(f.name) && !f.name.endsWith('.test.js')) acc.push(p);
  }
  return acc;
}

function hasNestedString(obj, keyPath) {
  const parts = keyPath.split('.');
  let o = obj;
  for (const part of parts) {
    if (o == null || typeof o !== 'object' || !(part in o)) return false;
    o = o[part];
  }
  return typeof o === 'string';
}

const srcRoot = path.join(__dirname, '..', 'src');
const files = walk(srcRoot).filter((fp) => !fp.includes(`${path.sep}i18n${path.sep}`));

const re = /\bt\(\s*['"]([^'"]+)['"]/g;
const keys = new Set();
for (const fp of files) {
  const s = fs.readFileSync(fp, 'utf8');
  let m;
  while ((m = re.exec(s))) keys.add(m[1]);
}

const enPath = path.join(srcRoot, 'i18n', 'locales', 'en', 'common.json');
const en = JSON.parse(fs.readFileSync(enPath, 'utf8'));

const missingFromCode = [...keys].filter((k) => !hasNestedString(en, k)).sort();

const he = JSON.parse(fs.readFileSync(path.join(srcRoot, 'i18n', 'locales', 'he', 'common.json'), 'utf8'));
const ar = JSON.parse(fs.readFileSync(path.join(srcRoot, 'i18n', 'locales', 'ar', 'common.json'), 'utf8'));

function leafKeys(obj, prefix = '') {
  const out = [];
  for (const x of Object.keys(obj || {})) {
    const q = prefix ? `${prefix}.${x}` : x;
    const v = obj[x];
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...leafKeys(v, q));
    else out.push(q);
  }
  return out;
}

const union = new Set([...leafKeys(en), ...leafKeys(he), ...leafKeys(ar)]);
const heSet = new Set(leafKeys(he));
const arSet = new Set(leafKeys(ar));
const enSet = new Set(leafKeys(en));

function parityMissing(set, label) {
  const m = [...union].filter((k) => !set.has(k)).sort();
  return { label, missing: m };
}

console.log(
  JSON.stringify(
    {
      totalKeys: keys.size,
      missingFromCodeInEn: missingFromCode,
      parity: [parityMissing(enSet, 'en'), parityMissing(heSet, 'he'), parityMissing(arSet, 'ar')].map(
        ({ label, missing: m }) => ({ label, missingCount: m.length, missing: m.slice(0, 40) })
      ),
    },
    null,
    2
  )
);
