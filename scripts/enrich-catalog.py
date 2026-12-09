"""Fill Books by People metadata from verified title/author matches.

Run with Python 3.10+. Set GOOGLE_BOOKS_API_KEY to enable Google Books.
Results are cached locally so interrupted runs can resume.
"""
import argparse
import csv
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from html import unescape
import gzip
import hashlib
import json
import os
from pathlib import Path
from io import TextIOWrapper
import re
import tarfile
import tempfile
import threading
import time
import unicodedata
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
FILES = {'data.js': 'DATA', 'picks.js': 'ABHIJIT_PICKS'}
FIELDS = ('d', 'year', 'cover', 'metadataUrl', 'author')
CACHE = ROOT / '.tmp-metadata' / 'catalog-lookups'
CURRENT_YEAR = time.gmtime().tm_year
OL_SEARCH = 'https://openlibrary.org/search.json'
OL_FIELDS = 'key,title,subtitle,author_name,first_publish_year,cover_i'
OL_WORK_URL = re.compile(r'https?://openlibrary\.org(/works/OL\d+W)/?')
GOOGLE_KEY = os.environ.get('GOOGLE_BOOKS_API_KEY', '')


def tokens(value):
    text = unicodedata.normalize('NFKD', value.casefold())
    return re.findall(r'[^\W_]+', ''.join(c for c in text if not unicodedata.combining(c)))


def norm(value):
    return ''.join(tokens(value))


def author_matches(author, candidates):
    for name in candidates:
        if norm(author) and norm(author) == norm(name):
            return True
        a, b = tokens(author), tokens(name)
        if a and b and a[0] == b[0] and a[-1] == b[-1]:
            middle_a = ' '.join(a[1:-1])
            middle_b = ' '.join(b[1:-1])
            if not middle_a or not middle_b or [x[0] for x in a[1:-1]] == [x[0] for x in b[1:-1]]:
                return True
    return False


def title_matches(title, candidate, subtitle=''):
    head = re.split(r':| [–—] ', title, maxsplit=1)[0]
    candidate_head = re.split(r':| [–—] ', candidate, maxsplit=1)[0]
    return (norm(title) in (norm(candidate), norm(candidate + ' ' + subtitle))
            or len(norm(head)) >= 8 and norm(head) == norm(candidate_head)
            and (head == title or candidate_head == candidate))


def description(raw):
    if isinstance(raw, dict):
        raw = raw.get('value')
    if not isinstance(raw, str):
        return ''
    text = re.sub(r'<[^>]*>', ' ', unescape(raw))
    text = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', text)
    text = ' '.join(text.split())
    if len(text) < 60 or re.match(r'^(?:from|source:)\s+https?://', text, re.I):
        return ''
    if len(text) > 1100:
        end = max(text.rfind(mark, 0, 1100) for mark in ('. ', '! ', '? '))
        text = text[:end + 1] if end > 250 else text[:1100].rsplit(' ', 1)[0] + '…'
    return text


def short(text):
    return (bool(text) and len(text.split()) < 45
            and len(re.findall(r'[.!?](?=\s+[A-Z“"]|$)', text)) <= 2)


def merge(book, fields):
    for field, value in fields.items():
        if field == 'd' and book.get('d'):
            if not short(book['d']) or len(value.split()) < max(45, len(book['d'].split()) + 20):
                continue
            book[field] = value
        elif value and not book.get(field):
            book[field] = value


def year(value):
    m = re.match(r'^(\d{4})(?:\D|$)', str(value))
    return m[1] if m and 1000 <= int(m[1]) <= CURRENT_YEAR else ''


def https(url):
    return re.sub(r'^http:', 'https:', url) if urlsplit(url).scheme in ('http', 'https') else ''


class Source:
    def __init__(self, name, delay, offline=False):
        self.name = name
        self.offline = offline
        self.delay = delay
        self.next_request = 0
        self.lock = threading.Lock()
        self.disabled = False
        self.failures = 0

    def get(self, url, params=None):
        query = urlencode(params or {})
        cache_file = CACHE / self.name / (hashlib.sha256((url + '?' + query).encode()).hexdigest() + '.json')
        if cache_file.exists():
            try:
                return json.loads(cache_file.read_text())
            except (ValueError, OSError):
                pass
        with self.lock:
            if self.offline or self.disabled:
                return None
            time.sleep(max(0, self.next_request - time.monotonic()))
            self.next_request = time.monotonic() + self.delay
        if self.name == 'google' and GOOGLE_KEY:
            query += '&' + urlencode({'key': GOOGLE_KEY})
        try:
            request = Request(url + ('?' + query if query else ''), headers={
                'User-Agent': os.environ.get('BOOKSHELF_USER_AGENT', 'BookshelfCatalog/1.0'),
                'Accept': 'application/json',
            })
            with urlopen(request, timeout=12) as response:
                data = json.load(response)
        except HTTPError as error:
            if error.code in (401, 403, 429):
                with self.lock:
                    if not self.disabled:
                        print(f'{self.name}: HTTP {error.code}; pausing this source', flush=True)
                    self.disabled = True
            return None
        except (URLError, TimeoutError, ValueError, OSError):
            with self.lock:
                self.failures += 1
                if self.failures == 8:
                    self.disabled = True
                    print(f'{self.name}: repeated connection failures; pausing this source', flush=True)
            return None
        if not isinstance(data, dict) or 'error' in data:
            return None
        cache_file.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=cache_file.parent,
                                         delete=False) as output:
            json.dump(data, output, ensure_ascii=False)
        Path(output.name).replace(cache_file)
        return data


def google(book, source, *, automatic=False, try_isbn=True):
    query = 'intitle:"' + book['title'].replace('"', '') + '" inauthor:"' + book['author'].replace('"', '') + '"'
    isbn = cover_isbn(book) if automatic and try_isbn else ''
    if isbn:
        query = 'isbn:' + isbn
    data = source.get('https://www.googleapis.com/books/v1/volumes', {'q': query, 'maxResults': 10})
    for item in (data or {}).get('items', []):
        v = item.get('volumeInfo', {})
        matches = exact_title if automatic else title_matches
        if not matches(book['title'], v.get('title', ''), v.get('subtitle', '')):
            continue
        authors = v.get('authors', [])
        verified_isbn = isbn and any(row.get('identifier') == isbn
                                    for row in v.get('industryIdentifiers', []))
        if isbn and not verified_isbn:
            continue
        if book.get('author'):
            if not author_matches(book['author'], authors):
                continue
        elif not verified_isbn or not authors:
            continue
        fields = {
            'sourceDescription': description(v.get('description')),
            'year': year(v.get('publishedDate')),
            'cover': https(v.get('imageLinks', {}).get('thumbnail', '')),
            'metadataUrl': 'https://books.google.com/books?id=' + item['id'],
        }
        if automatic and not verified_isbn:
            fields.pop('cover')
            fields.pop('year')
        if automatic and verified_isbn and not book.get('author'):
            fields['author'] = ', '.join(authors)
        return fields
    if isbn and book.get('author'):
        return google(book, source, automatic=True, try_isbn=False)
    return {}


def apple_match(book, items, *, automatic=False):
    for item in items:
        matches = exact_title if automatic else title_matches
        if not matches(book['title'], item.get('trackName', '')):
            continue
        names = re.split(r', | & ', item.get('artistName', ''))
        if not author_matches(book['author'], names):
            continue
        return {
            'sourceDescription': description(item.get('description')),
            'metadataUrl': https(item.get('trackViewUrl', '')).split('?')[0],
        }
    return {}


def apple(book, source):
    data = source.get('https://itunes.apple.com/search', {
        'term': book['title'] + ' ' + book['author'], 'entity': 'ebook', 'limit': 10, 'country': 'us',
    })
    return apple_match(book, (data or {}).get('results', []))


def cover_isbn(book):
    url = book.get('cover') or ''
    if urlsplit(url).hostname not in {
        'covers.openlibrary.org', 'm.media-amazon.com', 'images-na.ssl-images-amazon.com',
        'is1-ssl.mzstatic.com', 'fivebooks.com',
    }:
        return ''
    for number in re.findall(r'(?<![0-9])(?:97[89][0-9]{10}|[0-9]{9}[0-9X])(?![0-9X])', url):
        if len(number) == 10:
            check = sum((10-i) * (10 if digit == 'X' else int(digit)) for i, digit in enumerate(number))
            if check % 11:
                continue
            prefix = '978' + number[:-1]
            check = sum(int(digit) * (1 + 2 * (i % 2)) for i, digit in enumerate(prefix))
            return prefix + str(-check % 10)
        check = sum(int(digit) * (1 + 2 * (i % 2)) for i, digit in enumerate(number))
        if check % 10 == 0:
            return number
    return ''


def apple_batch(rows, source, *, automatic=False):
    isbns = sorted({cover_isbn(book) for _, book in rows})
    data = source.get('https://itunes.apple.com/lookup', {
        'isbn': ','.join(isbns), 'entity': 'ebook', 'country': 'us',
    })
    return [apple_match(book, (data or {}).get('results', []), automatic=automatic) for _, book in rows]


def exact_title(title, candidate, subtitle=''):
    title = tokens(title)
    candidate = candidate or ''
    return bool(title) and title in (tokens(candidate), tokens(candidate + ' ' + (subtitle or '')))


def open_library_query(book):
    title = book['title'].split(':', 1)[0].replace('"', '')
    author = book['author'].replace('"', '')
    return f'title:"{title}" AND author:"{author}"'


def open_library(book, source, *, automatic=False, indexed_docs=()):
    base = 'https://openlibrary.org'
    link = OL_WORK_URL.fullmatch(book.get('metadataUrl') or '')
    work_key = link[1] if link else ''
    matched_title = book['title']
    fields = {}
    matches = exact_title if automatic else title_matches
    if not work_key and (automatic or not book.get('metadataUrl')):
        def candidates(docs):
            for item in docs:
                title = item.get('title') or ''
                subtitle = item.get('subtitle') or ''
                if automatic and subtitle and not exact_title(book['title'], title + ' ' + subtitle):
                    continue
                if (matches(book['title'], title, subtitle)
                        and author_matches(book['author'], item.get('author_name', []))
                        and re.fullmatch(r'/works/OL\d+W', item.get('key', ''))):
                    yield item

        available = list(candidates(indexed_docs))
        if not available and (not automatic or source.offline):
            search = source.get(OL_SEARCH, {
                'q': open_library_query(book), 'fields': OL_FIELDS, 'limit': 10,
            })
            available = list(candidates((search or {}).get('docs', [])))
        if automatic and len({item['key'] for item in available}) > 1:
            return {}
        for item in available:
            key = item['key']
            work_key = key
            if automatic:
                matched_title = item['title']
            fields = {'metadataUrl': base + key, 'year': year(item.get('first_publish_year'))}
            cover = item.get('cover_i')
            if isinstance(cover, int) and cover > 0:
                fields['cover'] = f'https://covers.openlibrary.org/b/id/{cover}-L.jpg?default=false'
            break
    if work_key and (not book.get('d') or short(book['d']) or not book.get('cover') or not book.get('year')):
        work = source.get(base + work_key + '.json') or {}
        if not (matches(book['title'], work.get('title', ''), work.get('subtitle', ''))
                or automatic and exact_title(matched_title, work.get('title', ''))):
            return fields
        work_description = description(work.get('description'))
        if work_description:
            fields['d'] = work_description
        work_year = year(work.get('first_publish_date'))
        if work_year and not fields.get('year'):
            fields['year'] = work_year
        cover = next((c for c in work.get('covers', []) if isinstance(c, int) and c > 0), None)
        if cover:
            fields.setdefault('cover', f'https://covers.openlibrary.org/b/id/{cover}-L.jpg?default=false')
    return fields


def read_catalog():
    catalogs = {}
    for filename, name in FILES.items():
        path = ROOT / 'site' / 'data' / filename
        text = path.read_text(encoding='utf-8')
        catalogs[filename] = json.loads(text.split('=', 1)[1].strip().removesuffix(';'))
    return catalogs


def save_catalog(catalogs, changed):
    for filename in changed:
        path = ROOT / 'site' / 'data' / filename
        compact = filename == 'data.js'
        data = json.dumps(catalogs[filename], ensure_ascii=False, indent=None if compact else 2,
                          separators=(',', ':') if compact else None)
        temp = path.with_suffix('.js.tmp')
        operator = '=' if compact else ' = '
        temp.write_text('window.' + FILES[filename] + operator + data + ';\n', encoding='utf-8')
        temp.replace(path)


def needs_metadata(book):
    return any(not book.get(field) for field in FIELDS) or short(book.get('d') or '')


def catalog_audit(records):
    books = [book for _, book in records]
    return {
        'books': len(books),
        'missing_any': sum(any(not book.get(field) for field in FIELDS) for book in books),
        **{field: sum(not book.get(field) for book in books) for field in FIELDS},
        'short_descriptions': sum(short(book.get('d') or '') for book in books),
    }


def cached_responses(provider):
    for path in sorted((CACHE / provider).glob('*.json')):
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (ValueError, OSError):
            continue
        if isinstance(data, dict):
            yield data


def index_titles(records, name, subtitle=None):
    index = defaultdict(list)
    for item in records:
        title = item.get(name)
        if title:
            index[tuple(tokens(title))].append(item)
            if subtitle and item.get(subtitle):
                index[tuple(tokens(title + ' ' + item[subtitle]))].append(item)
    return index


def open_library_batches(queue, source, index):
    queries = set()
    for rows in queue:
        _, book = rows[0]
        if not book.get('author') or OL_WORK_URL.fullmatch(book.get('metadataUrl') or ''):
            continue
        docs = index.get(tuple(tokens(book['title'])), ())
        if not any(author_matches(book['author'], item.get('author_name', [])) for item in docs):
            queries.add(open_library_query(book))
    queries = sorted(queries)
    batches = [queries[start:start + 15] for start in range(0, len(queries), 15)]
    if batches and not source.offline:
        print(f'Open Library: {len(batches)} search batches', flush=True)

    def lookup(queries):
        return source.get(OL_SEARCH, {
            'q': ' OR '.join(f'({query})' for query in queries),
            'fields': OL_FIELDS, 'limit': 100,
        }) or {}

    with ThreadPoolExecutor(max_workers=5) as pool:
        additions = index_titles((item for data in pool.map(lookup, batches)
                                  for item in data.get('docs', [])), 'title', 'subtitle')
    for title, items in additions.items():
        index[title].extend(items)


def open_library_dump(works_path, authors_path, queue):
    """Index only catalog title candidates from the monthly Open Library exports."""
    index = defaultdict(list)
    if not works_path:
        return index, {}

    books = [rows[0][1] for rows in queue]
    titles = set()
    work_ids = set()
    for book in books:
        title = book['title']
        for candidate in (title, re.split(r':| [–—] ', title, maxsplit=1)[0]):
            for ensure_ascii in (True, False):
                raw = json.dumps(candidate, ensure_ascii=ensure_ascii)[1:-1]
                titles.add(re.sub(rb'[^a-z0-9\x80-\xff]', b'', raw.lower().encode()))
        link = OL_WORK_URL.fullmatch(book.get('metadataUrl') or '')
        if link:
            work_ids.add(link[1].encode())

    title_field = re.compile(rb'"title":\s*"((?:[^"\\]|\\.)*)"')
    punctuation = bytes(c for c in range(128) if not chr(c).isalnum())
    author_ids = set()
    print('Scanning Open Library works dump', flush=True)
    with gzip.open(works_path, 'rb') as dump:
        for line in dump:
            _, key, _, _, raw = line.split(b'\t', 4)
            if key not in work_ids:
                title = title_field.search(raw)
                if not title or title[1].lower().translate(None, punctuation) not in titles:
                    continue
            work = json.loads(raw)
            if not work.get('title'):
                continue
            base = work['title']
            subtitle = work.get('subtitle') or ''
            index[tuple(tokens(base + ' ' + subtitle))].append(work)
            if key in work_ids and subtitle:
                index[tuple(tokens(base))].append(work)
            author_ids.update(author['author']['key'].encode()
                              for author in work.get('authors', [])
                              if (author.get('author') or {}).get('key'))

    authors = {}
    print(f'Scanning Open Library authors dump for {len(author_ids)} author IDs', flush=True)
    with gzip.open(authors_path, 'rb') as dump:
        for line in dump:
            _, key, _, _, raw = line.split(b'\t', 4)
            if key in author_ids:
                author = json.loads(raw)
                authors[key.decode()] = [name for name in
                                         [author.get('name'), *(author.get('alternate_names') or [])]
                                         if isinstance(name, str) and name.strip()]
    return index, authors


def match_dump(book, index, authors):
    link = OL_WORK_URL.fullmatch(book.get('metadataUrl') or '')
    matches = {}
    for work in index.get(tuple(tokens(book['title'])), ()):
        key = work.get('key', '')
        if not re.fullmatch(r'/works/OL[0-9]+W', key):
            continue
        if link and link[1] != key:
            continue
        names = [authors.get(author['author']['key'], []) for author in work.get('authors', [])
                 if (author.get('author') or {}).get('key')]
        if book.get('author') and not any(author_matches(book['author'], variants) for variants in names):
            continue
        if not book.get('author') and (not link or len(names) != 1 or not names[0]):
            continue
        fields = {'metadataUrl': 'https://openlibrary.org' + key,
                  'year': year(work.get('first_publish_date')),
                  'd': description(work.get('description'))}
        cover = next((item for item in work.get('covers', [])
                      if isinstance(item, int) and item > 0), None)
        if cover:
            fields['cover'] = f'https://covers.openlibrary.org/b/id/{cover}-L.jpg?default=false'
        if not book.get('author'):
            fields['author'] = names[0][0]
        matches[key] = fields
    return next(iter(matches.values())) if len(matches) == 1 else {}


def open_library_editions(queue, source):
    index = {isbn: record for data in cached_responses(source.name) for isbn, record in data.items()}
    keys = sorted({'ISBN:' + isbn for rows in queue for _, book in rows[:1]
                   if (isbn := cover_isbn(book)) and needs_metadata(book)
                   and 'ISBN:' + isbn not in index})
    batches = [keys[start:start + 40] for start in range(0, len(keys), 40)]
    if batches and not source.offline:
        print(f'Open Library: {len(batches)} ISBN edition batches', flush=True)

    def lookup(batch):
        return source.get('https://openlibrary.org/api/books', {
            'bibkeys': ','.join(batch), 'jscmd': 'details', 'format': 'json',
        }) or {}

    if not source.offline:
        with ThreadPoolExecutor(max_workers=5) as pool:
            for response in pool.map(lookup, batches):
                index.update(response)
    return index


def match_edition(book, index):
    isbn = cover_isbn(book)
    edition = index.get('ISBN:' + isbn, {}).get('details', {}) if isbn else {}
    key = edition.get('key', '')
    if not re.fullmatch(r'/books/OL[0-9]+M', key):
        return {}
    title, subtitle = edition.get('title') or '', edition.get('subtitle') or ''
    if not exact_title(book['title'], title + ' ' + subtitle):
        return {}
    names = [author['name'] for author in edition.get('authors', []) if author.get('name')]
    if names and book.get('author') and not author_matches(book['author'], names):
        return {}
    return {'d': description(edition.get('description')),
            'metadataUrl': 'https://openlibrary.org' + key}


def cmu_summaries(path):
    summaries = defaultdict(list)
    if not path:
        return summaries
    with tarfile.open(path, 'r:gz') as archive:
        with TextIOWrapper(archive.extractfile('booksummaries/booksummaries.txt'),
                           encoding='utf-8') as content:
            for row in csv.reader(content, delimiter='\t', quoting=csv.QUOTE_NONE):
                if len(row) != 7:
                    continue
                page_id, _, title, author, published, _, plot = row
                if re.fullmatch(r'[1-9][0-9]*', page_id) and author:
                    summaries[tuple(tokens(title))].append((author, published, page_id, plot))
    return summaries


def match_cmu(book, index):
    if not book.get('author'):
        return {}
    matches = [row for row in index.get(tuple(tokens(book['title'])), ())
               if author_matches(book['author'], [row[0]])]
    if len(matches) != 1:
        return {}
    _, published, page_id, plot = matches[0]
    text = description(plot)
    # Keep the opening setup and stop at a sentence boundary when possible.
    if len(text.split()) > 100:
        opening = ' '.join(text.split()[:100])
        ends = list(re.finditer(r'[.!?](?= [A-Z“"])', opening))
        text = opening[:ends[-1].end()] if ends and len(opening[:ends[-1].end()].split()) >= 45 else opening + '…'
    return {'d': text, 'descriptionWikipediaId': page_id, 'year': year(published),
            'metadataUrl': 'https://en.wikipedia.org/?curid=' + page_id}


def apply_candidates(book, fields):
    previous = book.get('d')
    merge(book, {field: value for field, value in fields.items()
                 if field in FIELDS and value and (field != 'd' or len(value.split()) >= 45)})
    if book.get('d') != previous:
        if fields.get('descriptionWikipediaId'):
            book['descriptionWikipediaId'] = fields['descriptionWikipediaId']
        else:
            book.pop('descriptionWikipediaId', None)


def automatic_pass(catalogs, records, args):
    before = catalog_audit(records)
    groups = defaultdict(list)
    for filename, book in records:
        if needs_metadata(book):
            isbn = cover_isbn(book)
            key = (tuple(tokens(book['title'])), tuple(tokens(book.get('author') or '')),
                   isbn, book.get('metadataUrl') or '')
            groups[key].append((filename, book))
    queue = sorted(groups.values(), key=lambda rows: (
        -sum(not rows[0][1].get(field) for field in FIELDS),
        -rows[0][1].get('recommenders', 0),
    ))[:args.limit]
    print(f'Before: {before}. Looking up {len(queue)} groups.', flush=True)

    providers = {name: Source(name, delay, args.offline) for name, delay in
                 [('apple-isbn', 3.2), ('openlibrary', 1.1), ('google', 1.1)]}
    cmu_index = cmu_summaries(args.cmu_archive)
    dump_index, dump_authors = open_library_dump(args.ol_works, args.ol_authors, queue)
    # Edition requests share the Open Library host budget. Run the batch phase
    # before work searches instead of issuing them concurrently.
    edition_source = Source('openlibrary-editions', 1.1, args.offline or not args.ol_editions)
    edition_index = open_library_editions(queue, edition_source)
    apple_index = index_titles((item for provider in ('apple', 'apple-isbn')
                                for data in cached_responses(provider)
                                for item in data.get('results', []) if item.get('kind') == 'ebook'),
                               'trackName')
    ol_index = index_titles((item for data in cached_responses('openlibrary')
                             for item in data.get('docs', [])), 'title', 'subtitle')
    open_library_batches(queue, providers['openlibrary'], ol_index)
    isbn_rows = [rows[0] for rows in queue if rows[0][1].get('author') and cover_isbn(rows[0][1])
                 and not apple_match(rows[0][1], apple_index.get(tuple(tokens(rows[0][1]['title'])), []),
                                     automatic=True)
                 and any(not book.get('metadataUrl') or not book.get('d') or short(book['d'])
                         for _, book in rows)]
    apple_matches = {}
    batches = [isbn_rows[start:start + 20] for start in range(0, len(isbn_rows), 20)]
    if batches and not args.offline:
        print(f'Apple Books: {len(batches)} ISBN batches', flush=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = pool.map(lambda batch: apple_batch(batch, providers['apple-isbn'], automatic=True),
                           batches)
        for batch, fields_list in zip(batches, results):
            apple_matches.update((id(book), fields) for (_, book), fields in zip(batch, fields_list))

    def lookup(rows):
        _, first = rows[0]
        book = first.copy()
        for field in ('d', 'year'):
            if any(not row.get(field) for _, row in rows):
                book[field] = ''
        if not short(book.get('d') or '') and any(short(row.get('d') or '') for _, row in rows):
            book['d'] = ''
        results = {'openlibrary_dump': match_dump(book, dump_index, dump_authors)}
        if book.get('author'):
            title = tuple(tokens(book['title']))
            results['openlibrary'] = open_library(
                book, providers['openlibrary'], automatic=True, indexed_docs=ol_index.get(title, ()))
            results['openlibrary_edition'] = match_edition(book, edition_index)
            results['cmu'] = match_cmu(book, cmu_index)
            results['apple'] = apple_matches.get(id(book)) or apple_match(
                book, apple_index.get(title, []), automatic=True)
        if (book.get('author') or cover_isbn(book)) and (GOOGLE_KEY or args.offline):
            for _, row in rows:
                candidate = row.copy()
                for fields in results.values():
                    apply_candidates(candidate, fields)
                if needs_metadata(candidate):
                    results['google'] = google(book, providers['google'], automatic=True)
                    break
        return results

    changed = set()
    counts = dict.fromkeys(FIELDS, 0)
    updated = 0
    args.results.parent.mkdir(parents=True, exist_ok=True)
    with (args.results.open('w', encoding='utf-8') as report,
          ThreadPoolExecutor(max_workers=5) as pool):
        for index, (rows, results) in enumerate(zip(queue, pool.map(lookup, queue)), 1):
            for filename, book in rows:
                previous = book.copy()
                for fields in results.values():
                    apply_candidates(book, fields)
                delta = {field: book.get(field) for field in FIELDS
                         if previous.get(field) != book.get(field)}
                if delta:
                    changed.add(filename)
                    updated += 1
                    for field in delta:
                        counts[field] += 1
                missing = [field for field in FIELDS if not book.get(field)]
                if delta or missing or short(book.get('d') or ''):
                    report.write(json.dumps({
                        'title': book['title'], 'author': book.get('author'), 'catalog': filename,
                        'updates': delta, 'missing': missing,
                        'short_description': short(book.get('d') or ''),
                        'sources': {name: fields for name, fields in results.items() if fields},
                    }, ensure_ascii=False) + '\n')
            if index % 500 == 0:
                print(f'{index}/{len(queue)} groups checked', flush=True)
    if args.apply:
        save_catalog(catalogs, changed)
    print(f'{"Updated" if args.apply else "Would update"} {updated} entries: {counts}')
    print(f'After: {catalog_audit(records)}')



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=('auto', 'google', 'apple', 'openlibrary'))
    parser.add_argument('--limit', type=int)
    parser.add_argument('--descriptions', action='store_true', help='Focus on missing or brief descriptions')
    parser.add_argument('--apple-isbn', action='store_true', help='Batch Apple Books lookups by ISBN found in cover URLs')
    parser.add_argument('--results', type=Path, help='Write candidate changes as JSONL for review')
    parser.add_argument('--apply', action='store_true', help='Write catalog changes in auto mode')
    parser.add_argument('--offline', action='store_true', help='Read cached responses only')
    parser.add_argument('--ol-editions', action='store_true', help='Fetch Open Library editions in ISBN batches')
    parser.add_argument('--ol-works', type=Path, help='Use an Open Library works dump (.txt.gz)')
    parser.add_argument('--ol-authors', type=Path, help='Use the corresponding author dump (.txt.gz)')
    parser.add_argument('--cmu-archive', type=Path, help='Use the CMU Book Summary Dataset tar.gz in auto mode')
    parser.add_argument('--audit', action='store_true', help='Count catalog gaps without lookups')
    args = parser.parse_args()
    if bool(args.ol_works) != bool(args.ol_authors):
        parser.error('--ol-works and --ol-authors must be provided together')
    if args.limit is not None and args.limit <= 0:
        parser.error('--limit must be positive')
    catalogs = read_catalog()
    records = [(filename, book) for filename, catalog in catalogs.items()
               for book in (catalog['books'] if filename == 'data.js' else catalog)]
    if args.audit:
        print(json.dumps(catalog_audit(records)))
        return
    if not args.source:
        parser.error('provide --source or --audit')
    if args.source == 'auto':
        if not args.results or args.descriptions or args.apple_isbn:
            parser.error('auto mode requires --results and handles descriptions and ISBNs automatically')
        automatic_pass(catalogs, records, args)
        return
    if args.apply:
        parser.error('--apply is only used in auto mode')
    if args.descriptions and args.source != 'openlibrary' and not args.results:
        parser.error('use --results to review Google Books or Apple Books descriptions')
    if args.apple_isbn and args.source != 'apple':
        parser.error('--apple-isbn requires --source apple')
    if args.source == 'google' and not GOOGLE_KEY and not args.offline:
        parser.error('set GOOGLE_BOOKS_API_KEY to run the Google Books source')
    lookup, delay = {
        'google': (google, 1.1),
        'apple': (apple, 3.2),
        'openlibrary': (open_library, 1.1),
    }[args.source]
    source = Source(args.source, delay, args.offline)
    queue = [(filename, book) for filename, book in records if book.get('author')]
    if args.descriptions:
        queue = [(filename, book) for filename, book in queue
                 if not book.get('d') or short(book['d'])]
        if args.source == 'openlibrary':
            queue = [(filename, book) for filename, book in queue if re.fullmatch(
                r'https?://openlibrary\.org/works/OL\d+W/?', book.get('metadataUrl') or '')]
        queue.sort(key=lambda row: (-row[1].get('recommenders', 0), bool(row[1].get('d'))))
    else:
        available = {
            'google': ('year', 'cover', 'metadataUrl'),
            'apple': ('metadataUrl',),
            'openlibrary': ('d', 'year', 'cover', 'metadataUrl'),
        }[args.source]
        queue = [(filename, book) for filename, book in queue
                 if any(not book.get(field) for field in available)]
        queue.sort(key=lambda row: (-sum(not row[1].get(field) for field in FIELDS),
                                    -row[1].get('recommenders', 0)))
    if args.apple_isbn:
        queue = [row for row in queue if cover_isbn(row[1])]
    queue = queue[:args.limit]
    print(f'{args.source}: {len(queue)} candidates', flush=True)
    changed = set()
    totals = dict.fromkeys(FIELDS, 0)
    if args.results:
        args.results.parent.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=5) as pool:
        if args.apple_isbn:
            batches = [queue[start:start + 20] for start in range(0, len(queue), 20)]
            responses = (fields for batch in pool.map(lambda rows: apple_batch(rows, source), batches)
                         for fields in batch)
        else:
            responses = pool.map(lambda row: lookup(row[1], source), queue)
        for index, ((filename, book), fields) in enumerate(zip(queue, responses), 1):
            fields = {field: value for field, value in fields.items() if value}
            if args.results and fields:
                with args.results.open('a', encoding='utf-8') as output:
                    row = {'title': book['title'], 'author': book['author'], **fields}
                    output.write(json.dumps(row, ensure_ascii=False) + '\n')
            previous = book.copy()
            merge(book, {field: value for field, value in fields.items() if field in FIELDS})
            if previous != book:
                changed.add(filename)
                for field in FIELDS:
                    totals[field] += previous.get(field) != book.get(field)
            if index % 25 == 0:
                print(f'{index}/{len(queue)} checked, {totals}', flush=True)
    if not args.results:
        save_catalog(catalogs, changed)
    print(f'Updated fields: {totals}')


if __name__ == '__main__':
    main()
