// Merges LLM-generated metadata from .tmp-metadata/gen/out-*.jsonl into
// data.js / picks.js. Input rows: {"t":title,"a":author,"d":desc|null,"y":year|null}.
// Matches books by normalized title+author; fills only empty fields.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const GEN_DIR = path.join(__dirname, '../.tmp-metadata/gen');

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

function loadAssignment(file, name) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]*?);\\s*$'));
  if (!m) throw new Error('Missing window.' + name + ' in ' + file);
  return JSON.parse(m[1]);
}

const gen = new Map();
for (const f of fs.readdirSync(GEN_DIR).filter(f => /^out2?-.*\.jsonl$/.test(f))) {
  for (const line of fs.readFileSync(path.join(GEN_DIR, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (!r.t || !r.a) continue;
      const id = norm(r.t) + '|' + norm(r.a);
      if (!gen.has(id)) gen.set(id, r);
    } catch {}
  }
}
console.log('generated rows:', gen.size);

const dataFile = path.join(DATA_DIR, 'data.js');
const picksFile = path.join(DATA_DIR, 'picks.js');
const DATA = loadAssignment(dataFile, 'DATA');
const PICKS = loadAssignment(picksFile, 'ABHIJIT_PICKS');

let touched = 0, matched = 0;
const apply = (b) => {
  const r = gen.get(ident(b));
  if (!r) return;
  matched++;
  let ch = false;
  if (!b.d && r.d) { b.d = r.d; ch = true; }
  if (!b.year && r.y) { b.year = String(r.y); ch = true; }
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
console.log(`matched: ${matched}, updated: ${touched}; still missing:`, stats);
