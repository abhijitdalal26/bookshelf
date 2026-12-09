# Books by People

Discover books through the people who recommend them. Browse a reader’s 3D shelf or search the full catalog by title, author, or category. Open a book to see its description, publication details, and recommendations. Quotes and links to the original recommendations appear when available.

[Browse Books by People](https://abhijitdalal26.github.io/bookshelf/) · [Explore Bill Gates’s shelf](https://abhijitdalal26.github.io/bookshelf/people/bill-gates.html)

![Bill Gates’s shelf with book spines, a forward-facing cover, and search and category controls](docs/books-by-people-shelf.png)

## Run locally

The site uses plain HTML, CSS, and JavaScript. You can serve the checked-in files with Python 3 without installing frontend dependencies.

```sh
git clone --branch books-by-people https://github.com/abhijitdalal26/bookshelf.git
cd bookshelf
python -m http.server 8787 --bind 127.0.0.1 --directory site
```

Open [the local site](http://127.0.0.1:8787/). On a reader’s shelf, drag, swipe, scroll, or use the arrow keys to browse. Click the front-facing cover or press Enter while the shelf is focused to open the book.

## How the animation works

1. **The shelf turns books toward you.** Each book has a spine and a cover built from HTML elements. CSS places those faces at right angles. As you move along the shelf, JavaScript calculates how far each book is from the center. Books at the sides show their spines. The book approaching the center rotates to show its cover. The shelf eases toward its target position on each animation frame, which makes a swipe or scroll feel continuous. [Shelf motion](site/shelf.js) · [Book faces](site/shelf.css)
2. **The page opens from the cover.** When you select a book, JavaScript measures the cover’s position and size on screen. The detail page starts clipped to that rectangle and tilted to match the cover. The browser animates the clip outward and straightens the page. The title and other details rise into view with short delays. [Book details](site/site.js) · [Detail styles](site/site.css)
3. **The cover appears like spreading ink.** An SVG mask starts with several small circles. JavaScript grows the circles at different times, and an SVG noise filter roughens their edges. The growing shapes reveal more of the cover until the full image is visible. With reduced motion enabled, the detail page and cover appear immediately. [Cover reveal](site/site.js)

## Catalog and deployment

- [People directory](site/index.html) loads a small index so visitors can browse readers before downloading the full book catalog.
- [Books catalog](site/books.html) and [reader shelves](site/people) share book details and category labels. Descriptions, publication years, categories, and portraits are added as they can be verified. Brief or missing descriptions can trigger a title-and-author lookup in Open Library.
- [Catalog data](site/data) contains the published people, books, topics, and recommendations. After editing people data, run `node scripts/build-people-index.js` to regenerate the directory index.
- [GitHub Pages workflow](.github/workflows/books-by-people-pages.yml) rebuilds the people index and publishes `site/` from `books-by-people`.
- To refresh Abhijit’s Picks, run `node scripts/import-public-picks.js <personal-shelf-app-directory>`. The importer exports public book metadata for those picks.

Use Python 3.10+ to run a catalog enrichment pass. The audit covers the main catalog and Abhijit’s Picks. Auto mode batches Open Library searches and Apple Books ISBN lookups, reuses cached responses, and writes proposed changes and remaining gaps to a JSONL report.

```sh
python scripts/enrich-catalog.py --audit
python scripts/enrich-catalog.py --source auto --results .tmp-metadata/catalog-review.jsonl
python scripts/enrich-catalog.py --source auto --offline --apply --results .tmp-metadata/catalog-applied.jsonl
python scripts/enrich-catalog.py --audit
```

Set `GOOGLE_BOOKS_API_KEY` to include Google Books in an online run. Use `--limit 100` for a pilot. Omit `--offline` to fetch live results and add `--apply` to update the catalog files. Auto mode matches the full title and author for search results, requires ISBN evidence for Google Books covers and edition years, and preserves existing metadata. It replaces a brief description only when Open Library supplies a substantially longer one. Google Books and Apple Books description candidates are included in the review report.

For bulk descriptions, download the works and authors exports from [Open Library’s data dumps](https://openlibrary.org/developers/dumps) and the [CMU Book Summary Dataset](https://www.cs.cmu.edu/~dbamman/booksummaries.html). Keep the archives outside version control and pass them directly to the script.

```sh
python scripts/enrich-catalog.py --source auto --ol-editions --results .tmp-metadata/catalog-review.jsonl
python scripts/enrich-catalog.py --source auto --offline --apply \
  --ol-works .tmp-metadata/ol-works.txt.gz --ol-authors .tmp-metadata/ol-authors.txt.gz \
  --cmu-archive .tmp-metadata/booksummaries.tar.gz --results .tmp-metadata/catalog-applied.jsonl
```

The archives are streamed locally. Open Library dump matches require a matching work title and author record. CMU plot excerpts are credited on the book page and retain the dataset’s [CC BY-SA 3.0 US license](https://creativecommons.org/licenses/by-sa/3.0/us/).

The personal PDF shelf has its own setup instructions on the [`main` branch](https://github.com/abhijitdalal26/bookshelf/tree/main).

## Credits

Recommendation data includes [readby](https://www.readby.co/) and [From The Greats](https://fromthegreats.com/). Book metadata and cover art draw on [Open Library](https://openlibrary.org/) and publisher records. The shelf interaction was inspired by [Layoffs and Hires](https://layoffsandhires.com/engineering).
