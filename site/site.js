// Shared front-end for Books by People. Expects window.DATA from data/data.js.
(function () {
  const D = window.DATA || { people: [], books: [] };
  const siteRoot = new URL('.', document.currentScript.src);
  const picks = window.ABHIJIT_PICKS || [];
  const picksByKey = new Map(picks.map(book => [book.key, book]));
  const bookByKey = {}, personByKey = {};
  D.books.forEach(b => bookByKey[b.key] = b);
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

  function coverHTML(book) {
    const fallback = `<span class="fc"${book.cover ? ' hidden' : ''}>${esc(book.title)}</span>`;
    return book.cover
      ? `<img src="${esc(book.cover)}" alt="Cover of ${esc(book.title)}" loading="lazy" onerror="this.nextElementSibling.hidden = false; this.remove()">${fallback}`
      : fallback;
  }

  const inkPoints = [[150, 330, 0], [340, 600, 120], [250, 120, 220], [520, 160, 160],
    [400, 250, 360], [260, 860, 450], [230, 470, 540]];
  let inkFrame;

  function showCover(box, book, animate) {
    cancelAnimationFrame(inkFrame);
    box.innerHTML = coverHTML(book);
    if (!animate || !book.cover) return;

    box.innerHTML = `<svg viewBox="0 0 474 711" role="img" aria-label="Cover of ${esc(book.title)}">
      <defs>
        <filter id="bv-ink-filter" filterUnits="userSpaceOnUse" x="-200" y="-200" width="874" height="1300">
          <feTurbulence type="fractalNoise" baseFrequency=".011" numOctaves="3" seed="7" result="noise"/>
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="120" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
        <mask id="bv-ink-mask" maskUnits="userSpaceOnUse" x="-200" y="-200" width="874" height="1111">
          <g filter="url(#bv-ink-filter)" fill="#fff" transform="scale(1 .79)">
            ${inkPoints.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="0"/>`).join('')}
          </g>
        </mask>
      </defs>
      <image href="${esc(book.cover)}" width="474" height="711" preserveAspectRatio="xMidYMid slice" mask="url(#bv-ink-mask)"/>
    </svg>`;
    const image = box.querySelector('image');
    image.addEventListener('error', () => {
      if (box.contains(image)) box.innerHTML = coverHTML({ ...book, cover: '' });
    }, { once: true });

    const circles = box.querySelectorAll('circle');
    const start = performance.now();
    const draw = now => {
      circles.forEach((circle, index) => {
        const progress = Math.max(0, Math.min(1, (now - start - 520 - inkPoints[index][2]) / 1250));
        circle.setAttribute('r', 720 * (1 - (1 - progress) ** 3));
      });
      if (now - start < 2400) inkFrame = requestAnimationFrame(draw);
    };
    inkFrame = requestAnimationFrame(draw);
  }

  function bookCard(book) {
    return `<a class="book-card" href="#book/${esc(book.key)}" data-book="${esc(book.key)}">
      <div class="cov">${coverHTML(book)}</div>
      <div class="t">${esc(book.title)}</div>
      <div class="a">${esc(book.author)}</div>
      ${book.recommenders ? `<div class="n">${book.recommenders} ${book.recommenders === 1 ? 'reader' : 'readers'}</div>` : ''}
    </a>`;
  }

  function portraitHTML(name, image) {
    const initials = esc(name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase());
    return initials + (image
      ? `<img src="${esc(image)}" alt="" loading="lazy" onerror="this.remove()">`
      : '');
  }

  function personCard(p) {
    return `<a class="person-card" href="people/${esc(p.slug)}.html">
      <div class="ph">${portraitHTML(p.name, p.image)}</div>
      <h3>${esc(p.name)}</h3>
      <div class="role">${esc(p.role || (p.fields || [])[0] || '')}</div>
      <div class="count">${p.count} ${p.count === 1 ? 'book' : 'books'}</div>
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
      grid.innerHTML = list.length ? list.map(personCard).join('') : '<p class="empty">No people match your search.</p>';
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
    const view = document.getElementById('bookview');
    if (!view) return;
    let metadataRequest;
    let reveal;
    let opener;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    function openBook(key, origin) {
      const b = bookByKey[key]; if (!b) return;
      metadataRequest?.abort();
      reveal?.cancel();
      opener = document.activeElement;
      const animate = !!origin && !reducedMotion.matches;
      view.classList.toggle('from-cover', animate);
      const pick = picksByKey.get(key);
      const recs = (recsByBook[key] || []).slice().sort((a, b2) => (b2.q ? 1 : 0) - (a.q ? 1 : 0));
      const cover = document.getElementById('bv-cover');
      showCover(cover, { ...b, cover: b.cover || pick?.cover }, animate);
      document.getElementById('bv-title').textContent = b.title;
      document.getElementById('bv-author').textContent = b.author || '';
      document.getElementById('bv-year').textContent = b.year || pick?.year || '';
      const de = document.getElementById('bv-desc');
      de.textContent = b.d || pick?.d || '';
      de.hidden = !de.textContent;
      const metadata = document.getElementById('bv-metadata');
      const metadataLink = document.getElementById('bv-metadata-link');
      metadata.hidden = !b.metadataUrl && !!de.textContent && !!(b.year || pick?.year);
      if (!metadata.hidden) {
        const query = new URLSearchParams({ title: b.title, author: b.author || '' });
        metadataLink.href = b.metadataUrl || 'https://openlibrary.org/search?' + query;
        metadataLink.textContent = b.metadataUrl ? 'Publication details' : 'Look up this book on Open Library';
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
        const top = Math.max(0, origin.top);
        const right = Math.max(0, innerWidth - origin.right);
        const bottom = Math.max(0, innerHeight - origin.bottom);
        const left = Math.max(0, origin.left);
        const pivot = `${(origin.left + origin.right) / 2}px ${(origin.top + origin.bottom) / 2}px`;
        reveal = view.animate([
          { clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round 5px)`, transform: 'rotate(-4.5deg)', transformOrigin: pivot },
          { clipPath: 'inset(0px 0px 0px 0px round 0px)', transform: 'rotate(0deg)', transformOrigin: pivot },
        ], { duration: 1050, easing: 'cubic-bezier(.76,0,.18,1)' });
      }
      if (grid) history.replaceState(null, '', '#book/' + encodeURIComponent(key));
      document.getElementById('bv-close').focus({ preventScroll: true });
      if (!de.textContent || !(b.year || pick?.year) || !(b.cover || pick?.cover)) {
        metadataRequest = new AbortController();
        const { signal } = metadataRequest;
        if (!de.textContent) {
          de.textContent = 'Looking up the book description…';
          de.hidden = false;
        }
        import('./book-metadata.js').then(({ lookupBookMetadata }) => lookupBookMetadata(b, signal))
          .then(details => {
            if (signal.aborted) return;
            de.textContent = b.d || pick?.d || details?.description || 'Description unavailable.';
            document.getElementById('bv-year').textContent = b.year || pick?.year || details?.year || '';
            if (!b.cover && !pick?.cover && details?.cover) showCover(cover, { ...b, cover: details.cover }, false);
            if (!b.metadataUrl && details?.url) {
              metadata.hidden = false;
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
      cancelAnimationFrame(inkFrame);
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

    function appendChunk() {
      const slice = allList.slice(shownCount, shownCount + CHUNK);
      shownCount += slice.length;
      const tmp = document.createElement('div');
      tmp.innerHTML = slice.map(bookCard).join('');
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
      allList = [...D.books].sort((a, b) => b.recommenders - a.recommenders || a.title.localeCompare(b.title));
      if (q) allList = allList.filter(b => (b.title + ' ' + (b.author || '')).toLowerCase().includes(q));
      grid.innerHTML = '';
      shownCount = 0; sentinel = null; io && io.disconnect();
      if (!allList.length) { grid.innerHTML = '<p class="empty">Nothing matches.</p>'; return; }
      appendChunk();
    }
    if (search) search.addEventListener('input', render);
    render();

    const h = location.hash.match(/^#book\/(.+)$/);
    if (h) openBook(decodeURIComponent(h[1]));
  }

  const init = () => { initHome(); initBooks(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
