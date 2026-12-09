"""Fill Books by People metadata from verified title/author matches.

Run with Python 3.10+. Set GOOGLE_BOOKS_API_KEY to enable Google Books.
Results are cached locally so interrupted runs can resume.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from html import unescape
import hashlib
import json
import os
from pathlib import Path
import re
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
    def __init__(self, name, delay):
        self.name = name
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
            if self.disabled:
                return None
            time.sleep(max(0, self.next_request - time.monotonic()))
            self.next_request = time.monotonic() + self.delay
        if self.name == 'google':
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
        cache_file.parent.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(json.dumps(data, ensure_ascii=False))
        return data


def google(book, source):
    query = 'intitle:"' + book['title'].replace('"', '') + '" inauthor:"' + book['author'].replace('"', '') + '"'
    data = source.get('https://www.googleapis.com/books/v1/volumes', {'q': query, 'maxResults': 10})
    for item in (data or {}).get('items', []):
        v = item.get('volumeInfo', {})
        if not title_matches(book['title'], v.get('title', ''), v.get('subtitle', '')):
            continue
        if not author_matches(book['author'], v.get('authors', [])):
            continue
        return {
            'sourceDescription': description(v.get('description')),
            'year': year(v.get('publishedDate')),
            'cover': https(v.get('imageLinks', {}).get('thumbnail', '')),
            'metadataUrl': 'https://books.google.com/books?id=' + item['id'],
        }
    return {}


def apple_match(book, items):
    for item in items:
        if not title_matches(book['title'], item.get('trackName', '')):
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


def apple_batch(rows, source):
    isbns = sorted({cover_isbn(book) for _, book in rows})
    data = source.get('https://itunes.apple.com/lookup', {
        'isbn': ','.join(isbns), 'entity': 'ebook', 'country': 'us',
    })
    return [apple_match(book, (data or {}).get('results', [])) for _, book in rows]


def open_library(book, source):
    base = 'https://openlibrary.org'
    link = re.fullmatch(r'https?://openlibrary\.org(/works/OL\d+W)/?', book.get('metadataUrl', ''))
    work_key = link[1] if link else ''
    fields = {}
    if not work_key and not book.get('metadataUrl'):
        title = book['title'].split(':', 1)[0].replace('"', '')
        author = book['author'].replace('"', '')
        search = source.get(base + '/search.json', {
            'q': f'title:"{title}" AND author:"{author}"',
            'fields': 'key,title,subtitle,author_name,first_publish_year,cover_i', 'limit': 10,
        })
        for item in (search or {}).get('docs', []):
            if not title_matches(book['title'], item.get('title', ''), item.get('subtitle', '')):
                continue
            if not author_matches(book['author'], item.get('author_name', [])):
                continue
            key = item.get('key', '')
            if not re.fullmatch(r'/works/OL\d+W', key):
                continue
            work_key = key
            fields = {'metadataUrl': base + key, 'year': year(item.get('first_publish_year'))}
            cover = item.get('cover_i')
            if isinstance(cover, int) and cover > 0:
                fields['cover'] = f'https://covers.openlibrary.org/b/id/{cover}-L.jpg?default=false'
            break
    if work_key and (not book.get('d') or short(book['d']) or not book.get('cover') or not book.get('year')):
        work = source.get(base + work_key + '.json') or {}
        if not title_matches(book['title'], work.get('title', ''), work.get('subtitle', '')):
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=('google', 'apple', 'openlibrary'), required=True)
    parser.add_argument('--limit', type=int)
    parser.add_argument('--descriptions', action='store_true', help='Focus on missing or brief descriptions')
    parser.add_argument('--apple-isbn', action='store_true', help='Batch Apple Books lookups by ISBN found in cover URLs')
    parser.add_argument('--results', type=Path, help='Write candidate changes as JSONL for review')
    args = parser.parse_args()
    if args.descriptions and args.source != 'openlibrary' and not args.results:
        parser.error('use --results to review Google Books or Apple Books descriptions')
    if args.apple_isbn and args.source != 'apple':
        parser.error('--apple-isbn requires --source apple')
    if args.source == 'google' and not GOOGLE_KEY:
        parser.error('set GOOGLE_BOOKS_API_KEY to run the Google Books source')
    lookup, delay = {
        'google': (google, 1.1),
        'apple': (apple, 3.2),
        'openlibrary': (open_library, 1.1),
    }[args.source]
    source = Source(args.source, delay)
    catalogs = read_catalog()
    records = [(filename, book) for filename, catalog in catalogs.items()
               for book in (catalog['books'] if filename == 'data.js' else catalog)]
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
