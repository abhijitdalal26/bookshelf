// Second-pass metadata fill via Google Books for books still missing
// description, year, cover or an Open Library link after fill-metadata.js.
// Resumable: results append to .tmp-metadata/google-results.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/google-results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 6);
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
      if (res.status === 429 || res.status >= 500) {
        await sleep(2000 * (i + 1));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      await sleep(1000 * (i + 1));
    }
  }
  return null;
}

function surnames(author) {
  return String(author || '').split(/,|\band\b|&/i)
    .map(part => {
      const words = norm(part).match(/[a-z]+/g) || [];
      return words.length ? words[words.length - 1] : '';
    })
    .filter(s => s.length >= 3);
}

function authorOk(bookAuthor, names) {
  const want = norm(bookAuthor);
  if (want.length < 3) return true;
  const sur = new Set(surnames(bookAuthor));
  for (const n of names || []) {
    const nn = norm(n);
    if (!nn) continue;
    if (nn === want || nn.includes(want) || want.includes(nn)) return true;
    const words = nn.match(/[a-z]+/g) || [];
    if (words.length && sur.has(words[words.length - 1])) return true;
  }
  return false;
}

function titleOk(bookTitle, vi) {
  const t = norm(bookTitle);
  if (!t) return false;
  const joined = norm([vi.title, vi.subtitle].filter(Boolean).join(' '));
  if (norm(vi.title) === t || joined === t) return true;
  // allow the catalogue head (before a colon) to match a longer GB title
  const head = norm(String(bookTitle).split(/:| — | – | - |\(/)[0]);
  return head.length >= 8 && (norm(vi.title) === head || joined === head);
}

const cleanDesc = (raw) => {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 1500 ? text.slice(0, 1500).replace(/\s+\S*$/, '') + '…' : text;
};

const yearOf = (publishedDate) => {
  const m = String(publishedDate || '').match(/(\d{4})/);
  return m ? +m[1] : 0;
};

function coverOf(vi) {
  const img = vi.imageLinks && (vi.imageLinks.extraLarge || vi.imageLinks.large || vi.imageLinks.medium || vi.imageLinks.thumbnail);
  if (!img) return '';
  // upgrade Google Books thumbnails to a larger size when possible
  return String(img).replace(/=w\d+/, '=w=400') || img;
}

async function lookup(book) {
  const q = [];
  q.push('intitle:"' + String(book.title).replace(/"/g, '') + '"');
  if (norm(book.author).length >= 3) q.push('inauthor:"' + String(book.author).replace(/"/g, '') + '"');
  const url = 'https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(q.join(' ')) + '&maxResults=10';
  const data = await getJSON(url);
  const items = data?.items || [];
  const cands = items.filter(it => it.volumeInfo && titleOk(book.title, it.volumeInfo));
  const match = cands.find(it => authorOk(book.author, it.volumeInfo.authors)) ||
    (cands.length === 1 ? cands[0] : null);
  if (!match) return null;
  const vi = match.volumeInfo;
  return {
    d: cleanDesc(vi.description),
    year: yearOf(vi.publishedDate),
    cover: coverOf(vi),
    mu: vi.infoLink || ('https://books.google.com/books?id=' + match.id),
  };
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
  let queue = [...seen.entries()].filter(([id]) => !done.has(id));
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
      if ((idx + 1) % 200 === 0) console.log(`${idx + 1}/${queue.length} fetched, ${matched} matched`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  out.end();
  console.log('fetch phase complete');

  // merge: fill only empty fields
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
