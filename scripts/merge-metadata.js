// Merges every .tmp-metadata/*.jsonl result file into site/data/data.js and
// site/data/picks.js, filling only empty fields. Safe to run any time.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const TMP = path.join(__dirname, '../.tmp-metadata');

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

function loadAssignment(file, name) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]*?);\\s*$'));
  if (!m) throw new Error('Missing window.' + name + ' in ' + file);
  return JSON.parse(m[1]);
}

const results = new Map();
for (const f of fs.readdirSync(TMP).filter(f => f.endsWith('.jsonl'))) {
  let n = 0;
  for (const line of fs.readFileSync(path.join(TMP, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (!r.id) continue;
      // later files win per-field: merge into existing entry
      const cur = results.get(r.id) || {};
      for (const k of ['d', 'year', 'cover', 'mu']) if (r[k] && !cur[k]) cur[k] = r[k];
      results.set(r.id, cur);
      n++;
    } catch {}
  }
  console.log(f, n, 'rows');
}

const dataFile = path.join(DATA_DIR, 'data.js');
const picksFile = path.join(DATA_DIR, 'picks.js');
const DATA = loadAssignment(dataFile, 'DATA');
const PICKS = loadAssignment(picksFile, 'ABHIJIT_PICKS');

let touched = 0;
const apply = (b) => {
  const r = results.get(ident(b));
  if (!r) return;
  let ch = false;
  if (!b.d && r.d) { b.d = r.d; ch = true; }
  if (!b.year && r.year) { b.year = String(r.year); ch = true; }
  if (!b.cover && r.cover) { b.cover = r.cover; ch = true; }
  if (!b.metadataUrl && r.mu) { b.metadataUrl = r.mu; ch = true; }
  if (ch) touched++;
};
DATA.books.forEach(apply);
PICKS.forEach(apply);

fs.writeFileSync(dataFile, 'window.DATA=' + JSON.stringify(DATA) + ';\n');
fs.writeFileSync(picksFile, 'window.ABHIJIT_PICKS = ' + JSON.stringify(PICKS, null, 2) + ';\n');
const stats = [...DATA.books, ...PICKS].reduce((a, b) => {
  for (const k of ['d', 'year', 'cover', 'metadataUrl']) if (!b[k]) a[k] = (a[k] || 0) + 1;
  return a;
}, {});
console.log(`merged: ${touched} books updated; still missing:`, stats);
