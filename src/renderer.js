'use strict';
/* global cleaner */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  const ICONS = {
    docker: 'M3 13h18c-.5 4-4 7-9 7s-8-3-9-7zM5 13V9h3v4M8 13V9h3v4M11 13V9h3v4M8 9V5h3v4M14 13V9h3v4',
    code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
    apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    system: 'M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3',
    downloads: 'M12 4v11M7 10l5 5 5-5M5 20h14'
  };
  const svg = (name) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', ICONS[name] || ICONS.apps);
    s.appendChild(p);
    return s;
  };

  function fmt(b) {
    if (!b || b <= 0) return '0 MB';
    const gb = b / 1073741824;
    if (gb >= 1) return gb.toFixed(gb >= 10 ? 1 : 2) + ' GB';
    return Math.max(1, Math.round(b / 1048576)) + ' MB';
  }

  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  }

  // ---------- Welcome ----------
  let sys = null;
  async function loadSystem() {
    try {
      sys = await cleaner.system();
      const used = sys.total ? (sys.total - sys.free) / sys.total : 0;
      $('w-free').textContent = sys.total ? `${fmt(sys.free)} free of ${fmt(sys.total)}` : 'Unknown';
      $('w-used').style.width = Math.round(used * 100) + '%';
      const chips = $('w-chips'); chips.textContent = '';
      if (sys.memFreePct != null) { const c = el('span', 'chip'); c.append('Memory free '); c.append(el('b', null, sys.memFreePct + '%')); chips.append(c); }
      if (sys.swapUsed != null) {
        const c = el('span', 'chip' + (sys.swapUsed > 4 * 1073741824 ? ' warn' : ''));
        c.append('Swap '); c.append(el('b', null, fmt(sys.swapUsed))); chips.append(c);
        if (sys.swapUsed > 4 * 1073741824) chips.append(el('span', 'chip', 'Tip: a restart clears swap'));
      }
    } catch { $('w-free').textContent = 'Unknown'; }
  }

  // ---------- Busy (scan / clean) ----------
  const STEPS = ['Docker', 'Developer caches', 'App caches', 'System clutter', 'Downloads'];
  const CIRC = 2 * Math.PI * 52;
  function ring(frac) { $('ring-fg').style.strokeDashoffset = String(CIRC * (1 - Math.max(0, Math.min(1, frac)))); }
  function renderSteps(current, labels) {
    const ul = $('busy-steps'); ul.textContent = '';
    labels.forEach((name, i) => {
      const li = el('li', i < current ? 'done' : i === current ? 'now' : '');
      li.append(el('span', 'dot', i < current ? '✓' : ''), el('span', null, name));
      ul.append(li);
    });
  }

  // ---------- Results ----------
  let data = null; // { items, categories }
  const sel = new Set();

  function itemsOf(cat) { return data.items.filter((i) => i.cat === cat); }
  function selectedBytes(list) { return list.filter((i) => sel.has(i.id)).reduce((a, i) => a + i.bytes, 0); }

  function renderResults() {
    const cats = Object.keys(data.categories).filter((c) => itemsOf(c).length);
    const total = data.items.reduce((a, i) => a + i.bytes, 0);
    $('r-total').textContent = fmt(total);

    // Tiles
    const box = $('r-tiles'); box.textContent = '';
    for (const c of cats) {
      const meta = data.categories[c]; const list = itemsOf(c);
      const n = list.filter((i) => sel.has(i.id)).length;
      const tile = el('div', 'tile' + (n ? '' : ' off'));
      tile.style.setProperty('--c', meta.color);
      tile.tabIndex = 0; tile.setAttribute('role', 'button'); tile.setAttribute('aria-label', 'Review ' + meta.title);

      const cb = el('input', 'check'); cb.type = 'checkbox';
      cb.checked = n === list.length; cb.indeterminate = n > 0 && n < list.length;
      cb.setAttribute('aria-label', 'Select all ' + meta.title);
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => { list.forEach((i) => cb.checked ? sel.add(i.id) : sel.delete(i.id)); renderResults(); });

      const top = el('div', 'tile-top');
      const ic = el('div', 'cat-icon'); ic.append(svg(meta.icon));
      top.append(ic, el('h3', null, meta.title));
      const size = el('div', 'tile-size', fmt(list.reduce((a, i) => a + i.bytes, 0)));
      const foot = el('div', 'tile-foot');
      foot.append(el('span', 'muted', `${n} of ${list.length} selected`), el('span', 'link', 'Review →'));
      tile.append(cb, top, size, el('div', 'tile-blurb', meta.blurb), foot);
      const open = () => openDrawer(c);
      tile.addEventListener('click', open);
      tile.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      box.append(tile);
    }

    // Selection bar (colored by category, proportional to all found)
    const bar = $('r-bar'); bar.textContent = '';
    for (const c of cats) {
      const b = selectedBytes(itemsOf(c));
      if (!b || !total) continue;
      const seg = el('i'); seg.style.width = (b / total * 100) + '%'; seg.style.background = data.categories[c].color; seg.title = data.categories[c].title + ': ' + fmt(b);
      bar.append(seg);
    }

    const chosen = selectedBytes(data.items);
    $('r-selected').textContent = fmt(chosen);
    $('btn-clean').disabled = sel.size === 0;
    $('btn-clean').textContent = sel.size ? `Clean Up ${fmt(chosen)}` : 'Clean Up';
    $('r-note').textContent = data.docker ? '' : 'Docker is not running, so Docker wasn’t checked. Start Docker Desktop and scan again to include it.';
    if (!drawerCat) return;
    renderDrawer();
  }

  // ---------- Drawer ----------
  let drawerCat = null;
  function openDrawer(cat) { drawerCat = cat; $('drawer').hidden = false; $('scrim').hidden = false; renderDrawer(); $('dr-close').focus(); }
  function closeDrawer() { drawerCat = null; $('drawer').hidden = true; $('scrim').hidden = true; }
  function renderDrawer() {
    const meta = data.categories[drawerCat]; const list = itemsOf(drawerCat);
    const ic = $('dr-icon'); ic.textContent = ''; ic.style.setProperty('--c', meta.color); ic.append(svg(meta.icon));
    $('dr-title').textContent = meta.title;
    $('dr-sub').textContent = `${fmt(selectedBytes(list))} selected of ${fmt(list.reduce((a, i) => a + i.bytes, 0))}`;
    const ul = $('dr-items'); ul.textContent = '';
    for (const it of list.slice().sort((a, b) => b.bytes - a.bytes)) {
      const li = el('li');
      const cb = el('input', 'check'); cb.type = 'checkbox'; cb.checked = sel.has(it.id); cb.setAttribute('aria-label', it.title);
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => { cb.checked ? sel.add(it.id) : sel.delete(it.id); renderResults(); });
      li.addEventListener('click', () => { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); });
      const body = el('div', 'grow');
      const t = el('div', 't', it.title);
      t.append(el('span', 'tag ' + (it.rec ? 'rec' : 'opt'), it.rec ? 'Recommended' : 'Optional'));
      body.append(t, el('div', 'd', it.desc));
      li.append(cb, body, el('div', 'sz', fmt(it.bytes)));
      ul.append(li);
    }
  }
  const setMany = (pred) => { itemsOf(drawerCat).forEach((i) => pred(i) ? sel.add(i.id) : sel.delete(i.id)); renderResults(); };

  // ---------- Confirm ----------
  function isTrashMove(it) { return it.cat === 'downloads' || it.id === 'ios-backups'; }
  function openConfirm() {
    const chosen = data.items.filter((i) => sel.has(i.id));
    const del = chosen.filter((i) => !isTrashMove(i));
    const mv = chosen.filter(isTrashMove);
    $('cf-size').textContent = fmt(chosen.reduce((a, i) => a + i.bytes, 0));
    const ul = $('cf-list'); ul.textContent = '';
    const row = (label, val) => { const li = el('li'); li.append(el('span', null, label), el('b', null, val)); ul.append(li); };
    if (del.length) row(`Permanently remove ${del.length} item${del.length > 1 ? 's' : ''}`, fmt(del.reduce((a, i) => a + i.bytes, 0)));
    if (mv.length) row(`Move ${mv.length} item${mv.length > 1 ? 's' : ''} to the Trash`, fmt(mv.reduce((a, i) => a + i.bytes, 0)));
    const warns = [];
    if (sel.has('trash')) warns.push('The Trash will be emptied last, so anything moved there now is deleted too.');
    if (sel.has('chrome')) warns.push('Quit Google Chrome first for a complete clean.');
    warns.push('Caches rebuild automatically, so some apps may start a little slower the first time.');
    $('cf-warn').textContent = warns.join(' ');
    $('confirm').hidden = false; $('cf-cancel').focus();
  }

  // ---------- Flow ----------
  let busy = false;
  async function scan() {
    if (busy) return; busy = true;
    show('s-busy');
    $('busy-title').textContent = 'Scanning your Mac…'; $('busy-small').textContent = 'found so far';
    $('busy-big').textContent = '0 MB'; $('busy-label').textContent = 'Starting'; ring(0); renderSteps(0, STEPS);
    const off = cleaner.onProgress((p) => {
      if (p.phase !== 'scan') return;
      $('busy-label').textContent = p.label;
      $('busy-big').textContent = fmt(p.found);
      ring(p.step / p.total);
      renderSteps(p.label === 'Done' ? STEPS.length : p.step - 1, STEPS);
    });
    try {
      data = await cleaner.scan();
      sel.clear(); data.items.forEach((i) => { if (i.rec) sel.add(i.id); });
      if (!data.items.length) { show('s-done'); renderNothing(); return; }
      show('s-results'); renderResults();
    } catch (e) {
      show('s-welcome'); $('w-free').textContent = 'Scan failed: ' + ((e && e.message) || e);
    } finally { off(); busy = false; }
  }

  async function clean() {
    if (busy) return; busy = true;
    $('confirm').hidden = true; closeDrawer();
    const ids = [...sel];
    const titles = new Map(data.items.map((i) => [i.id, i.title]));
    show('s-busy');
    $('busy-title').textContent = 'Cleaning up…'; $('busy-small').textContent = 'items';
    $('busy-big').textContent = `0 / ${ids.length}`; ring(0); $('busy-steps').textContent = '';
    const off = cleaner.onProgress((p) => {
      if (p.phase !== 'clean') return;
      $('busy-label').textContent = titles.get(p.id) || 'Working';
      $('busy-big').textContent = `${p.index + 1} / ${p.total}`;
      ring(p.index / p.total);
    });
    try {
      const r = await cleaner.clean(ids);
      ring(1);
      renderDone(r, titles);
    } catch (e) {
      renderDone({ results: [{ id: '-', ok: false, detail: String((e && e.message) || e) }], before: 0, after: 0, total: 0 }, titles);
    } finally { off(); busy = false; }
  }

  function renderDone(r, titles) {
    const freed = Math.max(0, r.after - r.before);
    const failed = r.results.filter((x) => !x.ok);
    $('d-title').textContent = failed.length ? 'Mostly clean' : 'All clean';
    $('d-sub').textContent = freed ? `You freed ${fmt(freed)}. Docker space can take a moment to show up.` : 'Done. Docker space can take a moment to show up.';
    $('d-free').textContent = r.total ? `${fmt(r.before)} → ${fmt(r.after)}` : '';
    $('d-used').style.width = r.total ? Math.round((r.total - r.after) / r.total * 100) + '%' : '0';
    const ul = $('d-report'); ul.textContent = '';
    for (const x of r.results.slice().sort((a, b) => (a.ok ? 1 : 0) - (b.ok ? 1 : 0))) {
      const li = el('li');
      li.append(el('span', x.ok ? 'ok' : 'bad', x.ok ? '✓' : '!'));
      const body = el('span'); body.append(titles.get(x.id) || x.id);
      if (!x.ok && x.detail) body.append(el('span', 'why', x.detail));
      li.append(body); ul.append(li);
    }
    const needsFda = failed.some((x) => /not permitted|permission denied/i.test(x.detail || ''));
    $('btn-fda').classList.toggle('hidden', !needsFda);
    show('s-done');
    loadSystem();
  }

  function renderNothing() {
    $('d-title').textContent = 'Already tidy';
    $('d-sub').textContent = 'Nothing worth cleaning was found right now.';
    $('d-free').textContent = sys && sys.total ? fmt(sys.free) + ' free' : '';
    $('d-used').style.width = sys && sys.total ? Math.round((sys.total - sys.free) / sys.total * 100) + '%' : '0';
    $('d-report').textContent = ''; $('btn-fda').classList.add('hidden');
  }

  // ---------- Wiring ----------
  $('btn-scan').addEventListener('click', scan);
  $('btn-over').addEventListener('click', () => { data = null; sel.clear(); show('s-welcome'); loadSystem(); });
  $('btn-clean').addEventListener('click', () => { if (sel.size) openConfirm(); });
  $('cf-cancel').addEventListener('click', () => { $('confirm').hidden = true; });
  $('cf-ok').addEventListener('click', clean);
  $('btn-done').addEventListener('click', () => show('s-welcome'));
  $('btn-fda').addEventListener('click', () => cleaner.openFullDiskAccess());
  $('dr-close').addEventListener('click', closeDrawer);
  $('scrim').addEventListener('click', closeDrawer);
  $('dr-all').addEventListener('click', () => setMany(() => true));
  $('dr-none').addEventListener('click', () => setMany(() => false));
  $('dr-rec').addEventListener('click', () => setMany((i) => i.rec));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('confirm').hidden) $('confirm').hidden = true; else if (!$('drawer').hidden) closeDrawer();
  });

  loadSystem();
})();
