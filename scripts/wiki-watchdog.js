// Waits for the Wikimedia api.php rate-limit ban to lift (probe uses the
// same action=query endpoint the batch job needs), then runs
// fill-metadata-wiki-batch.js once.
const { spawn } = require('node:child_process');
const path = require('node:path');

const PROBE = 'https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=info&titles=Dune';
const HEADERS = { 'User-Agent': 'bookshelf-metadata-fill/1.0 (personal bookshelf)' };
const POLL_MS = 10 * 60 * 1000;
const MAX_WAIT_MS = 12 * 60 * 60 * 1000;

async function probe() {
  try {
    const res = await fetch(PROBE, { signal: AbortSignal.timeout(15000), headers: HEADERS });
    const text = await res.text();
    return text.trim().startsWith('{');
  } catch { return false; }
}

async function main() {
  const start = Date.now();
  console.log('watchdog: probing action=query every 10 min until it recovers...');
  while (!(await probe())) {
    if (Date.now() - start > MAX_WAIT_MS) {
      console.log('watchdog: gave up after 12h');
      process.exit(1);
    }
    await new Promise(r => setTimeout(r, POLL_MS));
  }
  console.log('watchdog: api.php recovered — starting batch fill');
  const child = spawn(process.execPath, [path.join(__dirname, 'fill-metadata-wiki-batch.js')], {
    stdio: 'inherit', env: { ...process.env, CONCURRENCY: '3' },
  });
  child.on('exit', code => process.exit(code));
}

main();
