// Fills missing people portraits in site/data/data.js with Wikipedia
// thumbnails. Resumable via .tmp-metadata/people-images.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '../site/data');
const RESULTS = path.join(__dirname, '../.tmp-metadata/people-images.jsonl');
const CONCURRENCY = 2;
const TIMEOUT = 15000;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const normName = (v) => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/[^\p{L}\p{N}]/gu, '');

const NON_PERSON = /region|song|album|novel|book|film|television|series|company|organization|organisation|logo|map|disambiguation|single|ep\b|musical|band|village|town|city|river|mountain|university|college|school|church|bridge|stadium|airport|poem|painting|sculpture|episode|video game|anime|manga|comic|musical group|record label/i;

let lastReq = 0;
async function throttle() {
  const wait = 800 - (Date.now() - lastReq);
  if (wait > 0) await sleep(wait);
  lastReq = Date.now();
}

async function getJSON(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      await throttle();
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), headers: { 'User-Agent': 'bookshelf-metadata-fill/1.0' } });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (i + 1)); continue; }
      if (!res.ok) return null;
      return await res.json();
    } catch { await sleep(800 * (i + 1)); }
  }
  return null;
}

async function lookup(name) {
  const want = normName(name);
  const os = await getJSON('https://en.wikipedia.org/w/api.php?action=opensearch&limit=8&namespace=0&format=json&search=' + encodeURIComponent(name));
  const titles = os && os[1];
  if (!titles || !titles.length) return null;
  for (const title of titles.slice(0, 5)) {
    // the page title (minus any disambiguator) must be the person's name
    if (normName(title) !== want) continue;
    const sum = await getJSON('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title));
    if (sum && sum.type === 'standard' && sum.thumbnail && sum.thumbnail.source
        && !NON_PERSON.test(sum.description || '')) {
      return { title, image: sum.originalimage && sum.originalimage.source || sum.thumbnail.source };
    }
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
  const DATA = loadAssignment(dataFile, 'DATA');

  const done = new Set();
  if (fs.existsSync(RESULTS)) {
    for (const line of fs.readFileSync(RESULTS, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).key); } catch {}
    }
  }

  const queue = DATA.people.filter(p => !p.image && !done.has(p.key));
  console.log(`people missing images: ${DATA.people.filter(p => !p.image).length}, to fetch: ${queue.length}`);

  const out = fs.createWriteStream(RESULTS, { flags: 'a' });
  let i = 0, found = 0;
  const worker = async () => {
    while (i < queue.length) {
      const p = queue[i++];
      const res = await lookup(p.name);
      out.write(JSON.stringify({ key: p.key, name: p.name, ...res }) + '\n');
      if (res) found++;
      console.log(`${p.name}: ${res ? res.title : 'NO MATCH'}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  out.end();

  const results = new Map();
  for (const line of fs.readFileSync(RESULTS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.image) results.set(r.key, r); } catch {}
  }
  let touched = 0;
  for (const p of DATA.people) {
    const r = results.get(p.key);
    if (!p.image && r && r.image) { p.image = r.image; touched++; }
  }
  fs.writeFileSync(dataFile, 'window.DATA=' + JSON.stringify(DATA) + ';\n');
  console.log(`merged: ${touched} portraits added`);
}

main().catch(e => { console.error(e); process.exit(1); });
