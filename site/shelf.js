// 3D tape shelf for a person's recommended books (ported from shelf-lab's shelf.js).
// Expects window.PBOOKS = [{key,title,author,cover,year}] and the shelf DOM:
// #fit > #viewport > (#probe, #tape, #empty), #shelf-nav buttons, #shelf-live.
// Clicking the centre cover reveals the shared book details.
(function () {
  const siteRoot = new URL(".", document.currentScript.src);
  const tape = document.getElementById("tape");
  const viewport = document.getElementById("viewport");
  const liveEl = document.getElementById("shelf-live");
  const emptyEl = document.getElementById("empty");
  if (!tape || !viewport) return;

  const SPINES = [
    ["#EFECE6", "#141414"], ["#F3F1EC", "#141414"], ["#E9E5DC", "#141414"],
    ["#141414", "#F2F0EB"], ["#2B3150", "#F2F0EB"], ["#3B6FB6", "#F4F2ED"],
    ["#B3262C", "#F4F2ED"], ["#3D5A48", "#F2F0EB"], ["#5E5A2E", "#F2F0EB"],
    ["#6B2F35", "#F2ECDF"],
  ];
  const BANDS = ["#BFC6CF", "#C8372D", "#C6D93B", "#D9A42B", "#2A6FB5", "#6E6A35",
    "#C9A0B5", "#B23A2E", "#7A5B3A", "#E8E4DA"];

  function hashStr(s) {
    let h = 0;
    for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return h;
  }
  const spineOf = (b) => SPINES[hashStr(b.title) % SPINES.length];
  const bandOf = (b) => BANDS[hashStr(b.author + b.title) % BANDS.length];
  function inkOn(hex) {
    const n = parseInt(hex.slice(1), 16);
    const y = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    return y > 150 ? "#141414" : "#f4f2ed";
  }
  const cleanTitle = (t) => String(t || "").replace(/^\[[^\]]+\]\s*/, "");
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const aspectOf = () => 0.68;

  function coverHTML(book, centered) {
    const [bg, fg] = spineOf(book);
    return `<div class="art"><div class="fc" style="background:${bg};color:${fg};--band:${bandOf(book)}">` +
      `<b>${escapeHtml(cleanTitle(book.title))}</b><i>${escapeHtml(book.author || "")}</i></div>` +
      (book.cover ? `<img src="${escapeHtml(book.cover)}" alt="" loading="${centered ? 'eager' : 'lazy'}"${centered ? ' fetchpriority="high"' : ''} decoding="async" onerror="this.remove()">` : "") +
      `</div>`;
  }

  const allBooks = window.PBOOKS || [];
  let shown = allBooks;
  let categoryStatus;
  let categoryFor = book => book.category || "";
  let currentBook = null;

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const probe = document.getElementById("probe");

  const st = {
    s: 0, T: 0, T0: 0,
    H: 0, ws: 0, gap: 0, dMax: 0, dS: 0, widths: [],
    loop: false, y: 0,
    active: -1,
    mx: -1, my: -1, tiltX: 0, tiltY: 0, hover: -1, over: false, onCover: false,
    down: false, dragging: false, moved: false, sx: 0,
  };
  let bookEls = [];
  let rafId = 0, lastT = 0, snapTimer = 0;

  const mod = (a, n) => ((a % n) + n) % n;
  const offsetOf = (n) => {
    if (!st.loop) return n - st.s;
    const r = mod(n - st.s, st.y);
    return r > st.y / 2 ? r - st.y : r;
  };
  const targetFor = (k) => {
    const r = Math.round(st.T);
    if (!st.loop) return k;
    const N = shown.length;
    return r + mod(k - mod(r, N) + N / 2, N) - N / 2;
  };
  const clampT = (v) => (st.loop || !shown.length ? v : Math.min(Math.max(v, 0), shown.length - 1));
  const setT = (v) => { st.T = clampT(v); kick(); };

  function measure() {
    st.H = probe.getBoundingClientRect().height || 300;
    st.ws = 0.15 * st.H;
    st.gap = 0.03 * st.H;
    st.widths = shown.map(() => st.H * aspectOf());
    st.dMax = Math.max(0, ...st.widths);
    tape.style.setProperty("--hpx", st.H + "px");
    tape.style.setProperty("--ws", st.ws + "px");
    for (const b of bookEls) b.el.style.setProperty("--dd", st.widths[b.i] + "px");
  }

  function render() {
    tape.innerHTML = "";
    bookEls = [];
    const N = shown.length;
    if (!N) { emptyEl.hidden = false; return; }
    emptyEl.hidden = true;
    measure();
    st.loop = N >= 8;
    const copies = st.loop
      ? Math.max(1, Math.ceil((viewport.clientWidth + 3 * st.dMax) / (N * (st.ws + st.gap))))
      : 1;
    st.y = copies * N;

    const frag = document.createDocumentFragment();
    for (let n = 0; n < st.y; n++) {
      const i = n % N, book = shown[i];
      const [bg, fg] = spineOf(book);
      const band = bandOf(book);
      const el = document.createElement("div");
      el.className = "book";
      el.dataset.v = n;
      el.style.cssText = `--bg:${bg};--fg:${fg};--band:${band};--dd:${st.widths[i]}px;visibility:hidden`;
      el.innerHTML =
        `<div class="face spine">` +
          `<div class="band" style="color:${inkOn(band)}">${String(i + 1).padStart(2, "0")}</div>` +
          `<div class="st">${escapeHtml(cleanTitle(book.title))}</div>` +
          `<div class="au">${escapeHtml(book.author || "")}</div>` +
        `</div>` +
        `<div class="face cover"></div>`;
      bookEls.push({ el, sp: el.children[0], cv: el.children[1], book, i, lift: 0, vis: false, art: false });
      frag.appendChild(el);
    }
    tape.appendChild(frag);

    st.s = st.T = st.T0 = st.loop ? N : 0;
    st.active = -1;
    frame(performance.now(), true);
    kick();
  }

  function centreEl() {
    let best = null, min = Infinity;
    for (const b of bookEls) {
      const d = Math.abs(offsetOf(+b.el.dataset.v));
      if (d < min) { min = d; best = b; }
    }
    return best;
  }

  function announce() {
    const b = shown[st.active];
    if (!b) return;
    currentBook = b;
    const category = categoryFor(b);
    if (categoryStatus) categoryStatus.textContent = category;
    liveEl.textContent = `${cleanTitle(b.title)}${b.author ? ", " + b.author : ""}. ${category ? category + ". " : ""}${st.active + 1} of ${shown.length}.`;
  }

  function frame(now, force) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    const rm = reducedMotion.matches;
    const N = shown.length;
    if (!N) return false;

    const prevS = st.s;
    if (rm) st.s = st.T;
    else {
      st.s += (st.T - st.s) * (1 - Math.exp(-(st.dragging ? 18 : 5.2) * dt));
      if (Math.abs(st.T - st.s) < 1e-4) st.s = st.T;
    }
    if (st.loop && Math.abs(st.s) > 4 * st.y) {
      const k = Math.trunc(st.s / st.y) * st.y;
      st.s -= k; st.T -= k; st.T0 -= k;
    }
    const g = Math.floor(st.s), f = st.s - g;
    const wAt = (k) => st.widths[st.loop ? mod(k, N) : Math.min(Math.max(k, 0), N - 1)];
    st.dS = wAt(g) * (1 - f) + wAt(g + 1) * f;

    const act = mod(Math.round(st.s), N);
    if (act !== st.active) { st.active = act; announce(); }

    const r = viewport.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    st.onCover = st.over &&
      Math.abs(st.mx - cx) < 0.55 * st.dS && Math.abs(st.my - cy) < 0.55 * st.H &&
      Math.abs(st.T - st.s) < 0.3;
    viewport.classList.toggle("on-cover", st.onCover);
    const tY = st.onCover ? ((st.mx - cx) / (0.55 * st.dS)) * 9 : st.over ? ((st.mx - cx) / r.width) * 5 : 0;
    const tX = st.onCover ? (-(st.my - cy) / (st.H / 2)) * 6 : 0;
    const kt = rm ? 1 : 1 - Math.exp(-7 * dt);
    st.tiltY += (tY - st.tiltY) * kt;
    st.tiltX += (tX - st.tiltX) * kt;
    let moving = st.s !== st.T || Math.abs(tY - st.tiltY) > 0.01 || Math.abs(tX - st.tiltX) > 0.01;

    const kl = rm ? 1 : 1 - Math.exp(-12 * dt);
    const reach = r.width / 2 + 1.5 * st.dMax;
    const { ws, gap, dS, H } = st;
    for (const b of bookEls) {
      const n = +b.el.dataset.v;
      const c = offsetOf(n);
      const x = c * (ws + gap) + (dS - ws + 1.6 * gap) *
        (Math.abs(c) < 1 ? (c + Math.sin(Math.PI * c) / Math.PI) / 2 : 0.5 * Math.sign(c));
      const want = st.hover === n && Math.abs(c) > 0.5 ? 1 : 0;
      b.lift += (want - b.lift) * kl;
      if (Math.abs(want - b.lift) > 0.002) moving = true; else b.lift = want;

      if (Math.abs(x) > reach) {
        if (b.vis) { b.el.style.visibility = "hidden"; b.vis = false; }
        continue;
      }
      const fresh = !b.vis;
      if (fresh) { b.el.style.visibility = ""; b.vis = true; }
      if (!b.art) { b.art = true; b.cv.innerHTML = coverHTML(b.book, Math.abs(c) < 0.5); }
      if (!force && !fresh && prevS === st.s && !moving && b.lift === want) continue;

      const o = Math.max(0, 1 - Math.abs(c));
      const d = o * o * (3 - 2 * o);
      b.el.style.transform =
        `perspective(2200px) translate3d(${x}px,${-0.025 * d * H - 0.045 * b.lift * H}px,${0.2 * d * H}px) ` +
        `rotateZ(${-4.5 * d}deg) rotateX(${st.tiltX * d}deg) rotateY(${-90 * d + st.tiltY * d}deg)`;
      b.el.style.zIndex = String(Math.max(0, Math.round(1000 - 4 * Math.abs(c))));
      b.sp.style.setProperty("--shade", (0.55 * d).toFixed(3));
      b.cv.style.setProperty("--shade", ((1 - d) * 0.5).toFixed(3));
    }
    return moving || st.dragging;
  }

  function kick() {
    if (rafId) return;
    lastT = performance.now();
    const tick = (now) => {
      rafId = frame(now) ? requestAnimationFrame(tick) : 0;
    };
    rafId = requestAnimationFrame(tick);
  }

  // ---------- input ----------
  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    setT(st.T + (d * (e.deltaMode === 1 ? 30 : 1) / (st.ws + st.gap)) * 0.5);
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => setT(Math.round(st.T)), 160);
  }, { passive: false });

  viewport.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    st.down = true; st.dragging = false; st.moved = false;
    st.sx = e.clientX; st.T0 = st.T;
  });
  addEventListener("pointermove", (e) => {
    st.mx = e.clientX; st.my = e.clientY;
    if (st.over) kick();
    if (!st.down) return;
    const dx = e.clientX - st.sx;
    if (!st.dragging && Math.abs(dx) > 5) {
      st.dragging = st.moved = true;
      viewport.classList.add("dragging");
    }
    if (st.dragging) setT(st.T0 - dx / (st.ws + st.gap));
  });
  const endDrag = () => {
    if (st.dragging) setT(Math.round(st.T));
    st.dragging = st.down = false;
    viewport.classList.remove("dragging");
  };
  addEventListener("pointerup", endDrag);
  addEventListener("pointercancel", () => { endDrag(); st.moved = false; });

  viewport.addEventListener("pointerover", (e) => {
    const hit = e.target.closest?.(".book");
    st.hover = hit ? +hit.dataset.v : -1;
    kick();
  });
  viewport.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") st.over = true; });
  viewport.addEventListener("pointerleave", () => { st.over = false; st.hover = -1; kick(); });

  let detailsPromise;
  async function loadBookDetails() {
    const url = new URL("books.html", siteRoot);
    const response = await fetch(url);
    if (!response.ok) throw new Error("Book detail template unavailable");
    const template = new DOMParser().parseFromString(await response.text(), "text/html");
    const overlay = template.getElementById("bookview");
    for (const link of overlay.querySelectorAll("a[href]")) {
      link.href = new URL(link.getAttribute("href"), url);
    }
    document.body.appendChild(overlay);

    async function loadScript(path) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL(path, siteRoot);
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
    await Promise.all(["data/data.js", "data/recs.js", "data/picks.js"].map(loadScript));
    await loadScript("site.js");
    return window.BP.openBook;
  }

  async function openBook() {
    const b = currentBook;
    if (!b?.key || viewport.hasAttribute("aria-busy")) return;
    viewport.setAttribute("aria-busy", "true");
    try {
      detailsPromise ||= loadBookDetails();
      const showDetails = await detailsPromise;
      const origin = currentBook === b ? centreEl()?.cv.getBoundingClientRect() : null;
      showDetails(b.key, origin);
    } catch {
      location.href = new URL("books.html#book/" + encodeURIComponent(b.key), siteRoot);
    } finally {
      viewport.removeAttribute("aria-busy");
    }
  }

  viewport.addEventListener("click", (e) => {
    if (st.moved) return;
    const hit = e.target.closest(".book");
    if (hit) {
      const c = offsetOf(+hit.dataset.v);
      if (Math.abs(c) < 0.5) openBook();
      else setT(Math.round(st.T + c));
      return;
    }
    const cb = centreEl()?.cv.getBoundingClientRect();
    if (cb && e.clientX >= cb.left && e.clientX <= cb.right && e.clientY >= cb.top && e.clientY <= cb.bottom) openBook();
  });

  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.getElementById("bookview")?.classList.contains("shown")) return;
    const t = e.target;
    if (t instanceof Element && (t.matches("input, select, textarea") || t.isContentEditable)) return;
    if (e.key === "ArrowRight") { e.preventDefault(); setT(Math.round(st.T) + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setT(Math.round(st.T) - 1); }
    else if (e.key === "Enter" && shown.length && !(t instanceof Element && t.closest("a, button"))) {
      e.preventDefault();
      openBook();
    }
  });

  const prevBtn = document.getElementById("shelf-prev");
  const nextBtn = document.getElementById("shelf-next");
  if (prevBtn) prevBtn.addEventListener("click", () => setT(Math.round(st.T) - 1));
  if (nextBtn) nextBtn.addEventListener("click", () => setT(Math.round(st.T) + 1));

  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      measure();
      frame(performance.now(), true);
    }, 100);
  }).observe(viewport);

  render();
  requestAnimationFrame(() => tape.classList.add("ready"));

  const header = viewport.closest(".shelf-band").querySelector(".shelf-inner");
  header.classList.add("shelf-heading");
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "Find a title or author";
  search.setAttribute("aria-label", "Find a title or author on this shelf");
  const filter = document.createElement("select");
  categoryStatus = document.createElement("span");
  categoryStatus.className = "shelf-category";
  const count = document.createElement("span");
  count.setAttribute("role", "status");
  search.className = "shelf-search";
  const backLink = document.querySelector(".back-link");
  if (backLink) {
    const toolbar = document.createElement("div");
    toolbar.className = "shelf-toolbar";
    backLink.before(toolbar);
    toolbar.append(backLink, search);
  } else {
    header.appendChild(search);
  }
  header.append(count, categoryStatus);
  function applyFilters() {
    clearTimeout(snapTimer);
    const query = search.value.trim().toLowerCase();
    shown = allBooks.filter(book => (!filter.value || categoryFor(book) === filter.value) &&
      (!query || [book.title, book.author].some(value => value?.toLowerCase().includes(query))));
    currentBook = null;
    categoryStatus.textContent = "";
    liveEl.textContent = "";
    count.textContent = shown.length + (shown.length === 1 ? " book" : " books");
    if (!shown.length) emptyEl.textContent = "No books match these filters.";
    for (const button of [prevBtn, nextBtn]) if (button) button.disabled = shown.length < 2;
    render();
  }
  search.addEventListener("input", applyFilters);
  matchMedia("(max-width: 767px)").addEventListener("change", ({ matches }) => {
    if (!matches || !search.value) return;
    search.value = "";
    applyFilters();
  });
  import("./data/book-categories.js").then(({ categoryForBook }) => {
    const categoriesByKey = new Map(allBooks.map(book => [book.key, categoryForBook(book)]));
    categoryFor = book => categoriesByKey.get(book.key) || "";
    const categories = [...new Set(allBooks.map(categoryFor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    categoryStatus.textContent = currentBook ? categoryFor(currentBook) : "";
    if (!categories.length) return;
    filter.setAttribute("aria-label", "Filter shelf by category");
    filter.appendChild(new Option("All categories", ""));
    for (const category of categories) filter.appendChild(new Option(category, category));
    filter.addEventListener("change", applyFilters);
    header.appendChild(filter);
  }).catch(error => console.warn("Shelf categories unavailable", error));
})();
