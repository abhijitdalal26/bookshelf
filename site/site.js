// Shared front-end for Books by People. Expects window.DATA from data/data.js.
(function () {
  const D = window.DATA || window.PEOPLE_INDEX || { people: [], books: [] };
  const siteRoot = new URL('.', document.currentScript.src);
  const picks = window.ABHIJIT_PICKS || [];
  const picksByKey = new Map(picks.map(book => [book.key, book]));
  const bookByKey = {}, personByKey = {};
  (D.books || []).forEach(b => bookByKey[b.key] = b);
  for (const pick of picks) {
    bookByKey[pick.key] ||= { ...pick, recommenders: 0 };
  }
  D.people.forEach(p => personByKey[p.key] = p);
  const recsByPerson = {}, recsByBook = {};
  (window.RECS || []).forEach(r => {
    (recsByPerson[r.p] = recsByPerson[r.p] || []).push(r);
    (recsByBook[r.b] = recsByBook[r.b] || []).push(r);
  });
  window.BP = { D, bookByKey, personByKey, recsByPerson, recsByBook };

  const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function coverHTML(book, loading = 'lazy', thumbnail = false) {
    const fallback = `<span class="fc"${book.cover ? ' hidden' : ''}>${esc(book.title)}</span>`;
    if (!book.cover) return fallback;
    const src = thumbnail
      ? book.cover.replace(/^(https:\/\/covers\.openlibrary\.org\/b\/[^?]+)-L(\.jpg(?:\?.*)?)$/i, '$1-M$2')
      : book.cover;
    const retry = src !== book.cover ? ` data-full-cover="${esc(book.cover)}"` : '';
    return `<img src="${esc(src)}"${retry} alt="Cover of ${esc(book.title)}" loading="${loading}" decoding="async" onerror="if (this.dataset.fullCover) { const url = this.dataset.fullCover; delete this.dataset.fullCover; this.src = url; } else { this.nextElementSibling.hidden = false; this.remove(); }">${fallback}`;
  }

  const inkPoints = [[150, 330, 0], [340, 600, 120], [250, 120, 220], [90, 760, 300],
    [400, 250, 360], [260, 860, 420], [230, 470, 180]];

  function revealCover(box, book, animate, signal) {
    box.innerHTML = coverHTML(book, 'eager');
    if (!animate || !book.cover) return;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 474 711');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Cover of ' + book.title);
    svg.innerHTML = `
      <defs>
        <filter id="bv-ink-distortion" filterUnits="userSpaceOnUse" x="-200" y="-200" width="874" height="1300">
          <feTurbulence type="fractalNoise" baseFrequency=".011" numOctaves="3" seed="7" result="noise"/>
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="120" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
        <mask id="bv-ink-mask" maskUnits="userSpaceOnUse" x="-200" y="-200" width="874" height="1111">
          <g filter="url(#bv-ink-distortion)" fill="#fff" transform="scale(1 .79)">
            ${inkPoints.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="0"/>`).join('')}
          </g>
        </mask>
      </defs>
      <image width="474" height="711" preserveAspectRatio="xMidYMid meet" mask="url(#bv-ink-mask)"/>`;
    const image = svg.querySelector('image');
    image.addEventListener('error', () => {
      if (!signal.aborted) box.innerHTML = coverHTML({ ...book, cover: '' });
    }, { once: true });
    image.setAttribute('href', book.cover);
    box.replaceChildren(svg);

    const circles = svg.querySelectorAll('circle');
    const start = performance.now() + 520;
    const finish = start + 1250 + Math.max(...inkPoints.map(point => point[2]));
    function draw(now) {
      if (signal.aborted || !svg.isConnected) return;
      if (now >= finish) {
        box.innerHTML = coverHTML(book, 'eager');
        return;
      }
      circles.forEach((circle, index) => {
        const progress = Math.max(0, Math.min(1, (now - start - inkPoints[index][2]) / 1250));
        circle.setAttribute('r', 720 * (1 - (1 - progress) ** 3));
      });
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  }

  function bookCard(book, firstRow) {
    return `<a class="book-card" href="#book/${esc(book.key)}" data-book="${esc(book.key)}">
      <div class="cov">${coverHTML(book, firstRow ? 'eager' : 'lazy', true)}</div>
      <div class="t">${esc(book.title)}</div>
      <div class="a">${esc(book.author)}</div>
      ${book.recommenders ? `<div class="n">${book.recommenders} ${book.recommenders === 1 ? 'reader' : 'readers'}</div>` : ''}
    </a>`;
  }

  function portraitHTML(name, image, loading = 'lazy', priority = 'auto') {
    const initials = esc(name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase());
    return initials + (image
      ? `<img src="${esc(image)}" alt="" loading="${loading}" fetchpriority="${priority}" decoding="async" onerror="this.remove()">`
      : '');
  }

  function personCard(p, query, index) {
    let excerpt = '';
    if (query && ![p.name, p.role].some(value => value?.toLowerCase().includes(query))) {
      const at = (p.bio || '').toLowerCase().indexOf(query);
      if (at >= 0) {
        const start = Math.max(0, at - 36);
        const end = Math.min(p.bio.length, at + query.length + 52);
        excerpt = '<p class="match-note">' + (start ? '…' : '') + esc(p.bio.slice(start, at)) +
          '<mark>' + esc(p.bio.slice(at, at + query.length)) + '</mark>' +
          esc(p.bio.slice(at + query.length, end)) + (end < p.bio.length ? '…' : '') + '</p>';
      }
    }
    return `<a class="person-card" href="people/${esc(p.slug)}.html">
      <div class="ph">${portraitHTML(p.name, p.image, index < 6 ? 'eager' : 'lazy', index < 2 ? 'high' : 'auto')}</div>
      <h3>${esc(p.name)}</h3>
      <div class="role">${esc(p.role || (p.fields || [])[0] || '')}</div>
      ${excerpt}<div class="count">${p.count} ${p.count === 1 ? 'book' : 'books'}</div>
    </a>`;
  }

  // ---------- home ----------
  function initHome() {
    const grid = document.getElementById('people-grid');
    if (!grid) return;
    const search = document.getElementById('search');
    const chips = document.getElementById('chips');
    const countEl = document.getElementById('shown-count');
    let activeField = '';

    const allFields = [...new Set(D.people.flatMap(p => p.fields || []))].sort();
    chips.innerHTML = `<button class="on" data-f="">All</button>` +
      allFields.map(f => `<button data-f="${esc(f)}">${esc(f)}</button>`).join('');

    function render() {
      const q = (search.value || '').trim().toLowerCase();
      const list = D.people.filter(p => {
        if (activeField && !(p.fields || []).includes(activeField)) return false;
        if (!q) return true;
        return (p.name + ' ' + (p.role || '') + ' ' + (p.bio || '')).toLowerCase().includes(q);
      });
      if (q) {
        const rank = p => p.name.toLowerCase() === q ? 0 : p.name.toLowerCase().includes(q) ? 1 : 2;
        list.sort((a, b) => rank(a) - rank(b));
      }
      grid.innerHTML = list.length ? list.map((person, index) => personCard(person, q, index)).join('') : '<p class="empty">No people match your search.</p>';
      countEl.textContent = list.length === D.people.length ? `${D.people.length} readers` : `${list.length} of ${D.people.length} readers`;
    }
    chips.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      activeField = b.dataset.f;
      chips.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      render();
    });
    search.addEventListener('input', render);
    render();
  }

  // ---------- books page + overlay ----------
  function initBooks() {
    const grid = document.getElementById('books-grid');
    const search = document.getElementById('search');
    const category = document.getElementById('book-category');
    const bookStats = document.getElementById('book-stats');
    const view = document.getElementById('bookview');
    if (!view) return;
    document.getElementById('bv-close').textContent = grid ? '← Back to books' : '← Back to shelf';
    let metadataRequest;
    let reveal;
    let coverReveal;
    let opener;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    function openBook(key, origin) {
      const b = bookByKey[key]; if (!b) return;
      metadataRequest?.abort();
      reveal?.cancel();
      coverReveal?.abort();
      opener = document.activeElement;
      const animate = !!origin && !reducedMotion.matches;
      view.classList.toggle('from-cover', animate);
      const pick = picksByKey.get(key);
      const recs = (recsByBook[key] || []).slice().sort((a, b2) => (b2.q ? 1 : 0) - (a.q ? 1 : 0));
      const cover = document.getElementById('bv-cover');
      coverReveal = new AbortController();
      revealCover(cover, { ...b, cover: b.cover || pick?.cover }, animate, coverReveal.signal);
      document.getElementById('bv-title').textContent = b.title;
      document.getElementById('bv-author').textContent = b.author || '';
      document.getElementById('bv-year').textContent = b.year || pick?.year || '';
      const de = document.getElementById('bv-desc');
      const savedDescription = b.d || pick?.d || '';
      const wordCount = text => text.trim().split(/\s+/).filter(Boolean).length;
      const savedWords = wordCount(savedDescription);
      const shortDescription = savedWords < 45 &&
        (savedDescription.match(/[.!?](?=\s+[A-Z“"]|$)/g) || []).length <= 2;
      const savedMetadataUrl = b.metadataUrl || pick?.metadataUrl;
      de.textContent = savedDescription;
      de.hidden = !de.textContent;
      const metadata = document.getElementById('bv-metadata');
      const metadataLink = document.getElementById('bv-metadata-link');
      metadata.hidden = false;
      const query = new URLSearchParams({ title: b.title, author: b.author || '' });
      metadataLink.href = savedMetadataUrl || 'https://openlibrary.org/search?' + query;
      metadataLink.textContent = savedMetadataUrl ? 'Publication details' : 'Look up this book on Open Library';
      metadata.querySelector('#bv-description-credit')?.remove();
      const wikipediaId = (b.d ? b : pick)?.descriptionWikipediaId;
      if (/^[1-9][0-9]*$/.test(wikipediaId || '')) {
        const credit = document.createElement('div');
        credit.id = 'bv-description-credit';
        const source = document.createElement('a');
        source.href = 'https://en.wikipedia.org/?curid=' + wikipediaId;
        source.textContent = 'Plot excerpt from Wikipedia via the CMU Book Summary Dataset';
        const license = document.createElement('a');
        license.href = 'https://creativecommons.org/licenses/by-sa/3.0/us/';
        license.textContent = 'CC BY-SA 3.0 US';
        credit.append(source, ' · ', license);
        metadata.append(credit);
      }
      document.getElementById('bv-recs-heading').hidden = !recs.length;
      document.getElementById('bv-picks').hidden = !pick;
      document.getElementById('bv-recommendations').hidden = !recs.length && !pick;
      document.getElementById('bv-recs').innerHTML = recs.map(r => {
        const p = personByKey[r.p];
        const name = p ? p.name : '';
        const profile = p ? new URL('people/' + p.slug + '.html', siteRoot).href : '';
        const image = p?.image ? new URL(p.image, siteRoot).href : '';
        return `<div class="rec-item">
          <div class="ph">${portraitHTML(name, image)}</div>
          <div>
            <div class="rn">${profile ? `<a href="${esc(profile)}">${esc(name)}</a>` : esc(name)}</div>
            ${r.q ? `<div class="rq">“${esc(r.q)}”</div>` : ''}
            ${/^https?:\/\//i.test(r.s || '') ? `<div class="rs"><a href="${esc(r.s)}" target="_blank" rel="noopener">Recommendation source</a></div>` : ''}
          </div>
        </div>`;
      }).join('');
      view.classList.add('shown');
      view.inert = false;
      view.setAttribute('aria-hidden', 'false');
      view.scrollTop = 0;
      document.body.style.overflow = 'hidden';
      if (animate) {
        const clip = [
          Math.max(0, origin.top), Math.max(0, innerWidth - origin.right),
          Math.max(0, innerHeight - origin.bottom), Math.max(0, origin.left),
        ].map(edge => edge + 'px').join(' ');
        view.style.transformOrigin = `${origin.left + origin.width / 2}px ${origin.top + origin.height / 2}px`;
        reveal = view.animate([
          { clipPath: `inset(${clip} round 3px)`, transform: 'rotate(-4.5deg)' },
          { clipPath: 'inset(0px round 0px)', transform: 'rotate(0deg)' },
        ], { duration: 1050, easing: 'cubic-bezier(.76,0,.18,1)' });
      }
      if (grid) history.replaceState(null, '', '#book/' + encodeURIComponent(key));
      document.getElementById('bv-close').focus({ preventScroll: true });
      if (shortDescription || !savedMetadataUrl || !(b.year || pick?.year) || !(b.cover || pick?.cover)) {
        metadataRequest = new AbortController();
        const { signal } = metadataRequest;
        if (!de.textContent) {
          de.textContent = 'Looking up the book description…';
          de.hidden = false;
        }
        import('./book-metadata.js').then(({ lookupBookMetadata }) => lookupBookMetadata(b, signal))
          .then(details => {
            if (signal.aborted) return;
            const sourcedDescription = details?.description || '';
            const longerDescription = shortDescription &&
              wordCount(sourcedDescription) >= Math.max(45, savedWords + 20);
            de.textContent = sourcedDescription && (!savedDescription || longerDescription)
              ? sourcedDescription : savedDescription || 'Description unavailable.';
            document.getElementById('bv-year').textContent = b.year || pick?.year || details?.year || '';
            if (!b.cover && !pick?.cover && details?.cover) cover.innerHTML = coverHTML({ ...b, cover: details.cover }, 'eager');
            if (!savedMetadataUrl && details?.url) {
              metadataLink.href = details.url;
              metadataLink.textContent = 'Open Library record';
            }
          }).catch(() => {
            if (!signal.aborted && !b.d && !pick?.d) de.textContent = 'Description unavailable.';
          });
      }
    }
    function closeBook() {
      metadataRequest?.abort();
      reveal?.cancel();
      coverReveal?.abort();
      view.classList.remove('shown');
      view.inert = true;
      view.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
      if (grid) history.replaceState(null, '', location.pathname + location.search);
      const returnTarget = opener?.isConnected && opener !== document.body
        ? opener : document.getElementById(grid ? 'search' : 'viewport');
      returnTarget?.focus({ preventScroll: true });
    }
    window.BP.openBook = openBook;
    document.getElementById('bv-close').addEventListener('click', closeBook);
    view.addEventListener('click', e => { if (e.target === view) closeBook(); });
    document.addEventListener('keydown', e => {
      if (!view.classList.contains('shown')) return;
      if (e.key === 'Escape') closeBook();
      if (e.key !== 'Tab') return;
      const stops = [...view.querySelectorAll('button, a[href]')].filter(element => element.getClientRects().length);
      const at = stops.indexOf(document.activeElement);
      if (at < 0 || (e.shiftKey ? at === 0 : at === stops.length - 1)) {
        e.preventDefault();
        stops[e.shiftKey ? stops.length - 1 : 0]?.focus();
      }
    });
    if (!grid) return;
    grid.addEventListener('click', e => {
      const a = e.target.closest('[data-book]'); if (!a) return;
      e.preventDefault(); openBook(a.dataset.book, a.querySelector('.cov')?.getBoundingClientRect());
    });

    let allList = [], shownCount = 0, sentinel = null, io = null;
    const CHUNK = 240;
    const catalog = [...D.books].sort((a, b) => b.recommenders - a.recommenders || a.title.localeCompare(b.title));
    const categoriesByKey = new Map();

    function appendChunk() {
      const firstChunk = shownCount === 0;
      const slice = allList.slice(shownCount, shownCount + CHUNK);
      shownCount += slice.length;
      const tmp = document.createElement('div');
      tmp.innerHTML = slice.map((book, index) => bookCard(book, firstChunk && index < 6)).join('');
      while (tmp.firstChild) grid.appendChild(tmp.firstChild);
      if (shownCount < allList.length && !sentinel) {
        sentinel = document.createElement('div');
        sentinel.style.height = '1px';
        grid.appendChild(sentinel);
        io = new IntersectionObserver(es => {
          if (es[0].isIntersecting) { appendChunk(); if (shownCount >= allList.length) { io.disconnect(); sentinel.remove(); sentinel = null; } }
        }, { rootMargin: '1200px' });
        io.observe(sentinel);
      } else if (shownCount >= allList.length && sentinel) {
        sentinel.remove(); sentinel = null; io && io.disconnect();
      }
    }

    function render() {
      const q = (search ? search.value : '').trim().toLowerCase();
      const activeCategory = category?.value;
      allList = catalog.filter(book => (!activeCategory || categoriesByKey.get(book.key) === activeCategory) &&
        (!q || (book.title + ' ' + (book.author || '')).toLowerCase().includes(q)));
      if (bookStats) {
        const count = allList.length.toLocaleString();
        const total = allList.length === catalog.length ? '' : ` of ${catalog.length.toLocaleString()}`;
        bookStats.textContent = `${count}${total} ${allList.length === 1 && !total ? 'book' : 'books'}`;
      }
      grid.innerHTML = '';
      shownCount = 0; sentinel = null; io && io.disconnect();
      if (!allList.length) { grid.innerHTML = '<p class="empty">Nothing matches.</p>'; return; }
      appendChunk();
    }
    if (search) search.addEventListener('input', render);
    if (category) {
      category.addEventListener('change', render);
      import('./data/book-categories.js').then(({ categoryForBook }) => {
        for (const book of catalog) categoriesByKey.set(book.key, categoryForBook(book));
        const categories = [...new Set(categoriesByKey.values())].sort((a, b) => a.localeCompare(b));
        category.append(...categories.map(label => new Option(label, label)));
        category.hidden = false;
      }).catch(error => console.warn('Book categories unavailable', error));
    }
    render();

    const h = location.hash.match(/^#book\/(.+)$/);
    if (h) openBook(decodeURIComponent(h[1]));
  }

  const init = () => { initHome(); initBooks(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
