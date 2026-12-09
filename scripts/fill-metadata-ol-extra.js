// Fills year/cover for books that already have an Open Library work link
// (metadataUrl) but are still missing year or cover, using the work's
// covers[] and its editions' publish_date. OL host, resumable jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/ol-extra-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 8);
const TIMEOUT = 15000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (i + 1)); continue; }
      if (!res.ok) return null;
      return await res.json();
    } catch { await sleep(800 * (i + 1)); }
  }
  return null;
}

const yearOf = (s) => {
  const m = String(s || '').match(/(1[0-9]{3}|20[0-9]{2})/);
  return m ? +m[1] : 0;
};

async function lookup(book) {
  const m = String(book.metadataUrl || '').match(/openlibrary\.org(\/works\/OL\d+W)/);
  if (!m) return null;
  const base = 'https://openlibrary.org' + m[1];
  const out = { year: 0, cover: '', d: '', mu: '' };
  const work = await getJSON(base + '.json');
  if (work && Array.isArray(work.covers) && work.covers.length) {
    const id = work.covers.find(c => Number.isInteger(c));
    if (id) out.cover = `https://covers.openlibrary.org/b/id/${id}-L.jpg?default=false`;
  }
  const eds = await getJSON(base + '/editions.json?limit=10');
  if (eds && eds.entries) {
    const years = eds.entries.map(e => yearOf(e.publish_date || e.date)).filter(Boolean);
    if (years.length) out.year = Math.min(...years);
  }
  return (out.year || out.cover) ? out : null;
}

function loadAssignment(file, name) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]*?);\\s*$'));
  if (!m) throw new Error('Missing window.' + name + ' in ' + file);
  return JSON.parse(m[1]);
}

async function main() {
  fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
  const dataFile = path.join(DATA_DIR, 'data.js');
  const picksFile = path.join(DATA_DIR, 'picks.js');
  const DATA = loadAssignment(dataFile, 'DATA');
  const PICKS = loadAssignment(picksFile, 'ABHIJIT_PICKS');

  const done = new Set();
  if (fs.existsSync(RESULTS)) {
    for (const line of fs.readFileSync(RESULTS, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).id); } catch {}
    }
  }

  const seen = new Map();
  for (const b of [...DATA.books, ...PICKS]) {
    if ((!b.year || !b.cover) && /openlibrary\.org\/works\/OL\d+W/.test(b.metadataUrl || '')) {
      const id = ident(b);
      if (!seen.has(id)) seen.set(id, b);
    }
  }
  const queue = [...seen.entries()].filter(([id]) => !done.has(id));
  console.log(`books with OL link missing year/cover: ${seen.size}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, matched = 0;
  const worker = async () => {
    while (i < queue.length) {
      const [id, book] = queue[i++];
      const res = await lookup(book);
      out.write(JSON.stringify({ id, ...res }) + '\n');
      if (res) matched++;
      if (i % 50 === 0) console.log(`${i}/${queue.length} fetched, ${matched} matched`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  out.end();
  console.log('fetch phase complete');

  const results = new Map();
  for (const line of fs.readFileSync(RESULTS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); results.set(r.id, r); } catch {}
  }
  let touched = 0;
  const apply = (b) => {
    const r = results.get(ident(b));
    if (!r) return;
    let ch = false;
    if (!b.year && r.year) { b.year = String(r.year); ch = true; }
    if (!b.cover && r.cover) { b.cover = r.cover; ch = true; }
    if (ch) touched++;
  };
  DATA.books.forEach(apply);
  PICKS.forEach(apply);
  fs.writeFileSync(dataFile, 'window.DATA=' + JSON.stringify(DATA) + ';\n');
  fs.writeFileSync(picksFile, 'window.ABHIJIT_PICKS = ' + JSON.stringify(PICKS, null, 2) + ';\n');
  console.log(`merged: ${touched} books updated`);
}

main().catch(e => { console.error(e); process.exit(1); });
