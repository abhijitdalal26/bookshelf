const library = 'https://openlibrary.org';
const cache = new Map();

function normalize(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

async function getJSON(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Open Library lookup failed');
  return response.json();
}

export async function lookupBookMetadata(book, signal) {
  const title = normalize(book.title);
  const author = normalize(book.author);
  if (!title || author.length < 3) return null;
  const cacheKey = title + '|' + author;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(7500)]);
  const query = new URLSearchParams({
    title: book.title,
    author: book.author,
    fields: 'key,title,subtitle,author_name,first_publish_year,cover_i',
    limit: '8',
  });
  const search = await getJSON(library + '/search.json?' + query, requestSignal);
  const matches = (search.docs || []).filter(result => {
    const joinedTitle = [result.title, result.subtitle].filter(Boolean).join(' ');
    return (normalize(result.title) === title || normalize(joinedTitle) === title) &&
      result.author_name?.some(name => normalize(name) === author) &&
      /^\/works\/OL\d+W$/.test(result.key);
  });
  if (matches.length !== 1) {
    cache.set(cacheKey, null);
    return null;
  }

  const match = matches[0];
  const url = library + match.key;
  const work = book.d ? null : await getJSON(url + '.json', requestSignal);
  const raw = typeof work?.description === 'string' ? work.description : work?.description?.value;
  const description = typeof raw === 'string'
    ? raw.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/<[^>]+>/g, '').trim()
    : '';
  const details = {
    description: description.length > 700 ? description.slice(0, 700).replace(/\s+\S*$/, '') + '…' : description,
    year: match.first_publish_year || '',
    cover: Number.isInteger(match.cover_i) && match.cover_i > 0
      ? `https://covers.openlibrary.org/b/id/${match.cover_i}-L.jpg?default=false` : '',
    url,
  };
  cache.set(cacheKey, details);
  return details;
}
