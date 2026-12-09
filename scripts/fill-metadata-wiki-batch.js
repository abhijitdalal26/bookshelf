// Batched Wikipedia metadata fill. Packs ~40 books' title candidates into
// single action=query requests (titles= accepts up to 50), so the whole
// backlog costs ~1k requests instead of ~20k. Fills description (lead
// extract), year, cover (page image) and a Wikipedia link — only empty fields.
// Resumable: results append to .tmp-metadata/wiki-batch-results.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/wiki-batch-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 3);
const BOOKS_PER_REQUEST = +(process.env.BOOKS_PER_REQUEST || 40);
const TIMEOUT = 20000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const baseNorm = (v) => norm(String(v || '').replace(/\s*\([^)]*\)\s*$/, ''));
const ident = (b) => norm(b.title) + '|' + norm(b.author);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let lastReq = 0;
async function throttle() {
  const wait = 1100 - (Date.now() - lastReq);
  if (wait > 0) await sleep(wait);
  lastReq = Date.now();
}

async function getJSON(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      await throttle();
      const res = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'User-Agent': 'bookshelf-metadata-fill/1.0 (personal bookshelf)' },
      });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) { await sleep(4000 * (i + 1)); continue; }
      if (!res.ok) return null;
      const text = await res.text();
      if (/too many requests|request has been blocked/i.test(text.slice(0, 300))) {
        await sleep(8000 * (i + 1));
        continue;
      }
      try { return JSON.parse(text); } catch { return null; }
    } catch { await sleep(1000 * (i + 1)); }
  }
  return null;
}

function surnames(author) {
  return String(author || '').split(/,|\band\b|&/i)
    .map(part => {
      const words = norm(part).match(/[a-z]+/g) || [];
      return words.length ? words[words.length - 1] : '';
    })
    .filter(s => s.length >= 4);
}

const BOOKISH = /book|novel|memoir|autobiograph|biograph|epic|poem|poetry|publication|written work|text by|novella|anthology|almanac|journal|diary|letters|sermon| scripture|religious text|philosophical|treatise|essay|kids|children'?s|picture book|comic|graphic novel|manga|fan ?fiction|role-playing|guidebook|textbook|cookbook|self-help|inspirational|devotional/i;

function looksLikeBook(page, book) {
  if (!page || page.missing !== undefined) return false;
  const extract = page.extract || '';
  if (!extract || /may refer to|can refer to|could refer to/i.test(extract.slice(0, 200))) return false;
  const gloss = page.description || '';
  if (!BOOKISH.test(gloss) && !/\b(is|was|are) an? [\w-]+ (book|novel|memoir|epic|poem|novella|text|work|comic|manga)\b/i.test(extract)) return false;
  const sur = surnames(book.author);
  if (!sur.length) return true;
  const hay = norm(extract + ' ' + gloss + ' ' + (page.title || ''));
  return sur.some(s => hay.includes(s));
}

const SUFFIXES = ['', ' (novel)', ' (book)', ' (fiction)', ' (memoir)', ' (autobiography)', ' (text)'];

function candidatesFor(book) {
  const full = String(book.title || '').trim();
  const head = full.split(/:| — | – | - |\(/)[0].trim();
  const bases = [...new Set([full, head].filter(t => t.length >= 3))];
  const out = [];
  for (const b of bases) for (const s of SUFFIXES) out.push(b + s);
  return [...new Set(out)];
}

async function fetchPages(titles) {
  // split into batches under the URL length cap
  const batches = [];
  let cur = [], len = 0;
  for (const t of titles) {
    if (len + t.length > 1400 && cur.length) { batches.push(cur); cur = []; len = 0; }
    cur.push(t); len += t.length + 1;
  }
  if (cur.length) batches.push(cur);
  const pages = [];
  for (const batch of batches) {
    const q = new URLSearchParams({
      action: 'query', format: 'json', origin: '*', redirects: '1',
      prop: 'extracts|pageimages|description|info',
      inprop: 'url', exintro: '1', explaintext: '1', exsectionformat: 'plain',
      piprop: 'thumbnail', pithumbsize: '500',
      titles: batch.join('|'),
    });
    const j = await getJSON('https://en.wikipedia.org/w/api.php?' + q);
    if (j && j.query) pages.push(...Object.values(j.query.pages || {}));
  }
  return pages;
}

function pickPage(pages, candidates, book) {
  const byExact = new Map(), byBase = new Map();
  for (const p of pages) {
    if (p.missing !== undefined) continue;
    byExact.set(norm(p.title), p);
    const bk = baseNorm(p.title);
    if (!byBase.has(bk)) byBase.set(bk, p);
  }
  const seen = new Set();
  for (const title of candidates) {
    const page = byExact.get(norm(title)) || byBase.get(baseNorm(title));
    if (!page || seen.has(page.pageid)) continue;
    seen.add(page.pageid);
    if (!looksLikeBook(page, book)) continue;
    const extract = String(page.extract || '').replace(/\s+/g, ' ').trim();
    const out = {
      d: extract.length > 1200 ? extract.slice(0, 1200).replace(/\s+\S*$/, '') + '…' : extract,
      year: 0,
      cover: page.thumbnail?.source || '',
      mu: page.canonicalurl || page.fullurl || ('https://en.wikipedia.org/wiki/' + encodeURIComponent(page.title)),
    };
    const ym = extract.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
    if (ym) out.year = +ym[1];
    return out;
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
    if (b.d && b.year && b.cover && b.metadataUrl) continue;
    const id = ident(b);
    if (!seen.has(id)) seen.set(id, b);
  }
  const queue = [...seen.entries()]
    .sort((a, b) => (b[1].recommenders || 0) - (a[1].recommenders || 0))
    .filter(([id]) => !done.has(id));
  console.log(`books needing fields: ${seen.size}, already done: ${done.size}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, matched = 0;

  const worker = async () => {
    while (i < queue.length) {
      const chunk = queue.slice(i, i + BOOKS_PER_REQUEST);
      i += chunk.length;
      // gather unique titles across the chunk, remember each book's candidates
      const allTitles = [];
      const seenTitles = new Set();
      for (const [, book] of chunk) {
        for (const t of candidatesFor(book)) {
          if (!seenTitles.has(t)) { seenTitles.add(t); allTitles.push(t); }
        }
      }
      const pages = await fetchPages(allTitles);
      for (const [id, book] of chunk) {
        const res = pickPage(pages, candidatesFor(book), book);
        out.write(JSON.stringify({ id, ...res }) + '\n');
        if (res) matched++;
      }
      if (i % (BOOKS_PER_REQUEST * 5) < BOOKS_PER_REQUEST)
        console.log(`${Math.min(i, queue.length)}/${queue.length} fetched, ${matched} matched`);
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
