const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const shelfApp = process.argv[2];
if (!shelfApp) {
  console.error('Usage: node scripts/import-public-picks.js <personal shelf app directory>');
  process.exit(1);
}

const siteData = path.join(__dirname, '../site/data');
function readAssignment(file, name) {
  const source = fs.readFileSync(file, 'utf8');
  const assignment = new RegExp(`window\\.${name}\\s*=\\s*([\\s\\S]*);\\s*$`);
  const match = source.match(assignment);
  if (!match) throw new Error(`Missing window.${name} in ${file}`);
  return JSON.parse(match[1]);
}

const books = readAssignment(path.join(shelfApp, 'books.js'), 'BOOKS');
const aboutFile = path.join(shelfApp, 'about.js');
const about = fs.existsSync(aboutFile) ? readAssignment(aboutFile, 'ABOUT') : {};
const catalog = readAssignment(path.join(siteData, 'data.js'), 'DATA');
const identity = ({ title, author }) => [title, author].map(value =>
  (value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
).join('|');
const catalogByIdentity = new Map(catalog.books.map(book => [identity(book), book]));
const picks = new Map();
for (const book of books) {
  if (/^AI & ML(?:\s*\/|$)/i.test(book.series || '')) continue;
  const id = identity(book);
  const existing = catalogByIdentity.get(id);
  const key = existing?.key || 'abhijit-' + createHash('sha256').update(id).digest('hex').slice(0, 16);
  picks.set(key, {
    key,
    title: book.title,
    author: book.author || '',
    year: book.year || '',
    cover: /^https:\/\//i.test(book.cover || '') ? book.cover : existing?.cover || '',
    d: about[book.path]?.about || existing?.d || '',
    category: (book.series || '').split(' / ')[0],
  });
}

const output = [...picks.values()].sort((a, b) => a.title.localeCompare(b.title));
fs.writeFileSync(path.join(siteData, 'picks.js'), 'window.ABHIJIT_PICKS = ' + JSON.stringify(output, null, 2) + ';\n');
console.log(`Imported ${output.length} public picks.`);
