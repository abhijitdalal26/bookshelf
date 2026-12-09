// Third-pass metadata fill via Wikipedia for books still missing fields
// after fill-metadata.js (Open Library). Fills description (page extract),
// year (parsed from the lead), cover (page image) and a Wikipedia link.
// Resumable: results append to .tmp-metadata/wiki-results.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/wiki-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 4);
const TIMEOUT = 15000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// global throttle: Wikimedia rate-limits aggressively; stay polite
let lastReq = 0;
async function throttle() {
  const wait = 2000 - (Date.now() - lastReq);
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
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (i + 1)); continue; }
      if (!res.ok) return null;
      const text = await res.text();
      if (/too many requests|request has been blocked/i.test(text.slice(0, 300))) {
        await sleep(5000 * (i + 1));
        continue;
      }
      try { return JSON.parse(text); } catch { return null; }
    } catch { await sleep(800 * (i + 1)); }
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

const BOOKISH = /book|novel|memoir|autobiograph|biograph|epic|poem|poetry|publication|written work|text by|novella|anthology|almanac|journal|diary|letters|sermon| scripture|religious text|philosophical|treatise|essay/i;

function looksLikeBook(page, book) {
  if (!page || page.missing !== undefined) return false;
  const gloss = page.description || '';
  const extract = page.extract || '';
  if (!extract || /may refer to|can refer to|could refer to/i.test(extract.slice(0, 200))) return false;
  if (!BOOKISH.test(gloss) && !/\b(is|was|are) an? [\w-]+ (book|novel|memoir|epic|poem|novella|text|work)\b/i.test(extract)) return false;
  const sur = surnames(book.author);
  if (!sur.length) return true;
  const hay = norm(extract + ' ' + gloss);
  return sur.some(s => hay.includes(s));
}

async function opensearch(query) {
  const os = await getJSON('https://en.wikipedia.org/w/api.php?action=opensearch&limit=8&namespace=0&format=json&origin=*&search=' + encodeURIComponent(query));
  return os && os[1] ? os[1] : [];
}

async function summaries(titles) {
  // keep the titles= param under ~1500 chars
  const batch = [];
  let len = 0;
  for (const t of titles.slice(0, 50)) {
    if (len + t.length > 1500 && batch.length) break;
    batch.push(t); len += t.length + 1;
  }
  if (!batch.length) return [];
  const q = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', redirects: '1',
    prop: 'extracts|pageimages|description|info',
    inprop: 'url', exintro: '1', explaintext: '1', exsectionformat: 'plain',
    piprop: 'thumbnail', pithumbsize: '500',
    titles: batch.join('|'),
  });
  const j = await getJSON('https://en.wikipedia.org/w/api.php?' + q);
  if (!j || !j.query) return [];
  return Object.values(j.query.pages || {});
}

const DIRECT_SUFFIXES = ['', ' (novel)', ' (book)', ' (fiction)', ' (memoir)'];

function pickPage(pages, candidates, book) {
  const byNorm = new Map(pages.map(p => [norm(p.title), p]));
  const seen = new Set();
  for (const title of candidates) {
    const page = byNorm.get(norm(title));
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

async function lookup(book) {
  const full = String(book.title || '').trim();
  const head = full.split(/:| — | – | - |\(/)[0].trim();
  const bases = [...new Set([full, head].filter(t => t.length >= 3))];

  // pass 1: direct title candidates in one batched request
  const direct = [];
  for (const b of bases) for (const s of DIRECT_SUFFIXES) direct.push(b + s);
  let hit = pickPage(await summaries(direct), direct, book);
  if (hit) return hit;

  // pass 2: opensearch for disambiguated titles, then one batched request
  const candidates = [...direct];
  for (const t of await opensearch(full)) {
    if (!candidates.includes(t)) candidates.push(t);
  }
  if (head !== full && candidates.length < 20) {
    for (const t of await opensearch(head)) {
      if (!candidates.includes(t)) candidates.push(t);
    }
  }
  const extra = candidates.filter(t => !direct.includes(t));
  hit = pickPage(await summaries(extra), candidates, book);
  return hit;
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
  // most-recommended books first: they are the ones visitors actually open
  let queue = [...seen.entries()]
    .sort((a, b) => (b[1].recommenders || 0) - (a[1].recommenders || 0))
    .filter(([id]) => !done.has(id));
  if (process.env.LIMIT) queue = queue.slice(0, +process.env.LIMIT);
  console.log(`books needing fields: ${seen.size}, already done: ${done.size}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, matched = 0;
  const worker = async () => {
    while (i < queue.length) {
      const idx = i++;
      const [id, book] = queue[idx];
      const res = await lookup(book);
      out.write(JSON.stringify({ id, ...res }) + '\n');
      if (res) matched++;
      if ((idx + 1) % 100 === 0) console.log(`${idx + 1}/${queue.length} fetched, ${matched} matched`);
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
  const stats = DATA.books.reduce((a, b) => {
    for (const k of ['d', 'year', 'cover', 'metadataUrl']) if (!b[k]) a[k] = (a[k] || 0) + 1;
    return a;
  }, {});
  console.log(`merged: ${touched} books updated; data.js still missing:`, stats);
}

main().catch(e => { console.error(e); process.exit(1); });
