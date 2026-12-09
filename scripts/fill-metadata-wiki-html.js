// Wikipedia metadata fill via api.wikimedia.org (the production gateway,
// not subject to the api.php rate limits). Fetches each candidate title's
// article HTML, takes the lead paragraph as the description, the first
// Wikimedia image as the cover, and builds the article URL.
// Resumable: results append to .tmp-metadata/wiki-html-results.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/wiki-html-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 4);
const TIMEOUT = 20000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let lastReq = 0;
async function throttle() {
  const wait = 350 - (Date.now() - lastReq);
  if (wait > 0) await sleep(wait);
  lastReq = Date.now();
}

async function getText(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      await throttle();
      const res = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'User-Agent': 'bookshelf-metadata-fill/1.0 (personal bookshelf)', Accept: 'text/html' },
      });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) { await sleep(3000 * (i + 1)); continue; }
      if (!res.ok) return null;
      return await res.text();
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

const BOOKISH = /book|novel|memoir|autobiograph|biograph|epic|poem|poetry|publication|written work|text by|novella|anthology|almanac|journal|diary|letters|sermon| scripture|religious text|philosophical|treatise|essay|children'?s|picture book|comic|graphic novel|manga|guidebook|textbook|cookbook|self-help|inspirational|devotional|satire|drama|tragedy|comedy|romance|mystery|thriller|fantasy|science fiction/i;

function stripTags(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#0?39;|&rsquo;|&lsquo;/g, "'").replace(/&quot;/g, '"').replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

// extract a usable description + cover from article HTML
function parseArticle(html, book) {
  if (!html || !html.includes('mw-parser-output')) return null;
  const paras = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
    .map(m => stripTags(m[1]))
    .filter(t => t.length > 60 && !/^contents\b/i.test(t));
  if (!paras.length) return null;
  const lead = paras.slice(0, 3).join(' ');
  const sur = surnames(book.author);
  if (sur.length) {
    const hay = norm(lead);
    // author surname should appear in the lead for a confident match
    if (!sur.some(s => hay.includes(s))) return null;
  }
  // first content image on upload.wikimedia.org
  let cover = '';
  const img = html.match(/<img[^>]+src="(https:\/\/upload\.wikimedia\.org\/[^"]+)"/);
  if (img) cover = img[1];
  const year = (lead.match(/\b(1[0-9]{3}|20[0-9]{2})\b/) || [])[1] || '';
  return { d: lead.length > 1200 ? lead.slice(0, 1200).replace(/\s+\S*$/, '') + '…' : lead, year: +year || 0, cover };
}

const SUFFIXES = ['', ' (novel)', ' (book)', ' (fiction)', ' (memoir)', ' (autobiography)', ' (text)', ' (epic)', ' (poem)'];

function candidatesFor(book) {
  const full = String(book.title || '').trim();
  const head = full.split(/:| — | – | - |\(/)[0].trim();
  const bases = [...new Set([full, head].filter(t => t.length >= 3))];
  const out = [];
  for (const b of bases) for (const s of SUFFIXES) out.push(b + s);
  return [...new Set(out)];
}

async function lookup(book) {
  for (const title of candidatesFor(book)) {
    const url = 'https://api.wikimedia.org/core/v1/wikipedia/en/page/' +
      encodeURIComponent(title.replace(/ /g, '_')) + '/html';
    const html = await getText(url);
    const parsed = parseArticle(html, book);
    if (!parsed) continue;
    return {
      d: parsed.d,
      year: parsed.year,
      cover: parsed.cover,
      mu: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')),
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
      const [id, book] = queue[i++];
      const res = await lookup(book);
      out.write(JSON.stringify({ id, ...res }) + '\n');
      if (res) matched++;
      if (i % 100 === 0) console.log(`${i}/${queue.length} fetched, ${matched} matched`);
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
