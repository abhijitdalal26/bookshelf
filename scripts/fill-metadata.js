// Fills book metadata (description, year, cover, Open Library link) for every
// book in site/data/data.js and site/data/picks.js via Open Library.
// Resumable: results are appended to .tmp-metadata/results.jsonl; delete it to restart.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const OUT_DIR = path.join(__dirname, '../.tmp-metadata');
const RESULTS = path.join(OUT_DIR, 'results.jsonl');
const CONCURRENCY = +(process.env.CONCURRENCY || 8);
const TIMEOUT = 15000;

const norm = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const ident = (b) => norm(b.title) + '|' + norm(b.author);

// surname tokens of every comma/and-separated author name
function surnames(author) {
  return String(author || '').split(/,|\band\b|&/i)
    .map(part => {
      const words = norm(part).match(/[a-z]+/g) || [];
      return words.length ? words[words.length - 1] : '';
    })
    .filter(s => s.length >= 3);
}

function lev(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

function authorScore(bookAuthor, names) {
  const want = norm(bookAuthor);
  if (want.length < 3) return 1;
  let best = 0;
  const sur = new Set(surnames(bookAuthor));
  const fuzzySur = [...sur].filter(s => s.length >= 5);
  for (const n of names || []) {
    const nn = norm(n);
    if (!nn) continue;
    if (nn === want) { best = Math.max(best, 3); continue; }
    if (nn.includes(want) || want.includes(nn)) { best = Math.max(best, 2); continue; }
    // whole-name near-match for transliteration variants (Sun Tzu/Sunzi, Lao Tzu/Laozi)
    if (nn.length >= 5 && want.length >= 5 && lev(nn, want) <= 1) { best = Math.max(best, 1); continue; }
    const words = nn.match(/[a-z]+/g) || [];
    if (!words.length) continue;
    const last = words[words.length - 1];
    if (sur.has(last)) { best = Math.max(best, 1); continue; }
    // fuzzy surname match for transliteration variants (Dostoyevsky/Dostoevsky)
    for (const s of fuzzySur) {
      if (lev(last, s) <= (Math.min(last.length, s.length) >= 7 ? 2 : 1)) {
        best = Math.max(best, 1);
        break;
      }
    }
  }
  return best;
}

function workId(key) {
  const m = String(key).match(/OL(\d+)W/);
  return m ? +m[1] : Infinity;
}

function loadAssignment(file, name) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]*?);\\s*$'));
  if (!m) throw new Error('Missing window.' + name + ' in ' + file);
  return JSON.parse(m[1]);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) {
        await sleep(1500 * (i + 1));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      await sleep(800 * (i + 1));
    }
  }
  return null;
}

const cleanDesc = (raw) => {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/<[^>]+>/g, '').trim();
  return text.length > 1500 ? text.slice(0, 1500).replace(/\s+\S*$/, '') + '…' : text;
};

async function olSearch(params) {
  const q = new URLSearchParams({
    title: params.title,
    fields: 'key,title,subtitle,author_name,first_publish_year,cover_i',
    limit: '8',
  });
  if (params.author) q.set('author', params.author);
  const search = await getJSON('https://openlibrary.org/search.json?' + q);
  return (search?.docs || []).filter(r => {
    const joined = [r.title, r.subtitle].filter(Boolean).join(' ');
    const t = norm(params.title);
    const titleOk = norm(r.title) === t || norm(joined) === t;
    return titleOk && /^\/works\/OL\d+W$/.test(r.key);
  });
}

function pickBest(cands, book) {
  if (!cands.length) return null;
  const noAuthor = norm(book.author).length < 3;
  if (noAuthor) {
    // no usable author: take the oldest matching work (original edition)
    return cands.slice().sort((a, b) => workId(a.key) - workId(b.key))[0];
  }
  const scored = cands.map(r => ({
    r,
    score: authorScore(book.author, r.author_name) + (Number.isInteger(r.cover_i) && r.cover_i > 0 ? 0.5 : 0),
  })).filter(x => x.score >= 1);
  if (!scored.length) {
    // single exact-title candidate with unrecognised author: still likely right
    if (cands.length === 1) return cands[0];
    // same title in non-Latin scripts (e.g. Cyrillic/Greek author names on OL):
    // when every candidate lacks a Latin author name, take the oldest work
    const nonLatin = cands.filter(r =>
      !(r.author_name || []).some(n => /[a-zA-Z]/.test(n)));
    if (nonLatin.length && nonLatin.length === cands.length) {
      return nonLatin.slice().sort((a, b) => workId(a.key) - workId(b.key))[0];
    }
    return null;
  }
  scored.sort((a, b) => b.score - a.score || workId(a.r.key) - workId(b.r.key));
  return scored[0].r;
}

function titleVariants(title) {
  const full = String(title || '').trim();
  const head = full.split(/:| — | – | - |\(/)[0].trim();
  const variants = new Set([head, full].filter(Boolean));
  // "Title, The" catalogues invert articles to the end; OL stores "The Title"
  for (const v of [...variants]) {
    const m = v.match(/^(.*),\s+(the|a|an)$/i);
    if (m) variants.add(m[2] + ' ' + m[1]);
  }
  return [...variants];
}

async function lookup(book) {
  const title = norm(book.title);
  if (!title) return null;
  const hasAuthor = norm(book.author).length >= 3;
  const variants = titleVariants(book.title);
  const finish = async (match) => {
    const out = {
      year: match.first_publish_year || '',
      cover: Number.isInteger(match.cover_i) && match.cover_i > 0
        ? `https://covers.openlibrary.org/b/id/${match.cover_i}-L.jpg?default=false` : '',
      mu: 'https://openlibrary.org' + match.key,
      d: '',
    };
    const work = await getJSON('https://openlibrary.org' + match.key + '.json');
    out.d = cleanDesc(typeof work?.description === 'string' ? work.description : work?.description?.value);
    return out;
  };
  for (const t of variants) {
    const cands = await olSearch({ title: t, author: hasAuthor ? book.author : '' });
    const match = pickBest(cands, book);
    if (match) return finish(match);
  }
  for (const t of variants) {
    const cands = await olSearch({ title: t, author: '' });
    const match = pickBest(cands, book);
    if (match) return finish(match);
  }
  return null;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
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
    const id = ident(b);
    if (!seen.has(id)) seen.set(id, b);
  }
  let queue = [...seen.entries()].filter(([id]) => !done.has(id));
  if (process.env.LIMIT) queue = queue.slice(0, +process.env.LIMIT);
  console.log(`unique books: ${seen.size}, already done: ${done.size}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, found = 0, matched = 0;
  const worker = async () => {
    while (i < queue.length) {
      const idx = i++;
      const [id, book] = queue[idx];
      const res = await lookup(book);
      out.write(JSON.stringify({ id, ...res }) + '\n');
      if (res) matched++;
      if (res?.d) found++;
      if ((idx + 1) % 200 === 0) console.log(`${idx + 1}/${queue.length} fetched, ${matched} matched, ${found} with description`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  out.end();
  console.log('fetch phase complete');

  // merge results back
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
  const missing = DATA.books.filter(b => !b.d).length + PICKS.filter(b => !b.d).length;
  console.log(`merged: ${touched} books updated, ${missing} still without description`);
}

main().catch(e => { console.error(e); process.exit(1); });
