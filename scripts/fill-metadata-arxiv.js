// Fourth-pass metadata fill via the arXiv API for papers still missing
// fields after the Open Library / Wikipedia passes. Fills description
// (abstract), year (published), and an arXiv link.
// Resumable: results append to .tmp-metadata/arxiv-results.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/arxiv-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 4);
const TIMEOUT = 20000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// arXiv asks for at most ~1 request per 3 seconds
let lastReq = 0;
async function throttle() {
  const wait = 3100 - (Date.now() - lastReq);
  if (wait > 0) await sleep(wait);
  lastReq = Date.now();
}

async function getText(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      await throttle();
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
      if (res.status === 429 || res.status >= 500) { await sleep(3000 * (i + 1)); continue; }
      if (!res.ok) return null;
      return await res.text();
    } catch { await sleep(1000 * (i + 1)); }
  }
  return null;
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
};

function looksLikePaper(book) {
  // only bother for books that smell like papers: colon subtitle, et al., or techy titles
  return /:\s|\bet al\.?\b|\barxiv\b|preprint/i.test(book.title + ' ' + book.author);
}

async function lookup(book) {
  const bases = [...new Set([
    String(book.title).replace(/"/g, ' ').trim(),
    String(book.title).split(/:| — | – /)[0].replace(/"/g, ' ').trim(),
  ].filter(t => t.length >= 8))];
  for (const title of bases) {
    const url = 'https://export.arxiv.org/api/query?search_query=' +
      encodeURIComponent('all:"' + title + '"') + '&max_results=5';
    const xml = await getText(url);
    if (!xml) continue;
    const hit = pickEntry(xml, book);
    if (hit) return hit;
  }
  return null;
}

function pickEntry(xml, book) {
  const entries = xml.split('<entry>').slice(1);
  const t = norm(book.title);
  const head = norm(String(book.title).split(/:| — | – /)[0]);
  for (const e of entries) {
    const et = norm(tag(e, 'title'));
    const ok = et === t || et === head ||
      (et.length >= 10 && (t.startsWith(et) || et.startsWith(t.slice(0, 60))));
    if (!ok) continue;
    const published = tag(e, 'published');
    return {
      d: tag(e, 'summary').replace(/\s+/g, ' ').trim().slice(0, 1500),
      year: published ? +published.slice(0, 4) : 0,
      cover: '',
      mu: tag(e, 'id'),
    };
  }
  return null;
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
    if (!looksLikePaper(b)) continue;
    if (b.d && b.year && b.metadataUrl) continue;
    const id = ident(b);
    if (!seen.has(id)) seen.set(id, b);
  }
  let queue = [...seen.entries()].filter(([id]) => !done.has(id));
  if (process.env.LIMIT) queue = queue.slice(0, +process.env.LIMIT);
  console.log(`paper-like books needing fields: ${seen.size}, already done: ${done.size}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, matched = 0;
  const worker = async () => {
    while (i < queue.length) {
      const idx = i++;
      const [id, book] = queue[idx];
      const res = await lookup(book);
      out.write(JSON.stringify({ id, ...res }) + '\n');
      if (res) matched++;
      if ((idx + 1) % 50 === 0) console.log(`${idx + 1}/${queue.length} fetched, ${matched} matched`);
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
}

main().catch(e => { console.error(e); process.exit(1); });
