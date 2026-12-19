/* Money Tracker — screens and actions. */
(function () {
  'use strict';
  const M = window.Model;
  let S = null; // the whole app state, kept in memory and saved to IndexedDB on every change
  let L = null; // name lookups, rebuilt after each change

  const view = document.getElementById('view');
  const sheetEl = document.getElementById('sheet');
  const toastEl = document.getElementById('toast');

  // ---------- helpers ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0);
  const fmt = M.fmt;
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function parseISO(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
  function fmtDate(iso, withDay = true) {
    if (!iso) return '';
    const d = parseISO(iso), t = M.today();
    if (iso === t) return 'Today';
    if (iso === M.addDays(t, -1)) return 'Yesterday';
    const yr = d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '';
    return (withDay ? DAYS[d.getDay()] + ' ' : '') + d.getDate() + ' ' + MONTHS[d.getMonth()] + yr;
  }
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
  const cls = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

  // ---------- accounts ----------
  function accountsOrdered(withArchived) {
    const out = [];
    for (const a of S.accounts.filter((x) => !x.parentId).sort(byOrder)) {
      if (!withArchived && a.archived) continue;
      out.push(a);
      S.accounts.filter((c) => c.parentId === a.id && (withArchived || !c.archived)).sort(byOrder).forEach((c) => out.push(c));
    }
    return out;
  }
  const hasChildren = (id) => S.accounts.some((c) => c.parentId === id && !c.archived);
  /** Accounts money can actually go in or out of (Zanaco itself is a group; its pots are pickable). */
  const pickable = () => accountsOrdered(false).filter((a) => !hasChildren(a.id));
  const personalWallet = () => S.wallets.find((w) => w.type === 'personal');
  const currentWallet = () => L.W[S.settings.currentWalletId] || personalWallet();
  const walletsOrdered = () => S.wallets.slice().sort(byOrder);
  const pendingSplits = () => S.splits.filter((s) => M.pendingLines(s).length).sort((a, b) => (b.date + b.createdAt > a.date + a.createdAt ? 1 : -1));
  const accountUsed = (id) => S.txns.some((t) => t.accountId === id || t.toAccountId === id) || S.splits.some((s) => s.fromAccountId === id || s.lines.some((l) => l.toAccountId === id));

  // ---------- saving ----------
  /** Save records to the phone, then update memory. ops: [{store, put}|{store, del}], store 'settings' for settings. */
  async function commit(ops) {
    const dbOps = ops.map((o) => (o.store === 'settings' ? { store: 'meta', put: o.put } : o));
    try {
      await DB.batch(dbOps);
    } catch (e) {
      toast('Could not save: ' + (e && e.message ? e.message : e));
      throw e;
    }
    for (const o of ops) {
      if (o.store === 'settings') { S.settings = o.put; continue; }
      const list = S[o.store];
      if (o.del != null) { const i = list.findIndex((x) => x.id === o.del); if (i >= 0) list.splice(i, 1); }
      else { const i = list.findIndex((x) => x.id === o.put.id); if (i >= 0) list[i] = o.put; else list.push(o.put); }
    }
    L = M.lookup(S);
    updateBadge();
  }
  const settingsOp = (patch) => ({ store: 'settings', put: Object.assign({}, S.settings, patch) });

  // ---------- money-in celebration ----------
  // A shiny rainbow line travels slowly round the edge of the screen with a bright tip, then
  // "Let's go!" comes up on frosted glass. Taps go straight through; a tap anywhere ends it early.
  const CHEERS_BUSINESS = [
    'Another client paid. Book the next one.',
    '{w} is growing. Keep shooting.',
    'Money in for {w}. Keep it coming.',
    'That\'s the work paying off. Go get the next one.',
    'One more for {w}. Keep building.',
  ];
  const CHEERS_PERSONAL = ['Money in. Nice one.', 'Your pot is growing. Keep it up.'];
  const DRAW_MS = 3600;   // time for the line to go all the way round
  const SHOW_MS = 7000;   // how long the whole thing stays
  let cheerTimer = null, cheerTurn = 0;

  /** Read the phone's safe areas (status bar, notch, home bar) in CSS pixels. */
  function safeAreas() {
    const p = document.createElement('div');
    p.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
    document.body.appendChild(p);
    const cs = getComputedStyle(p), out = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
    p.remove();
    return out;
  }

  /**
   * The shape of the screen edge. On an iPhone 11 (or XR) opened from the home screen, the app is
   * drawn right up to the glass, so the line follows the real rounded corners and dips round the
   * notch. Elsewhere it is a rounded rectangle just inside the edge.
   */
  function screenShape(w, h) {
    const safe = safeAreas();
    const iphone11 = /iPhone/.test(navigator.userAgent) && Math.min(screen.width, screen.height) === 414 && Math.max(screen.width, screen.height) === 896;
    const underStatusBar = safe.top >= 40 && h >= screen.height - 2; // full screen, notch is ours
    const shape = { radius: safe.bottom > 0 ? 40 : 24, notch: null };
    if (iphone11) shape.radius = 41.5; // iPhone 11 screen corner radius in points
    if (iphone11 && underStatusBar && w < h) shape.notch = { width: 230, height: 32, outer: 7, inner: 20 };
    return shape;
  }

  function edgePath(w, h, shape, inset) {
    const i = inset, x0 = i, y0 = i, x1 = w - i, y1 = h - i;
    const R = Math.max(4, shape.radius - i), cx = w / 2;
    let d = 'M' + cx + ' ' + y1 + ' L' + (x0 + R) + ' ' + y1 + ' A' + R + ' ' + R + ' 0 0 1 ' + x0 + ' ' + (y1 - R) +
      ' L' + x0 + ' ' + (y0 + R) + ' A' + R + ' ' + R + ' 0 0 1 ' + (x0 + R) + ' ' + y0;
    const n = shape.notch;
    if (n) {
      const nL = (w - n.width) / 2 - i, nR = (w + n.width) / 2 + i, nB = n.height + i, a = n.outer, b = n.inner;
      d += ' L' + (nL - a) + ' ' + y0 + ' A' + a + ' ' + a + ' 0 0 1 ' + nL + ' ' + (y0 + a) +
        ' L' + nL + ' ' + (nB - b) + ' A' + b + ' ' + b + ' 0 0 0 ' + (nL + b) + ' ' + nB +
        ' L' + (nR - b) + ' ' + nB + ' A' + b + ' ' + b + ' 0 0 0 ' + nR + ' ' + (nB - b) +
        ' L' + nR + ' ' + (y0 + a) + ' A' + a + ' ' + a + ' 0 0 1 ' + (nR + a) + ' ' + y0;
    }
    d += ' L' + (x1 - R) + ' ' + y0 + ' A' + R + ' ' + R + ' 0 0 1 ' + x1 + ' ' + (y0 + R) +
      ' L' + x1 + ' ' + (y1 - R) + ' A' + R + ' ' + R + ' 0 0 1 ' + (x1 - R) + ' ' + y1 + ' Z';
    return d;
  }

  function celebrate(amount, wallet) {
    const old = document.getElementById('cheer');
    if (old) old.remove();
    clearTimeout(cheerTimer);
    const biz = wallet && wallet.type === 'business';
    const list = biz ? CHEERS_BUSINESS : CHEERS_PERSONAL;
    const line = list[cheerTurn++ % list.length].replace(/\{w\}/g, wallet ? wallet.name : '');
    const w = window.innerWidth, h = window.innerHeight;
    const d = edgePath(w, h, screenShape(w, h), 1);

    const el = document.createElement('div');
    el.id = 'cheer';
    el.className = 'cheer';
    el.style.setProperty('--draw', DRAW_MS + 'ms');
    // The canvas sits above the glass card, so the card never has to re-blur a moving line.
    el.innerHTML =
      '<div class="cheer-dim"></div>' +
      '<div class="cheer-card" role="status"><div class="cheer-amt">+' + fmt(amount) + '</div><div class="cheer-title">Let\'s go!</div><div class="cheer-line-text">' + esc(line) + '</div></div>' +
      '<canvas class="cheer-edge" aria-hidden="true"></canvas>';
    document.body.appendChild(el);

    // The line is drawn on a canvas, a little more each frame. Phones do this far faster than
    // animating an SVG line, so it holds 60 frames a second.
    const cv = el.querySelector('canvas');
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.lineJoin = 'round';
    const path = new Path2D(d);
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden';
    probe.innerHTML = '<path d="' + d + '"/>';
    document.body.appendChild(probe);
    const L = probe.firstChild.getTotalLength();
    probe.remove();
    const colours = ['#FF3B6B', '#FF9F1C', '#FFE74C', '#3DDC84', '#2EC5FF', '#7B61FF', '#FF4FD8', '#FF3B6B'];
    // A conic rainbow runs its colours round the screen; older phones get a diagonal one.
    const grad = ctx.createConicGradient ? ctx.createConicGradient(Math.PI / 2, w / 2, h / 2) : ctx.createLinearGradient(0, 0, w, h);
    colours.forEach((c, k) => grad.addColorStop(k / (colours.length - 1), c));
    const LINE = 1.5 / dpr;  // 1.5 screen pixels: as thin as stays visible
    const TIPW = 2.2 / dpr, TIP = 26;
    const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    let t0 = null;
    const frame = (now) => {
      if (!el.isConnected) return;
      if (t0 === null) t0 = now;
      const p = Math.min(1, (now - t0) / DRAW_MS);
      const len = L * ease(p);
      ctx.clearRect(0, 0, w, h);
      ctx.lineCap = 'butt';
      ctx.lineWidth = LINE;
      ctx.strokeStyle = grad;
      ctx.setLineDash([len, L + 2]);
      ctx.stroke(path);
      if (p < 1) {
        const tl = Math.min(TIP, len);
        ctx.lineCap = 'round';
        ctx.lineWidth = TIPW;
        ctx.strokeStyle = '#FFFFFF';
        ctx.setLineDash([0, Math.max(0, len - tl), tl, L + 2]);
        ctx.stroke(path);
        requestAnimationFrame(frame);
      }
    };

    // Start a moment later, once the new screen has finished drawing, so the first frames are clean.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
      el.classList.add('go');
      requestAnimationFrame(frame);
    }, 120)));

    if (navigator.vibrate) { try { navigator.vibrate([20, 60, 30]); } catch (e) { /* not allowed */ } }
    const end = () => {
      clearTimeout(cheerTimer);
      document.removeEventListener('pointerdown', end, true);
      el.classList.add('out');
      setTimeout(() => el.remove(), 700);
    };
    setTimeout(() => document.addEventListener('pointerdown', end, true), 400);
    cheerTimer = setTimeout(end, SHOW_MS);
  }

  // ---------- toast ----------
  let toastTimer = null;
  function toast(msg, opt) {
    clearTimeout(toastTimer);
    toastEl.innerHTML = '<span>' + esc(msg) + '</span>' + (opt && opt.undo ? '<button type="button">Undo</button>' : '');
    toastEl.hidden = false;
    if (opt && opt.undo) toastEl.querySelector('button').onclick = () => { toastEl.hidden = true; opt.undo(); };
    toastTimer = setTimeout(() => (toastEl.hidden = true), opt && opt.undo ? 6000 : 2800);
  }

  // ---------- sheet (bottom panel) with phone back-button support ----------
  let sheetOpen = false, popWaiter = null;
  function openSheet(html) {
    toastEl.hidden = true; // a "Saved" message must not sit on top of the sheet
    sheetEl.innerHTML = '<div class="sheet-body' + (sheetOpen ? '' : ' opening') + '" role="dialog" aria-modal="true">' + html + '</div>';
    sheetEl.hidden = false;
    document.body.style.overflow = 'hidden';
    if (!sheetOpen) { history.pushState({ sheet: true }, ''); sheetOpen = true; }
    sheetEl.onclick = (e) => { if (e.target === sheetEl) closeSheet(); };
    const x = sheetEl.querySelector('.x');
    if (x) x.onclick = () => closeSheet();
    return sheetEl.querySelector('.sheet-body');
  }
  function closeSheet(fromPop) {
    if (!sheetOpen) return Promise.resolve();
    sheetOpen = false;
    sheetEl.hidden = true;
    sheetEl.innerHTML = '';
    document.body.style.overflow = '';
    if (!fromPop && history.state && history.state.sheet) return new Promise((r) => { popWaiter = r; history.back(); });
    return Promise.resolve();
  }
  window.addEventListener('popstate', () => {
    if (popWaiter) { const r = popWaiter; popWaiter = null; r(); return; }
    if (sheetOpen) closeSheet(true);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetOpen) closeSheet(); });

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  // ---------- routing ----------
  function route() {
    const raw = location.hash.slice(1) || '/home';
    const [path, qs] = raw.split('?');
    const parts = path.split('/').filter(Boolean);
    return { parts, name: parts[0] || 'home', q: Object.fromEntries(new URLSearchParams(qs || '')) };
  }
  function setTitle(text, color) {
    document.getElementById('title').innerHTML = '<span class="dot" style="background:' + esc(color || '#1D5FD1') + '"></span>' + esc(text);
  }
  function render() {
    if (!S) return;
    const r = route();
    openRow = null; drag = null; // the screen is redrawn, so no row stays swiped open
    if (!(r.name === 'settings' && r.parts[1] === 'wallet')) WD = null; // drop unsaved wallet edits when leaving
    const tab ={ split: 'moves', moves: 'moves', history: 'history', review: 'review', settings: 'settings' }[r.name] || 'home';
    document.querySelectorAll('.tabs a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    renderWalletChips(r.name === 'home');
    const fn = { home: viewHome, moves: viewMoves, split: viewSplit, history: viewHistory, review: viewReview, settings: viewSettings }[r.name] || viewHome;
    fn(r);
  }
  window.addEventListener('hashchange', () => { if (sheetOpen) closeSheet(true); render(); window.scrollTo(0, 0); });

  function renderWalletChips(show) {
    const nav = document.getElementById('wallets');
    nav.hidden = !show;
    if (!show) return;
    const cur = currentWallet();
    nav.innerHTML = walletsOrdered().map((w) =>
      '<button class="chip" type="button" data-wallet="' + w.id + '" aria-pressed="' + (w.id === cur.id) + '"><span class="sw" style="background:' + esc(w.color) + '"></span>' + esc(w.name) + '</button>'
    ).join('') + '<a class="chip add" href="#/settings/wallet/new">+ Business</a>';
    nav.querySelectorAll('[data-wallet]').forEach((b) => (b.onclick = async () => { await commit([settingsOp({ currentWalletId: b.dataset.wallet })]); render(); }));
  }

  function updateBadge() {
    const n = M.pendingCount(S.splits);
    const b = document.getElementById('badge');
    b.hidden = !n; b.textContent = n;
  }

  // ---------- shared pieces ----------
  function txnRow(t, ctxWallet, showDate) {
    const eff = ctxWallet ? M.walletEffect(t, ctxWallet) : (t.type === 'in' ? t.amount : t.type === 'out' ? -t.amount : 0);
    const [ic, sym] = t.type === 'in' ? ['in', '+'] : t.type === 'out' ? ['out', '−'] : ['tr', '⇄'];
    const cat = L.category(t.categoryId) || (t.type === 'transfer' ? 'Transfer' : 'Uncategorised');
    const title = t.client ? cat + ' · ' + t.client : cat;
    const acct = t.type === 'transfer' ? L.account(t.accountId) + ' → ' + L.account(t.toAccountId) : L.account(t.accountId);
    const sub = [showDate ? fmtDate(t.date) : '', !ctxWallet && S.wallets.length > 1 ? L.wallet(t.walletId) : '', acct, t.note].filter(Boolean).join(' · ');
    // green for money in, navy with "−" for spending, grey for moves between my own accounts
    const amt = eff ? '<span class="amt money ' + (eff > 0 ? 'pos' : 'spend') + '">' + signed(eff) + '</span>' : '<span class="amt money tr-amt">' + fmt(t.amount) + '</span>';
    return '<li class="swipe"><button class="swipe-del" type="button" data-del="' + t.id + '" tabindex="-1">Delete</button><button class="item" type="button" data-txn="' + t.id + '"><span class="ic ' + ic + '">' + sym + '</span><span class="main"><div class="t1">' + esc(title) + '</div><div class="t2">' + esc(sub) + '</div></span>' + amt + '</button></li>';
  }
  const HINT = '<p class="hint">Tap a transaction to change it. Swipe it left to delete.</p>';
  const sortTxns = (list) => list.sort((a, b) => (a.date === b.date ? (b.createdAt || 0) - (a.createdAt || 0) : a.date < b.date ? 1 : -1));

  function accountsCard(bal, title) {
    const rows = accountsOrdered(false).map((a) =>
      '<a class="acct' + (a.parentId ? ' pot' : '') + '" href="#/history?account=' + a.id + '" style="text-decoration:none;color:inherit"><div><div class="n">' + esc(a.name) + '</div>' + (a.note ? '<div class="s">' + esc(a.note) + '</div>' : '') + '</div><div class="b money ' + (bal[a.id] < 0 ? 'neg' : '') + '">' + fmt(bal[a.id]) + '</div></a>'
    ).join('');
    const total = accountsOrdered(false).filter((a) => !a.parentId).reduce((s, a) => s + (bal[a.id] || 0), 0);
    return '<section class="card"><h2>' + esc(title || 'My accounts') + ' <small>Total ' + fmt(total) + '</small></h2>' + rows + '</section>';
  }

  function hbars(entries, total, limit) {
    if (!entries.length) return '<p class="empty">No spending yet.</p>';
    const max = entries[0][1] || 1;
    return entries.slice(0, limit || 6).map(([id, v]) =>
      '<div class="hbar"><div class="row"><span>' + esc(L.category(id) || 'Other') + '</span><span class="money"><b>' + fmt(v) + '</b>' + (total ? ' <span class="muted small">' + Math.round((v / total) * 100) + '%</span>' : '') + '</span></div><div class="bar"><i style="width:' + Math.max(2, (v / max) * 100) + '%"></i></div></div>'
    ).join('');
  }

  // ---------- HOME ----------
  function viewHome() {
    const w = currentWallet();
    setTitle(w.name, w.color);
    const t = M.today(), ms = t.slice(0, 8) + '01';
    const sum = M.walletSummary(S, w.id, ms, t);
    const bal = M.balances(S);
    let html = '';

    if (!S.txns.length && S.accounts.every((a) => !a.opening)) {
      html += '<section class="card"><h2>Welcome</h2><p class="small muted" style="margin:0 0 12px">Start by entering how much is in each account today. Then tap the blue + to record money in or out.</p><a class="btn primary block" href="#/settings/accounts">Enter starting balances</a></section>';
    }

    const pend = pendingSplits();
    if (pend.length) {
      const left = pend.reduce((s, sp) => s + M.pendingLines(sp).reduce((a, l) => a + l.amount, 0), 0);
      const n = M.pendingCount(S.splits);
      html += '<a class="banner" href="' + (pend.length === 1 ? '#/split/' + pend[0].id : '#/moves') + '"><div><b>' + fmt(left) + ' still to move</b><div class="small">' + n + ' transfer' + (n > 1 ? 's' : '') + ' not done yet</div></div><span class="go">›</span></a>';
    }

    html += '<section class="card navy"><div class="row"><b>' + esc(w.name) + '</b><span class="muted small">' + MONTHS_LONG[new Date().getMonth()] + ' so far</span></div>' +
      '<div class="grid3" style="margin-top:12px">' + stat('Money in', sum.in, 'pos') + stat('Money out', sum.out, 'spend') + stat('Net', sum.net, cls(sum.net), true) + '</div>' +
      (w.type === 'business' ? '<div class="small muted" style="margin-top:10px">Paid you ' + fmt(sum.paidOwner) + ' this month</div>' : '') + '</section>';

    if (w.type === 'personal') html += goalCard(bal);

    html += accountsCard(bal);

    const recent = sortTxns(S.txns.filter((x) => M.inWallet(x, w.id))).slice(0, 8);
    html += '<section class="card"><h2>Recent <small><a href="#/history?wallet=' + w.id + '">See all</a></small></h2>' +
      (recent.length ? '<ul class="list">' + recent.map((x) => txnRow(x, w.id, true)).join('') + '</ul>' + HINT : '<p class="empty">Nothing recorded in ' + esc(w.name) + ' yet.<br>Tap the blue + to add one.</p>') + '</section>';

    if (w.type === 'personal') {
      html += '<section class="card"><h2>Spending this month <small>' + fmt(sum.out) + '</small></h2>' + hbars(sum.top, sum.out, 6) + '</section>';
    }

    const lb = S.settings.lastBackup;
    if (S.txns.length >= 5 && (!lb || Date.now() - lb > 30 * 864e5)) {
      html += '<section class="card"><div class="row"><div class="small"><b>Back up your data</b><div class="muted">' + (lb ? 'Last backup ' + fmtDate(M.isoDate(new Date(lb)), false) : 'No backup yet') + '. Keep a copy off this phone.</div></div><a class="btn sm" href="#/settings/data">Back up</a></div></section>';
    }
    view.innerHTML = html;
  }
  function stat(label, v, c, sign) {
    return '<div class="stat"><div class="lbl">' + label + '</div><div class="val money ' + (c || '') + '">' + (sign ? signed(v) : fmt(v)) + '</div></div>';
  }
  function goalCard(bal) {
    const g = M.goalProgress(S, bal);
    if (!g.target) return '<section class="card"><h2>Emergency fund</h2><p class="small muted" style="margin:0 0 10px">Set a target and choose the account that holds it to see your progress.</p><a class="btn block" href="#/settings/goal">Set a goal</a></section>';
    const left = Math.max(0, g.target - g.saved);
    return '<section class="card"><h2>Emergency fund <small><a href="#/settings/goal">Edit</a></small></h2>' +
      '<div class="row" style="margin-bottom:8px"><span class="money" style="font-size:20px;font-weight:800">' + fmt(g.saved) + '</span><span class="muted small">of ' + fmt(g.target) + '</span></div>' +
      '<div class="bar"><i style="width:' + (g.ratio * 100).toFixed(1) + '%"></i></div>' +
      '<div class="small muted" style="margin-top:8px">' + (left ? fmt(left) + ' to go · ' : 'Goal reached · ') + Math.round(g.ratio * 100) + '% · in ' + esc(L.account(g.accountId) || 'no account chosen') + '</div></section>';
  }

  view.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.preventDefault();
      const id = del.dataset.del;
      if (confirmDelete(id)) deleteTxn(id); else closeSwipe();
      return;
    }
    const b = e.target.closest('[data-txn]');
    if (!b) { closeSwipe(); return; }
    if (swipedAt && Date.now() - swipedAt < 400) return; // the tap that ended a swipe
    if (openRow && openRow.isConnected) { closeSwipe(); return; } // first tap just closes an open row
    openRow = null;
    openTxnSheet({ txnId: b.dataset.txn });
  });

  /** Ask first only when deleting also undoes split moves. A plain delete has Undo instead. */
  function confirmDelete(id) {
    const t = S.txns.find((x) => x.id === id);
    if (!t) return false;
    if (t.splitId) return confirm('Remove this transfer and mark that part of the split as not moved?');
    const split = S.splits.find((s) => s.txnId === id);
    const moved = split ? split.lines.filter((l) => l.txnId).length : 0;
    if (moved) return confirm('This also removes its split and the ' + moved + ' transfer' + (moved > 1 ? 's' : '') + ' you ticked. Delete?');
    return true;
  }

  // ---------- swipe a transaction left to show Delete ----------
  const SWIPE_W = 92;
  let openRow = null, swipedAt = 0, drag = null;
  function closeSwipe() {
    if (!openRow) return;
    openRow.style.transform = '';
    openRow.classList.remove('swiped');
    openRow = null;
  }
  view.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.item[data-txn]');
    if (!row || e.button > 0) return;
    if (openRow && openRow !== row) closeSwipe();
    drag = { row, x: e.clientX, y: e.clientY, base: row === openRow ? -SWIPE_W : 0, dx: 0, on: false };
  });
  view.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } // scrolling
      if (Math.abs(dx) < 10) return;
      drag.on = true;
      drag.row.classList.add('dragging');
      try { drag.row.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    drag.dx = dx;
    const x = Math.max(-SWIPE_W - 30, Math.min(0, drag.base + dx));
    drag.row.style.transform = 'translateX(' + x + 'px)';
  });
  function endDrag() {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.on) return;
    d.row.classList.remove('dragging');
    swipedAt = Date.now();
    if (d.base + d.dx < -SWIPE_W / 2) {
      d.row.style.transform = 'translateX(' + -SWIPE_W + 'px)';
      d.row.classList.add('swiped');
      openRow = d.row;
    } else {
      d.row.style.transform = '';
      d.row.classList.remove('swiped');
      if (openRow === d.row) openRow = null;
    }
  }
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);

  // ---------- ADD / EDIT TRANSACTION ----------
  function defaultsFor(walletId, type) {
    const w = L.W[walletId];
    const last = (S.settings.last || {})[walletId + ':' + type] || {};
    const ok = (id) => id && pickable().some((a) => a.id === id);
    const first = pickable()[0] && pickable()[0].id;
    let accountId = last.accountId, toAccountId = last.toAccountId, categoryId = last.categoryId;
    if (!ok(accountId)) {
      if (w.type === 'business' && type !== 'out') accountId = w.incomeAccountId;
      else if (w.type === 'business') { const ops = (w.rules || []).filter((r) => !r.toPersonal).sort((a, b) => b.bp - a.bp)[0]; accountId = ops && ops.toAccountId; }
      else { const biz = S.wallets.find((x) => x.type === 'business' && x.rules); const sal = biz && biz.rules.find((r) => r.toPersonal); accountId = sal && sal.toAccountId; }
      if (!ok(accountId)) accountId = first;
    }
    if (type === 'transfer' && (!ok(toAccountId) || toAccountId === accountId)) toAccountId = (pickable().find((a) => a.id !== accountId) || {}).id;
    const catOk = (id) => L.C[id] && (L.C[id].kind === type || (type === 'transfer' && L.C[id].kind === 'transfer'));
    if (!catOk(categoryId)) categoryId = type === 'in' ? (w.type === 'business' ? 'c_client' : 'c_other_in') : type === 'transfer' ? 'c_transfer' : null;
    if (!catOk(categoryId)) categoryId = null;
    return { accountId, toAccountId: type === 'transfer' ? toAccountId : null, categoryId };
  }

  function rulesFromWallet(w) { return clone((w && w.rules) || []); }
  function splitApplies(f) {
    const w = L.W[f.walletId];
    return w && w.type === 'business' && f.type === 'in' && (w.splitCategoryIds || []).includes(f.categoryId) && M.rulesValid(w.rules || []);
  }

  function openTxnSheet(opts = {}) {
    const editing = opts.txnId ? S.txns.find((x) => x.id === opts.txnId) : null;
    if (opts.txnId && !editing) return;
    const split = editing ? S.splits.find((s) => s.txnId === editing.id) : null;
    const moved = split ? split.lines.filter((l) => l.txnId).length : 0;
    const lineTx = !!(editing && editing.splitId);
    const lock = moved > 0 || lineTx;

    let f;
    if (editing) {
      f = { walletId: editing.walletId, type: editing.type, amountStr: M.plain(editing.amount).replace(/\.00$/, ''), accountId: editing.accountId, toAccountId: editing.toAccountId, categoryId: editing.categoryId, date: editing.date, client: editing.client || '', note: editing.note || '' };
      f.splitOn = !!split;
      f.rules = split ? split.lines.map((l) => ({ id: l.id, label: l.label, bp: l.bp, toAccountId: l.toAccountId, toPersonal: l.toPersonal })) : rulesFromWallet(L.W[f.walletId]);
    } else {
      const walletId = opts.walletId || currentWallet().id;
      const type = opts.type || (L.W[walletId].type === 'business' ? 'in' : 'out');
      f = Object.assign({ walletId, type, amountStr: '', date: M.today(), client: '', note: '', splitOn: true }, defaultsFor(walletId, type));
      f.rules = rulesFromWallet(L.W[walletId]);
    }
    f.editRules = false;
    let error = '';

    const draw = (focusAmount) => {
      const w = L.W[f.walletId];
      const accts = pickable();
      // keep a hidden/archived account visible when editing an old record that used it
      const withCur = (id) => (id && !accts.some((a) => a.id === id) && L.A[id] ? [L.A[id]].concat(accts) : accts);
      const cats = S.categories.filter((c) => c.kind === f.type || (f.type === 'transfer' && c.kind === 'transfer')).sort(byOrder);
      const dis = lock ? ' disabled' : '';
      const applies = splitApplies(f);
      const acctChips = (field, list) => '<div class="chips wrap">' + list.map((a) =>
        '<button type="button" class="chip" data-' + field + '="' + a.id + '" aria-pressed="' + (f[field] === a.id) + '"' + dis + '>' + esc(L.account(a.id)) + '</button>').join('') + '</div>';

      let html = '<div class="sheet-head"><h2>' + (editing ? 'Edit' : 'Add') + ' transaction</h2><button class="x" type="button" aria-label="Close">×</button></div>';
      if (S.wallets.length > 1) {
        html += '<div class="chips" style="margin-bottom:12px">' + walletsOrdered().map((x) =>
          '<button type="button" class="chip" data-wallet="' + x.id + '" aria-pressed="' + (x.id === f.walletId) + '"' + dis + '><span class="sw" style="background:' + esc(x.color) + '"></span>' + esc(x.name) + '</button>').join('') + '</div>';
      }
      html += '<div class="seg" role="group" aria-label="Type">' + [['in', 'Money in'], ['out', 'Money out'], ['transfer', 'Transfer']].map(([k, v]) =>
        '<button type="button" data-type="' + k + '" aria-pressed="' + (f.type === k) + '"' + dis + '>' + v + '</button>').join('') + '</div>';
      html += '<label class="f" for="amt">Amount</label><div class="amount-wrap"><span>K</span><input id="amt" class="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="' + esc(f.amountStr) + '"' + dis + '></div>';
      if (lock) html += '<p class="small muted" style="margin:8px 2px 0">' + (lineTx ? 'This transfer was recorded from a split. Untick it on the split screen to change or remove it.' : 'Part of this payment has already been moved, so the amount and account are locked. Untick the moves first to change them.') + '</p>';
      html += '<label class="f">' + (f.type === 'transfer' ? 'From account' : f.type === 'in' ? 'Received in' : 'Paid from') + '</label>' + acctChips('accountId', withCur(f.accountId));
      if (f.type === 'transfer') html += '<label class="f">To account</label>' + acctChips('toAccountId', withCur(f.toAccountId));
      html += '<label class="f">Category</label><div class="chips wrap">' + cats.map((c) =>
        '<button type="button" class="chip" data-cat="' + c.id + '" aria-pressed="' + (f.categoryId === c.id) + '"' + (lock && split ? ' disabled' : '') + '>' + esc(c.name) + '</button>').join('') +
        '<button type="button" class="chip add" data-newcat>+ New</button></div>';

      if (applies) html += splitBoxHTML(w, applies);

      html += '<div class="two"><div><label class="f" for="date">Date</label><input id="date" class="in" type="date" value="' + esc(f.date) + '" max="' + M.addDays(M.today(), 366) + '"></div>' +
        '<div><label class="f" for="client">Client' + (f.type === 'in' ? '' : ' / payee') + '</label><input id="client" class="in" list="clients" autocomplete="off" value="' + esc(f.client) + '" placeholder="Optional"></div></div>' +
        '<datalist id="clients">' + [...new Set(S.txns.map((t) => t.client).filter(Boolean))].slice(0, 80).map((c) => '<option value="' + esc(c) + '">').join('') + '</datalist>' +
        '<label class="f" for="note">Note</label><input id="note" class="in" autocomplete="off" value="' + esc(f.note) + '" placeholder="Optional">';
      html += '<div class="sheet-foot">' + (error ? '<div class="err" style="margin:0 0 8px">' + esc(error) + '</div>' : '') +
        '<div class="btn-row">' + (editing ? '<button type="button" class="btn danger" id="del" style="flex:0 0 auto">Delete</button>' : '') +
        '<button type="button" class="btn primary" id="save">' + (applies && f.splitOn && !editing ? 'Save and split' : 'Save') + '</button></div></div>';

      const body = openSheet(html);
      bind(body);
      updateSplit();
      if (focusAmount && !lock) setTimeout(() => { const a = body.querySelector('#amt'); a && a.focus(); }, 60);
    };

    function splitBoxHTML(w) {
      const valid = M.rulesValid(f.rules);
      let h = '<div class="split-box"><label class="switch"><input type="checkbox" id="split-on"' + (f.splitOn ? ' checked' : '') + (lock ? ' disabled' : '') + '> Split this payment (' + esc(w.name) + ' rules)</label>';
      if (f.splitOn) {
        if (!f.editRules) {
          h += '<div id="split-lines" style="margin-top:8px">' + f.rules.map((r, i) =>
            '<div class="split-line"><span>Send <b class="money" data-amt="' + i + '">K0</b> to ' + esc(L.account(r.toAccountId)) + '</span><span class="muted">' + M.pct(r.bp) + '</span><span class="muted small" style="grid-column:1/-1">' + esc(r.label) + (r.toPersonal ? ' · counts as your pay' : '') + '</span></div>').join('') + '</div>';
          if (!lock) h += '<button type="button" class="link small" id="split-adjust">Change the split for this payment only</button>';
        } else {
          const accts = pickable();
          h += '<div style="margin-top:8px">' + f.rules.map((r, i) =>
            '<div class="split-edit"><input class="in pct-in" inputmode="decimal" data-bp="' + i + '" value="' + r.bp / 100 + '" aria-label="' + esc(r.label) + ' percent">' +
            '<div><div class="small"><b>' + esc(r.label) + '</b> · <span class="money" data-amt="' + i + '">K0</span></div>' +
            '<select class="in" data-to="' + i + '" aria-label="' + esc(r.label) + ' goes to">' + accts.map((a) => '<option value="' + a.id + '"' + (a.id === r.toAccountId ? ' selected' : '') + '>' + esc(L.account(a.id)) + '</option>').join('') + '</select></div></div>').join('') + '</div>' +
            '<div class="row small" style="margin-top:8px"><span id="split-total" class="' + (valid ? 'total-ok' : 'total-bad') + '">Total ' + M.pct(M.rulesTotal(f.rules)) + '</span><button type="button" class="link" id="split-reset">Use ' + esc(w.name) + ' rules</button></div>';
        }
      }
      return h + '</div>';
    }

    function updateSplit() {
      const body = sheetEl.querySelector('.sheet-body');
      if (!body) return;
      const amount = M.toNgwee(f.amountStr) || 0;
      const valid = M.rulesValid(f.rules);
      const amts = valid ? M.splitAmounts(amount, f.rules) : f.rules.map((r) => Math.round((amount * (r.bp || 0)) / 10000));
      body.querySelectorAll('[data-amt]').forEach((el) => (el.textContent = fmt(amts[+el.dataset.amt])));
      const tot = body.querySelector('#split-total');
      if (tot) { tot.textContent = 'Total ' + M.pct(M.rulesTotal(f.rules)) + (valid ? '' : ' — must be 100%'); tot.className = valid ? 'total-ok' : 'total-bad'; }
    }

    function readInputs(body) {
      const v = (id) => { const el = body.querySelector('#' + id); return el ? el.value : undefined; };
      if (v('amt') !== undefined) f.amountStr = v('amt');
      if (v('date') !== undefined) f.date = v('date');
      if (v('client') !== undefined) f.client = v('client').trim();
      if (v('note') !== undefined) f.note = v('note').trim();
    }

    function bind(body) {
      const amt = body.querySelector('#amt');
      amt.addEventListener('input', () => {
        const cleaned = amt.value.replace(/[^\d.,]/g, '');
        if (cleaned !== amt.value) amt.value = cleaned;
        f.amountStr = amt.value; updateSplit();
      });
      body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input:not([type=checkbox])')) { e.preventDefault(); save(); } });
      const re = () => { readInputs(body); draw(false); };
      body.querySelectorAll('[data-wallet]').forEach((b) => (b.onclick = () => {
        readInputs(body); f.walletId = b.dataset.wallet;
        if (L.W[f.walletId].type === 'personal' && f.type === 'in' && f.categoryId === 'c_client') f.categoryId = null;
        Object.assign(f, defaultsFor(f.walletId, f.type)); f.rules = rulesFromWallet(L.W[f.walletId]); f.editRules = false; draw(false);
      }));
      body.querySelectorAll('[data-type]').forEach((b) => (b.onclick = () => {
        readInputs(body); f.type = b.dataset.type; Object.assign(f, defaultsFor(f.walletId, f.type)); draw(false);
      }));
      body.querySelectorAll('[data-accountId]').forEach((b) => (b.onclick = () => { readInputs(body); f.accountId = b.dataset.accountid; re(); }));
      body.querySelectorAll('[data-toAccountId]').forEach((b) => (b.onclick = () => { readInputs(body); f.toAccountId = b.dataset.toaccountid; re(); }));
      body.querySelectorAll('[data-cat]').forEach((b) => (b.onclick = () => { readInputs(body); f.categoryId = b.dataset.cat; re(); }));
      const nc = body.querySelector('[data-newcat]');
      if (nc) nc.onclick = async () => {
        readInputs(body);
        const name = (prompt('New ' + (f.type === 'in' ? 'income' : f.type === 'out' ? 'spending' : 'transfer') + ' category name') || '').trim();
        if (!name) return;
        const exists = S.categories.find((c) => c.name.toLowerCase() === name.toLowerCase() && c.kind === f.type);
        if (exists) { f.categoryId = exists.id; return draw(false); }
        const c = { id: M.uid('c'), name, kind: f.type, order: S.categories.length + 1 };
        await commit([{ store: 'categories', put: c }]);
        f.categoryId = c.id; draw(false);
      };
      const so = body.querySelector('#split-on');
      if (so) so.onchange = () => { readInputs(body); f.splitOn = so.checked; draw(false); };
      const adj = body.querySelector('#split-adjust');
      if (adj) adj.onclick = () => { readInputs(body); f.editRules = true; draw(false); };
      const rs = body.querySelector('#split-reset');
      if (rs) rs.onclick = () => { readInputs(body); f.rules = rulesFromWallet(L.W[f.walletId]); f.editRules = false; draw(false); };
      body.querySelectorAll('[data-bp]').forEach((el) => el.addEventListener('input', () => {
        const n = parseFloat(el.value.replace(',', '.'));
        f.rules[+el.dataset.bp].bp = isNaN(n) ? 0 : Math.round(n * 100);
        updateSplit();
      }));
      body.querySelectorAll('[data-to]').forEach((el) => (el.onchange = () => (f.rules[+el.dataset.to].toAccountId = el.value)));
      body.querySelector('#save').onclick = () => { readInputs(body); save(); };
      const del = body.querySelector('#del');
      if (del) del.onclick = async () => {
        if (!confirmDelete(editing.id)) return;
        await closeSheet();
        deleteTxn(editing.id);
      };
    }

    async function save() {
      const amount = M.toNgwee(f.amountStr);
      const fail = (m) => { error = m; draw(false); };
      if (!(amount > 0)) return fail('Enter an amount.');
      if (!f.accountId || !L.A[f.accountId]) return fail('Choose an account.');
      if (f.type === 'transfer') {
        if (!f.toAccountId) return fail('Choose the account the money went to.');
        if (f.toAccountId === f.accountId && !(editing && editing.toWalletId)) return fail('From and to accounts must be different.');
      }
      if (!f.categoryId) return fail('Choose a category.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return fail('Choose a date.');
      const applies = splitApplies(f);
      if (applies && f.splitOn && !M.rulesValid(f.rules)) return fail('The split must add up to exactly 100%.');

      const txn = editing ? clone(editing) : { id: M.uid('t'), createdAt: Date.now() };
      Object.assign(txn, {
        walletId: f.walletId, type: f.type, amount, date: f.date, accountId: f.accountId,
        toAccountId: f.type === 'transfer' ? f.toAccountId : null,
        toWalletId: f.type === 'transfer' && editing ? editing.toWalletId || null : null,
        categoryId: f.categoryId, client: f.client, note: f.note, updatedAt: Date.now(),
      });
      if (!editing) { txn.splitId = null; txn.lineId = null; }
      const ops = [{ store: 'txns', put: txn }];
      let newSplit = null;
      if (split && !lock) {
        if (!applies || !f.splitOn) ops.push({ store: 'splits', del: split.id });
        else { newSplit = M.makeSplit(txn, f.rules); newSplit.id = split.id; newSplit.createdAt = split.createdAt; ops.push({ store: 'splits', put: newSplit }); }
      } else if (split && lock) {
        const s2 = clone(split); s2.client = txn.client; s2.date = txn.date; ops.push({ store: 'splits', put: s2 });
      } else if (!split && applies && f.splitOn) {
        newSplit = M.makeSplit(txn, f.rules); ops.push({ store: 'splits', put: newSplit });
      }
      const last = Object.assign({}, S.settings.last || {});
      if (!lineTx) last[f.walletId + ':' + f.type] = { accountId: f.accountId, toAccountId: txn.toAccountId, categoryId: f.categoryId };
      ops.push(settingsOp({ last }));
      await commit(ops);
      await closeSheet();
      if (newSplit && M.pendingLines(newSplit).length && (!editing || !location.hash.startsWith('#/split/'))) {
        location.hash = '#/split/' + newSplit.id;
      } else {
        render();
        toast(editing ? 'Changes saved' : 'Saved ' + fmt(amount), editing ? null : { undo: () => deleteTxn(txn.id, true) });
      }
      if (!editing && txn.type === 'in') celebrate(amount, L.W[txn.walletId]);
    }

    draw(!editing);
  }

  async function deleteTxn(id, silent) {
    const t = S.txns.find((x) => x.id === id);
    if (!t) return;
    const ops = [{ store: 'txns', del: id }], restore = [{ store: 'txns', put: t }];
    const split = S.splits.find((s) => s.txnId === id);
    if (split) {
      ops.push({ store: 'splits', del: split.id }); restore.push({ store: 'splits', put: split });
      for (const l of split.lines) {
        const lt = l.txnId && S.txns.find((x) => x.id === l.txnId);
        if (lt) { ops.push({ store: 'txns', del: lt.id }); restore.push({ store: 'txns', put: lt }); }
      }
    }
    if (t.splitId) {
      const s = S.splits.find((x) => x.id === t.splitId);
      if (s) {
        const s2 = clone(s); const l = s2.lines.find((x) => x.id === t.lineId);
        if (l) { l.done = false; l.txnId = null; }
        ops.push({ store: 'splits', put: s2 }); restore.push({ store: 'splits', put: s });
      }
    }
    await commit(ops);
    if (split && location.hash === '#/split/' + split.id) location.hash = '#/moves'; else render();
    if (!silent) toast('Deleted', { undo: async () => { await commit(restore); render(); } });
  }

  // ---------- WHERE TO SEND IT ----------
  function viewSplit(r) {
    setTitle('Where to send it');
    const s = S.splits.find((x) => x.id === r.parts[1]);
    if (!s) { view.innerHTML = '<section class="card"><p class="empty">This split no longer exists.</p><a class="btn block" href="#/moves">Back to To move</a></section>'; return; }
    const done = s.lines.filter((l) => l.done).length;
    const moved = s.lines.some((l) => l.txnId);
    const left = M.pendingLines(s).reduce((a, l) => a + l.amount, 0);
    let html = '<section class="card navy hero"><div class="muted small">' + esc(L.wallet(s.walletId)) + ' · ' + fmtDate(s.date) + (s.client ? ' · ' + esc(s.client) : '') + '</div>' +
      '<div class="big">' + fmt(s.total) + '</div><div class="muted small">received in ' + esc(L.account(s.fromAccountId)) + '</div></section>';
    html += '<section class="card"><div class="row small" style="margin-bottom:8px"><b>' + done + ' of ' + s.lines.length + ' done</b><span class="muted">' + (left ? fmt(left) + ' left to move' : 'All moved') + '</span></div><div class="bar"><i style="width:' + (done / s.lines.length) * 100 + '%"></i></div></section>';
    html += '<section class="card" style="padding-top:4px;padding-bottom:4px">' + s.lines.map((l) => {
      const stay = l.toAccountId === s.fromAccountId && !l.toPersonal;
      const what = stay ? 'Keep <b class="money">' + fmt(l.amount) + '</b> in ' + esc(L.account(l.toAccountId)) : 'Send <b class="money">' + fmt(l.amount) + '</b> to ' + esc(L.account(l.toAccountId));
      const why = esc(l.label) + ' · ' + M.pct(l.bp) + (l.toPersonal ? ' · counts as your pay in Personal' : '') + (stay ? ' · already there' : '');
      return '<label class="send' + (l.done ? ' done' : '') + '"><input type="checkbox" data-line="' + l.id + '"' + (l.done ? ' checked' : '') + '><div><div class="what">' + what + '</div><div class="why">' + why + '</div></div></label>';
    }).join('') + '</section>';
    html += '<div class="stack">';
    if (left) html += '<button type="button" class="btn accent block" id="all-done">I\'ve sent them all</button>';
    if (!moved) html += '<button type="button" class="btn block" id="adjust">Change this split</button>';
    html += '<a class="btn block" href="#/moves">Back to To move</a></div>';
    html += '<p class="small muted" style="margin:14px 4px">Ticking a line records the transfer and updates both account balances. Untick to undo it.</p>';
    view.innerHTML = html;
    view.querySelectorAll('[data-line]').forEach((cb) => (cb.onchange = () => toggleLines(s.id, [cb.dataset.line], cb.checked)));
    const ad = document.getElementById('all-done');
    if (ad) ad.onclick = () => toggleLines(s.id, M.pendingLines(s).map((l) => l.id), true);
    const adj = document.getElementById('adjust');
    if (adj) adj.onclick = () => openTxnSheet({ txnId: s.txnId });
  }

  async function toggleLines(splitId, lineIds, on) {
    const orig = S.splits.find((x) => x.id === splitId);
    if (!orig) return;
    const s = clone(orig);
    const ops = [];
    for (const id of lineIds) {
      const l = s.lines.find((x) => x.id === id);
      if (!l) continue;
      if (on && !l.done) {
        if (l.toAccountId === s.fromAccountId && !l.toPersonal) l.done = true;
        else { const t = M.lineTransfer(s, l, personalWallet().id); l.done = true; l.txnId = t.id; ops.push({ store: 'txns', put: t }); }
      } else if (!on && l.done) {
        if (l.txnId) ops.push({ store: 'txns', del: l.txnId });
        l.done = false; l.txnId = null;
      }
    }
    ops.push({ store: 'splits', put: s });
    await commit(ops);
    render();
    if (on && !M.pendingLines(s).length) toast('All moved. Balances updated.');
  }

  // ---------- TO MOVE ----------
  function viewMoves() {
    setTitle('To move');
    const pend = pendingSplits();
    const doneList = S.splits.filter((s) => !M.pendingLines(s).length).sort((a, b) => (b.date > a.date ? 1 : -1)).slice(0, 15);
    const card = (s) => {
      const p = M.pendingLines(s), left = p.reduce((a, l) => a + l.amount, 0);
      return '<li><a class="item" href="#/split/' + s.id + '" style="text-decoration:none;color:inherit"><span class="ic ' + (p.length ? 'todo' : 'in') + '">' + (p.length ? p.length : '✓') + '</span><span class="main"><div class="t1">' + fmt(s.total) + (s.client ? ' · ' + esc(s.client) : '') + '</div><div class="t2">' + fmtDate(s.date) + ' · ' + esc(L.wallet(s.walletId)) + ' · ' + (p.length ? fmt(left) + ' left, ' + (s.lines.length - p.length) + ' of ' + s.lines.length + ' done' : 'all moved') + '</div></span><span class="amt">›</span></a></li>';
    };
    let html = '<div class="section-title">Not finished</div><section class="card">' + (pend.length ? '<ul class="list">' + pend.map(card).join('') + '</ul>' : '<p class="empty">Nothing to move. Every split is done.</p>') + '</section>';
    if (doneList.length) html += '<div class="section-title">Finished</div><section class="card"><ul class="list">' + doneList.map(card).join('') + '</ul></section>';
    view.innerHTML = html;
  }

  // ---------- HISTORY ----------
  const H = { q: '', wallet: '', account: '', category: '', type: '', from: '', to: '', limit: 150 };
  function filteredTxns() {
    const q = H.q.trim().toLowerCase();
    const accIds = H.account ? [H.account].concat(S.accounts.filter((a) => a.parentId === H.account).map((a) => a.id)) : null;
    return sortTxns(S.txns.filter((t) => {
      if (H.wallet && !M.inWallet(t, H.wallet)) return false;
      if (accIds && !accIds.includes(t.accountId) && !accIds.includes(t.toAccountId)) return false;
      if (H.category && t.categoryId !== H.category) return false;
      if (H.type && t.type !== H.type) return false;
      if (!M.inRange(t, H.from, H.to)) return false;
      if (q) {
        const hay = [t.note, t.client, L.category(t.categoryId), L.account(t.accountId), L.account(t.toAccountId), L.wallet(t.walletId), M.plain(t.amount), fmt(t.amount)].join(' ').toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    }));
  }
  function totalsFor(list) {
    let tin = 0, tout = 0;
    for (const t of list) {
      if (H.wallet) { const e = M.walletEffect(t, H.wallet); if (e > 0) tin += e; else tout -= e; }
      else if (t.type === 'in') tin += t.amount; else if (t.type === 'out') tout += t.amount;
    }
    return { in: tin, out: tout, net: tin - tout };
  }
  function viewHistory(r) {
    setTitle('History');
    if (Object.keys(r.q).length) { // links from other screens set the filters
      Object.assign(H, { q: '', wallet: '', account: '', category: '', type: '', from: '', to: '', limit: 150 }, r.q);
      history.replaceState(history.state, '', '#/history');
    }
    const opt = (list, cur, all) => '<option value="">' + all + '</option>' + list.map(([v, l]) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + esc(l) + '</option>').join('');
    const t = M.today();
    const ranges = [['week', 'Last 7 days', M.addDays(t, -6), t], ['month', 'This month', t.slice(0, 8) + '01', t], ['lastmonth', 'Last month', ...lastMonth()], ['all', 'All time', '', '']];
    view.innerHTML = '<section class="card"><input id="hq" class="in" type="search" placeholder="Search notes, clients, amounts…" value="' + esc(H.q) + '">' +
      '<div class="chips" style="margin-top:10px">' + ranges.map(([k, l, a, b]) => '<button type="button" class="chip" data-range="' + k + '" aria-pressed="' + (H.from === a && H.to === b) + '">' + l + '</button>').join('') + '</div>' +
      '<div class="filters">' +
      '<select class="in" id="hw" aria-label="Wallet">' + opt(walletsOrdered().map((w) => [w.id, w.name]), H.wallet, 'All wallets') + '</select>' +
      '<select class="in" id="ha" aria-label="Account">' + opt(accountsOrdered(true).map((a) => [a.id, L.account(a.id)]), H.account, 'All accounts') + '</select>' +
      '<select class="in" id="hc" aria-label="Category">' + opt(S.categories.slice().sort(byOrder).map((c) => [c.id, c.name]), H.category, 'All categories') + '</select>' +
      '<select class="in" id="ht" aria-label="Type">' + opt([['in', 'Money in'], ['out', 'Money out'], ['transfer', 'Transfers']], H.type, 'All types') + '</select>' +
      '<input class="in" type="date" id="hf" value="' + esc(H.from) + '" aria-label="From date"><input class="in" type="date" id="hto" value="' + esc(H.to) + '" aria-label="To date">' +
      '</div></section><div id="hres"></div>';
    const bindVal = (id, key, ev) => { const el = document.getElementById(id); el.addEventListener(ev || 'change', () => { H[key] = el.value; H.limit = 150; drawResults(); syncRanges(); }); };
    bindVal('hq', 'q', 'input'); bindVal('hw', 'wallet'); bindVal('ha', 'account'); bindVal('hc', 'category'); bindVal('ht', 'type'); bindVal('hf', 'from'); bindVal('hto', 'to');
    view.querySelectorAll('[data-range]').forEach((b) => (b.onclick = () => {
      const [, , a, c] = ranges.find((x) => x[0] === b.dataset.range);
      H.from = a; H.to = c; document.getElementById('hf').value = a; document.getElementById('hto').value = c; H.limit = 150; drawResults(); syncRanges();
    }));
    function syncRanges() { view.querySelectorAll('[data-range]').forEach((b) => { const x = ranges.find((y) => y[0] === b.dataset.range); b.setAttribute('aria-pressed', H.from === x[2] && H.to === x[3]); }); }
    drawResults();
  }
  function lastMonth() {
    const d = new Date(); const a = new Date(d.getFullYear(), d.getMonth() - 1, 1), b = new Date(d.getFullYear(), d.getMonth(), 0);
    return [M.isoDate(a), M.isoDate(b)];
  }
  function drawResults() {
    const el = document.getElementById('hres');
    if (!el) return;
    const list = filteredTxns();
    const tot = totalsFor(list);
    let html = '<section class="card"><div class="grid3">' + stat('Money in', tot.in, 'pos') + stat('Money out', tot.out, 'spend') + stat('Net', tot.net, cls(tot.net), true) + '</div>' +
      '<div class="btn-row" style="margin-top:12px"><button type="button" class="btn sm" id="csv"' + (list.length ? '' : ' disabled') + '>Export CSV</button><button type="button" class="btn sm" id="pdf"' + (list.length ? '' : ' disabled') + '>Export PDF</button></div>' +
      '<div class="small muted" style="margin-top:8px">' + list.length + ' transaction' + (list.length === 1 ? '' : 's') + (H.wallet ? ' · totals for ' + esc(L.wallet(H.wallet)) : ' · transfers not counted in totals') + '</div></section>';
    if (!list.length) html += '<section class="card"><p class="empty">No transactions match.</p></section>';
    else {
      let day = null, out = '';
      for (const t of list.slice(0, H.limit)) {
        if (t.date !== day) { if (day) out += '</ul></section>'; day = t.date; out += '<div class="day">' + fmtDate(t.date) + '</div><section class="card" style="padding-top:2px;padding-bottom:2px"><ul class="list">'; }
        out += txnRow(t, H.wallet || null, false);
      }
      html += out + '</ul></section>' + HINT;
      if (list.length > H.limit) html += '<button type="button" class="btn block" id="more">Show more (' + (list.length - H.limit) + ' left)</button>';
    }
    el.innerHTML = html;
    const more = document.getElementById('more');
    if (more) more.onclick = () => { H.limit += 300; drawResults(); };
    const stamp = M.today();
    document.getElementById('csv').onclick = () => download(new Blob(['\ufeff' + M.toCSV(S, list)], { type: 'text/csv;charset=utf-8' }), 'money-tracker-' + stamp + '.csv');
    document.getElementById('pdf').onclick = () => download(pdfFor(list, tot), 'money-tracker-' + stamp + '.pdf');
  }
  function pdfFor(list, tot) {
    const bits = [];
    if (H.wallet) bits.push(L.wallet(H.wallet)); else bits.push('All wallets');
    if (H.account) bits.push(L.account(H.account));
    if (H.category) bits.push(L.category(H.category));
    if (H.type) bits.push({ in: 'Money in', out: 'Money out', transfer: 'Transfers' }[H.type]);
    bits.push(H.from || H.to ? (H.from ? fmtDate(H.from, false) : 'start') + ' to ' + (H.to ? fmtDate(H.to, false) : 'today') : 'All dates');
    if (H.q) bits.push('"' + H.q + '"');
    const rows = list.slice().reverse().map((t) => {
      const e = H.wallet ? M.walletEffect(t, H.wallet) : t.type === 'in' ? t.amount : t.type === 'out' ? -t.amount : 0;
      return [t.date, L.wallet(t.walletId), t.type === 'transfer' ? L.account(t.accountId) + ' > ' + L.account(t.toAccountId) : L.account(t.accountId), L.category(t.categoryId), [t.client, t.note].filter(Boolean).join(' - '), (e > 0 ? '+' : e < 0 ? '-' : '') + M.plain(Math.abs(e || t.amount))];
    });
    return PDF.report({
      title: 'Money Tracker - transactions (ZMW)',
      subtitle: bits.join(' | ') + ' | made ' + new Date().toLocaleString('en-GB'),
      columns: [{ label: 'Date', width: 56 }, { label: 'Wallet', width: 72 }, { label: 'Account', width: 120 }, { label: 'Category', width: 86 }, { label: 'Client / note', width: 111 }, { label: 'Amount', width: 78, align: 'right' }],
      rows,
      footer: [['Money in', 'K' + M.plain(tot.in)], ['Money out', 'K' + M.plain(tot.out)], ['Net', (tot.net < 0 ? '-K' : 'K') + M.plain(Math.abs(tot.net))], ['Transactions', String(list.length)]],
    });
  }

  // ---------- REVIEW ----------
  const R = { mode: 'week', month: M.today().slice(0, 7), walletId: null };
  function viewReview() {
    setTitle('Review');
    const seg = '<div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:12px">' + [['week', 'Weekly check'], ['month', 'Monthly']].map(([k, l]) => '<button type="button" data-mode="' + k + '" aria-pressed="' + (R.mode === k) + '">' + l + '</button>').join('') + '</div>';
    view.innerHTML = seg + (R.mode === 'week' ? weekHTML() : monthHTML());
    view.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { R.mode = b.dataset.mode; viewReview(); }));
    view.querySelectorAll('[data-rw]').forEach((b) => (b.onclick = () => { R.walletId = b.dataset.rw; viewReview(); }));
    view.querySelectorAll('[data-mstep]').forEach((b) => (b.onclick = () => {
      const [y, m] = R.month.split('-').map(Number); const d = new Date(y, m - 1 + Number(b.dataset.mstep), 1);
      R.month = M.isoDate(d).slice(0, 7); viewReview();
    }));
  }
  function weekHTML() {
    const t = M.today(), from = M.addDays(t, -6);
    const bal = M.balances(S);
    let html = '<div class="small muted" style="margin:0 4px 10px">Last 7 days: ' + fmtDate(from) + ' to ' + fmtDate(t) + '</div>';
    for (const w of walletsOrdered()) {
      const s = M.walletSummary(S, w.id, from, t);
      html += '<section class="card"><h2><span><span class="sw" style="display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:8px;background:' + esc(w.color) + '"></span>' + esc(w.name) + '</span></h2>' +
        '<div class="grid3">' + stat('In', s.in, 'pos') + stat('Out', s.out, 'spend') + stat('Net', s.net, cls(s.net), true) + '</div>' +
        (w.type === 'business' ? '<div class="row callout"><span class="small"><b>' + esc(w.name) + ' paid you</b></span><b class="money">' + fmt(s.paidOwner) + '</b></div>' : '') +
        '<div class="small muted" style="margin:12px 0 2px;font-weight:700">Top spending</div>' +
        (s.top.length ? s.top.slice(0, 3).map(([id, v], i) => '<div class="row small" style="padding:4px 0"><span>' + (i + 1) + '. ' + esc(L.category(id)) + '</span><b class="money">' + fmt(v) + '</b></div>').join('') : '<div class="small muted">No spending this week.</div>') +
        '</section>';
    }
    html += accountsCard(bal, 'Account balances now');
    const parents = S.accounts.filter((a) => hasChildren(a.id));
    for (const p of parents) {
      html += '<section class="card navy"><h2>' + esc(p.name) + ' pots <small class="muted">' + fmt(bal[p.id]) + ' in total</small></h2><div class="grid3" style="grid-template-columns:repeat(2,1fr)">' +
        S.accounts.filter((c) => c.parentId === p.id && !c.archived).sort(byOrder).map((c) => stat(esc(c.name), bal[c.id])).join('') + '</div></section>';
    }
    const pend = pendingSplits();
    html += '<section class="card"><h2>Unfinished splits <small>' + M.pendingCount(S.splits) + ' transfers</small></h2>' +
      (pend.length ? '<ul class="list">' + pend.map((s) => { const p = M.pendingLines(s); return '<li><a class="item" href="#/split/' + s.id + '" style="text-decoration:none;color:inherit"><span class="ic todo">' + p.length + '</span><span class="main"><div class="t1">' + fmt(p.reduce((a, l) => a + l.amount, 0)) + ' to move</div><div class="t2">' + fmtDate(s.date) + ' · ' + fmt(s.total) + (s.client ? ' from ' + esc(s.client) : '') + '</div></span><span class="amt">›</span></a></li>'; }).join('') + '</ul>' : '<p class="empty" style="padding:8px">All splits are finished. 👍</p>') + '</section>';
    return html;
  }
  function monthHTML() {
    const w = L.W[R.walletId] || currentWallet();
    R.walletId = w.id;
    const [y, m] = R.month.split('-').map(Number);
    const from = R.month + '-01', last = new Date(y, m, 0).getDate(), to = R.month + '-' + String(last).padStart(2, '0');
    const s = M.walletSummary(S, w.id, from, to);
    let html = '<div class="chips" style="margin-bottom:10px">' + walletsOrdered().map((x) => '<button type="button" class="chip" data-rw="' + x.id + '" aria-pressed="' + (x.id === w.id) + '"><span class="sw" style="background:' + esc(x.color) + '"></span>' + esc(x.name) + '</button>').join('') + '</div>';
    html += '<div class="row" style="margin-bottom:10px"><button type="button" class="btn sm" data-mstep="-1" aria-label="Previous month">‹</button><b>' + MONTHS_LONG[m - 1] + ' ' + y + '</b><button type="button" class="btn sm" data-mstep="1" aria-label="Next month"' + (R.month >= M.today().slice(0, 7) ? ' disabled' : '') + '>›</button></div>';
    html += '<section class="card navy"><div class="grid3">' + stat('Money in', s.in, 'pos') + stat('Money out', s.out, 'spend') + stat('Net', s.net, cls(s.net), true) + '</div>' + (w.type === 'business' ? '<div class="small muted" style="margin-top:10px">Paid you ' + fmt(s.paidOwner) + '</div>' : '') + '</section>';
    // daily bars, grouped by week so they stay readable on a phone
    const weeks = [];
    for (let d = 1; d <= last; d += 7) {
      const a = R.month + '-' + String(d).padStart(2, '0'), bDay = Math.min(last, d + 6), b = R.month + '-' + String(bDay).padStart(2, '0');
      const ws = M.walletSummary(S, w.id, a, b);
      weeks.push({ label: d + '–' + bDay, in: ws.in, out: ws.out });
    }
    html += '<section class="card"><h2>In and out by week</h2>' + barsSVG(weeks) + legend() + '</section>';
    const spent = s.out - s.paidOwner;
    html += '<section class="card"><h2>Spending by category <small>' + fmt(spent) + '</small></h2>' + hbars(s.top, spent, 8) + '</section>';
    const months = [];
    for (let k = 5; k >= 0; k--) {
      const d = new Date(y, m - 1 - k, 1), a = M.isoDate(d), b = M.isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 0));
      const ms = M.walletSummary(S, w.id, a, b);
      months.push({ label: MONTHS[d.getMonth()], in: ms.in, out: ms.out });
    }
    html += '<section class="card"><h2>Last 6 months</h2>' + barsSVG(months) + legend() + '</section>';
    return html;
  }
  const legend = () => '<div class="legend"><span><i class="l-in"></i>Money in</span><span><i class="l-out"></i>Money out</span></div>';
  function barsSVG(items) {
    const Wd = 340, Ht = 170, top = 16, base = 140, left = 4;
    const max = Math.max(1, ...items.flatMap((i) => [i.in, i.out]));
    const slot = (Wd - left * 2) / items.length, bw = Math.min(22, slot * 0.32);
    let g = '<line x1="0" y1="' + base + '" x2="' + Wd + '" y2="' + base + '" class="c-axis"/>';
    items.forEach((it, i) => {
      const cx = left + slot * i + slot / 2;
      const hIn = ((base - top) * it.in) / max, hOut = ((base - top) * it.out) / max;
      g += '<rect x="' + (cx - bw - 1) + '" y="' + (base - hIn) + '" width="' + bw + '" height="' + hIn + '" rx="3" class="c-in"><title>In ' + fmt(it.in) + '</title></rect>';
      g += '<rect x="' + (cx + 1) + '" y="' + (base - hOut) + '" width="' + bw + '" height="' + hOut + '" rx="3" class="c-out"><title>Out ' + fmt(it.out) + '</title></rect>';
      g += '<text x="' + cx + '" y="' + (base + 16) + '" text-anchor="middle" font-size="11" class="c-text">' + esc(it.label) + '</text>';
    });
    g += '<text x="' + left + '" y="11" font-size="10" class="c-text">max ' + fmt(max) + '</text>';
    return '<svg class="chart" viewBox="0 0 ' + Wd + ' ' + Ht + '" role="img" aria-label="Bar chart of money in and out">' + g + '</svg>';
  }

  // ---------- SETTINGS ----------
  function viewSettings(r) {
    const sub = r.parts[1];
    if (sub === 'accounts') return viewAccounts();
    if (sub === 'wallet') return viewWallet(r.parts[2]);
    if (sub === 'wallets') return viewWallets();
    if (sub === 'categories') return viewCategories();
    if (sub === 'goal') { viewSettingsMain(); return openGoal(); }
    if (sub === 'data') return viewData();
    viewSettingsMain();
  }
  function viewSettingsMain() {
    setTitle('Settings');
    const row = (href, t1, t2) => '<li><a class="item" href="' + href + '" style="text-decoration:none;color:inherit"><span class="main"><div class="t1">' + t1 + '</div><div class="t2">' + t2 + '</div></span><span class="amt">›</span></a></li>';
    const g = S.settings.goal || {};
    view.innerHTML = '<section class="card"><ul class="list">' +
      row('#/settings/accounts', 'Accounts', S.accounts.filter((a) => !a.archived).length + ' accounts and pots · starting balances') +
      row('#/settings/wallets', 'Wallets and split rules', walletsOrdered().map((w) => w.name).join(', ')) +
      row('#/settings/categories', 'Categories', S.categories.length + ' categories') +
      row('#/settings/goal', 'Emergency fund goal', g.target ? fmt(g.target) + ' in ' + esc(L.account(g.accountId) || '—') : 'Not set') +
      row('#/settings/data', 'Backup, restore and export', S.settings.lastBackup ? 'Last backup ' + fmtDate(M.isoDate(new Date(S.settings.lastBackup)), false) : 'No backup yet') +
      '</ul></section>' +
      '<section class="card"><h2>Appearance</h2><div class="seg" role="group" aria-label="Appearance">' +
      [['system', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => '<button type="button" data-theme-pref="' + k + '" aria-pressed="' + (themePref() === k) + '">' + l + '</button>').join('') +
      '</div><p class="small muted" style="margin:8px 2px 0">"Match phone" follows your phone\'s dark mode setting.</p></section>' +
      '<p class="small muted" style="text-align:center">Money Tracker · everything is saved on this device · works offline<br>Amounts in Zambian kwacha (ZMW)</p>';
    view.querySelectorAll('[data-theme-pref]').forEach((b) => (b.onclick = () => { setThemePref(b.dataset.themePref); viewSettingsMain(); }));
  }

  // ---------- light / dark ----------
  // A setting for this phone only, so it is kept outside the backup file.
  const THEME_KEY = 'mt-theme';
  const darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function themePref() { try { return localStorage.getItem(THEME_KEY) || 'system'; } catch (e) { return 'system'; } }
  function applyTheme() {
    const p = themePref();
    const dark = p === 'dark' || (p === 'system' && darkQuery && darkQuery.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', '#000000');
  }
  function setThemePref(p) {
    try { if (p === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, p); } catch (e) { /* private mode */ }
    applyTheme();
  }
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);
  applyTheme();

  /** A simple form in the bottom sheet. fields: [{name,label,type,value,options,hint}] */
  function openForm({ title, fields, onSave, onDelete, deleteLabel, note }) {
    let err = '';
    const draw = (vals) => {
      let h = '<div class="sheet-head"><h2>' + esc(title) + '</h2><button class="x" type="button" aria-label="Close">×</button></div>';
      if (note) h += '<p class="small muted" style="margin:0 0 4px">' + note + '</p>';
      for (const fl of fields) {
        const v = vals ? vals[fl.name] : fl.value;
        if (fl.type === 'checkbox') { h += '<label class="switch" style="margin-top:16px"><input type="checkbox" name="' + fl.name + '"' + (v ? ' checked' : '') + '> ' + esc(fl.label) + '</label>'; continue; }
        h += '<label class="f" for="ff-' + fl.name + '">' + esc(fl.label) + '</label>';
        if (fl.type === 'select') h += '<select class="in" id="ff-' + fl.name + '" name="' + fl.name + '">' + fl.options.map(([ov, ol]) => '<option value="' + esc(ov) + '"' + (ov === v ? ' selected' : '') + '>' + esc(ol) + '</option>').join('') + '</select>';
        else if (fl.type === 'money') h += '<div class="amount-wrap" style="padding:0 12px"><span style="font-size:18px">K</span><input class="amount" style="font-size:20px;padding:10px 6px" inputmode="decimal" id="ff-' + fl.name + '" name="' + fl.name + '" value="' + esc(v) + '"></div>';
        else h += '<input class="in" id="ff-' + fl.name + '" name="' + fl.name + '" value="' + esc(v) + '"' + (fl.placeholder ? ' placeholder="' + esc(fl.placeholder) + '"' : '') + '>';
        if (fl.hint) h += '<div class="small muted" style="margin-top:4px">' + fl.hint + '</div>';
      }
      h += '<div class="sheet-foot">' + (err ? '<div class="err" style="margin:0 0 8px">' + esc(err) + '</div>' : '') + '<div class="btn-row">' + (onDelete ? '<button type="button" class="btn danger" id="fdel" style="flex:0 0 auto">' + esc(deleteLabel || 'Delete') + '</button>' : '') + '<button type="button" class="btn primary" id="fsave">Save</button></div></div>';
      const body = openSheet(h);
      const collect = () => { const o = {}; for (const fl of fields) { const el = body.querySelector('[name="' + fl.name + '"]'); o[fl.name] = fl.type === 'checkbox' ? el.checked : el.value.trim(); } return o; };
      body.querySelector('#fsave').onclick = async () => {
        const vals2 = collect();
        const res = await onSave(vals2);
        if (typeof res === 'string') { err = res; draw(vals2); return; }
        await closeSheet(); render();
      };
      body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) body.querySelector('#fsave').click(); });
      const d = body.querySelector('#fdel');
      if (d) d.onclick = async () => { const res = await onDelete(); if (res === false) return; await closeSheet(); render(); };
    };
    draw(null);
  }

  // Accounts
  const KINDS = [['mobile', 'Mobile money'], ['card', 'Card'], ['bank', 'Bank account'], ['cash', 'Cash'], ['pot', 'Pot inside another account']];
  function viewAccounts() {
    setTitle('Accounts');
    const bal = M.balances(S);
    const rows = accountsOrdered(true).map((a) =>
      '<li><button type="button" class="item" data-acct="' + a.id + '"' + (a.parentId ? ' style="padding-left:18px"' : '') + '><span class="main"><div class="t1">' + esc(a.name) + (a.archived ? ' <span class="pill pill-soft">hidden</span>' : '') + '</div><div class="t2">' + esc((KINDS.find((k) => k[0] === a.kind) || [, ''])[1]) + (a.note ? ' · ' + esc(a.note) : '') + ' · starting ' + fmt(a.opening) + '</div></span><span class="amt money">' + fmt(bal[a.id]) + '</span></button></li>').join('');
    view.innerHTML = '<a class="link small" href="#/settings">‹ Settings</a><section class="card" style="margin-top:8px"><ul class="list">' + rows + '</ul></section>' +
      '<div class="btn-row"><button type="button" class="btn primary" id="add-acct">Add account</button><button type="button" class="btn" id="add-pot">Add pot</button></div>' +
      '<p class="small muted" style="margin:12px 4px">Tap an account to rename it, set its starting balance or remove it. A pot is a labelled part of an account, like Zanaco Savings and Zanaco Tax. Balances = starting balance plus everything recorded since.</p>';
    view.querySelectorAll('[data-acct]').forEach((b) => (b.onclick = () => openAccount(b.dataset.acct)));
    document.getElementById('add-acct').onclick = () => openAccount(null, 'mobile');
    document.getElementById('add-pot').onclick = () => openAccount(null, 'pot');
  }
  function openAccount(id, kind) {
    const a = id ? S.accounts.find((x) => x.id === id) : { id: M.uid('a'), name: '', kind: kind || 'mobile', note: '', opening: 0, order: S.accounts.length + 1 };
    const parents = S.accounts.filter((x) => !x.parentId && x.id !== a.id && !x.archived);
    const fields = [
      { name: 'name', label: 'Name', value: a.name, placeholder: 'e.g. Zamtel Kwacha' },
      { name: 'kind', label: 'Type', type: 'select', value: a.kind, options: KINDS },
      { name: 'parentId', label: 'Pot inside (only for pots)', type: 'select', value: a.parentId || '', options: [['', '— not a pot —']].concat(parents.map((p) => [p.id, p.name])) },
      { name: 'note', label: 'What it is for', value: a.note || '', placeholder: 'Optional' },
      { name: 'opening', label: 'Starting balance', type: 'money', value: M.plain(a.opening).replace(/\.00$/, ''), hint: 'What was in it before you started recording here.' },
    ];
    if (id) fields.push({ name: 'archived', label: 'Hide from lists (keeps its history)', type: 'checkbox', value: !!a.archived });
    const used = id && (accountUsed(id) || S.wallets.some((w) => w.incomeAccountId === id || (w.rules || []).some((r) => r.toAccountId === id)) || (S.settings.goal || {}).accountId === id || S.accounts.some((c) => c.parentId === id));
    openForm({
      title: id ? 'Edit account' : kind === 'pot' ? 'Add pot' : 'Add account',
      fields,
      onSave: async (v) => {
        if (!v.name) return 'Give it a name.';
        const opening = v.opening === '' ? 0 : M.toNgwee(v.opening.replace(/^-/, ''));
        if (isNaN(opening)) return 'Starting balance must be a number.';
        const isPot = v.kind === 'pot';
        if (isPot && !v.parentId) return 'Choose which account this pot is inside.';
        if (!isPot && v.parentId) v.parentId = '';
        if (isPot && S.accounts.some((c) => c.parentId === a.id)) return 'This account has pots of its own, so it cannot be a pot.';
        const rec = Object.assign(clone(a), { name: v.name, kind: v.kind, note: v.note, opening: v.opening.trim().startsWith('-') ? -opening : opening, parentId: isPot ? v.parentId : null });
        if (id) rec.archived = !!v.archived;
        await commit([{ store: 'accounts', put: rec }]);
        toast('Account saved');
      },
      onDelete: id ? async () => {
        if (used) {
          if (!confirm('"' + a.name + '" has history or is used by a split rule, goal or pot, so it can only be hidden. Hide it?')) return false;
          await commit([{ store: 'accounts', put: Object.assign(clone(a), { archived: true }) }]);
          toast('Account hidden');
        } else {
          if (!confirm('Remove "' + a.name + '"?')) return false;
          await commit([{ store: 'accounts', del: id }]);
          toast('Account removed');
        }
      } : null,
      deleteLabel: used ? 'Hide' : 'Remove',
    });
  }

  // Wallets
  function viewWallets() {
    setTitle('Wallets');
    view.innerHTML = '<a class="link small" href="#/settings">‹ Settings</a><section class="card" style="margin-top:8px"><ul class="list">' + walletsOrdered().map((w) =>
      '<li><a class="item" href="#/settings/wallet/' + w.id + '" style="text-decoration:none;color:inherit"><span class="ic" style="background:' + esc(w.color) + '"></span><span class="main"><div class="t1">' + esc(w.name) + '</div><div class="t2">' + (w.type === 'personal' ? 'Personal · always here' : 'Business · ' + (w.rules || []).map((r) => M.pct(r.bp) + ' ' + r.label).join(', ')) + '</div></span><span class="amt">›</span></a></li>').join('') +
      '</ul></section><a class="btn primary block" href="#/settings/wallet/new">Add a business wallet</a>';
  }
  const SWATCHES = ['#1D5FD1', '#0E8C7E', '#0F1C38', '#5B6273', '#000000', '#7A3E9D', '#C2410C', '#4F6D8F'];
  let WD = null; // wallet being edited
  function viewWallet(id) {
    const isNew = id === 'new';
    if (!WD || WD._for !== id) {
      const src = isNew ? { id: M.uid('w'), name: '', type: 'business', color: SWATCHES[4], order: S.wallets.length, incomeAccountId: 'a_airtel_wallet', splitCategoryIds: ['c_client'], rules: M.defaultRules().map((r) => Object.assign(r, { id: M.uid('r') })) } : S.wallets.find((w) => w.id === id);
      if (!src) { location.hash = '#/settings/wallets'; return; }
      WD = clone(src); WD._for = id;
      if (WD.incomeAccountId && !L.A[WD.incomeAccountId]) WD.incomeAccountId = (pickable()[0] || {}).id;
    }
    setTitle(isNew ? 'New business wallet' : WD.name || 'Wallet');
    const biz = WD.type === 'business';
    const accts = pickable();
    const acctOpts = (cur) => accts.map((a) => '<option value="' + a.id + '"' + (a.id === cur ? ' selected' : '') + '>' + esc(L.account(a.id)) + '</option>').join('');
    let html = '<a class="link small" href="#/settings/wallets">‹ Wallets</a><section class="card" style="margin-top:8px">' +
      '<label class="f" for="wn" style="margin-top:0">Name</label><input id="wn" class="in" value="' + esc(WD.name) + '" placeholder="e.g. SnapSesh Media">' +
      '<label class="f">Colour</label><div class="chips wrap">' + SWATCHES.map((c) => '<button type="button" class="chip" data-color="' + c + '" aria-pressed="' + (WD.color.toLowerCase() === c.toLowerCase()) + '" aria-label="Colour ' + c + '" style="width:40px;padding:0;background:' + c + ';border-color:' + (WD.color.toLowerCase() === c.toLowerCase() ? 'var(--accent)' : 'transparent') + ';border-width:3px"></button>').join('') +
      '<input type="color" id="wc" value="' + esc(WD.color) + '" aria-label="Pick any colour" style="width:44px;height:38px;border:0;background:none"></div></section>';
    if (biz) {
      const valid = M.rulesValid(WD.rules);
      html += '<section class="card"><h2>Income</h2><label class="f" for="wi" style="margin-top:0">Client payments usually land in</label><select id="wi" class="in">' + acctOpts(WD.incomeAccountId) + '</select>' +
        '<label class="f">Split money in for these categories</label><div class="chips wrap">' + S.categories.filter((c) => c.kind === 'in').sort(byOrder).map((c) => '<button type="button" class="chip" data-splitcat="' + c.id + '" aria-pressed="' + (WD.splitCategoryIds || []).includes(c.id) + '">' + esc(c.name) + '</button>').join('') + '</div></section>';
      html += '<section class="card"><h2>Split rules <small id="wtot" class="' + (valid ? 'total-ok' : 'total-bad') + '">Total ' + M.pct(M.rulesTotal(WD.rules)) + '</small></h2>' +
        WD.rules.map((r, i) => '<div style="border-top:1px solid var(--line);padding:10px 0">' +
          '<div style="display:grid;grid-template-columns:1fr 84px;gap:8px"><input class="in" data-rl="' + i + '" value="' + esc(r.label) + '" aria-label="Part name"><input class="in pct-in" inputmode="decimal" data-rp="' + i + '" value="' + r.bp / 100 + '" aria-label="Percent"></div>' +
          '<div style="display:grid;grid-template-columns:auto 1fr;gap:8px;align-items:center;margin-top:8px"><span class="small muted">Send to</span><select class="in" data-ra="' + i + '">' + acctOpts(r.toAccountId) + '</select></div>' +
          '<div class="row" style="margin-top:8px"><label class="switch small"><input type="checkbox" data-rpers="' + i + '"' + (r.toPersonal ? ' checked' : '') + '> Counts as my pay (money in to Personal)</label><button type="button" class="link small" data-rdel="' + i + '">Remove</button></div></div>').join('') +
        '<button type="button" class="btn sm" id="radd" style="margin-top:6px">+ Add a part</button>' +
        '<p class="small muted" style="margin:10px 0 0">Example for K200: ' + '<span id="wex">' + exampleText(WD.rules) + '</span></p></section>';
    }
    html += '<div class="stack"><button type="button" class="btn primary block" id="wsave">Save</button>';
    if (!isNew && biz) html += '<button type="button" class="btn danger block" id="wdel">Delete this wallet</button>';
    html += '</div>';
    view.innerHTML = html;

    const syncTotal = () => {
      const t = document.getElementById('wtot'); if (!t) return;
      const ok = M.rulesValid(WD.rules);
      t.textContent = 'Total ' + M.pct(M.rulesTotal(WD.rules)) + (ok ? '' : ' (needs 100%)'); t.className = ok ? 'total-ok' : 'total-bad';
      document.getElementById('wex').innerHTML = exampleText(WD.rules);
    };
    document.getElementById('wn').oninput = (e) => (WD.name = e.target.value);
    view.querySelectorAll('[data-color]').forEach((b) => (b.onclick = () => { WD.color = b.dataset.color; viewWallet(id); }));
    document.getElementById('wc').onchange = (e) => { WD.color = e.target.value; viewWallet(id); };
    if (biz) {
      document.getElementById('wi').onchange = (e) => (WD.incomeAccountId = e.target.value);
      view.querySelectorAll('[data-splitcat]').forEach((b) => (b.onclick = () => {
        const c = b.dataset.splitcat, list = WD.splitCategoryIds || (WD.splitCategoryIds = []);
        const i = list.indexOf(c); if (i >= 0) list.splice(i, 1); else list.push(c); viewWallet(id);
      }));
      view.querySelectorAll('[data-rl]').forEach((el) => (el.oninput = () => (WD.rules[+el.dataset.rl].label = el.value)));
      view.querySelectorAll('[data-rp]').forEach((el) => (el.oninput = () => { const n = parseFloat(el.value.replace(',', '.')); WD.rules[+el.dataset.rp].bp = isNaN(n) ? 0 : Math.round(n * 100); syncTotal(); }));
      view.querySelectorAll('[data-ra]').forEach((el) => (el.onchange = () => { WD.rules[+el.dataset.ra].toAccountId = el.value; syncTotal(); }));
      view.querySelectorAll('[data-rpers]').forEach((el) => (el.onchange = () => (WD.rules[+el.dataset.rpers].toPersonal = el.checked)));
      view.querySelectorAll('[data-rdel]').forEach((b) => (b.onclick = () => { WD.rules.splice(+b.dataset.rdel, 1); viewWallet(id); }));
      document.getElementById('radd').onclick = () => { WD.rules.push({ id: M.uid('r'), label: 'New part', bp: 0, toAccountId: (accts[0] || {}).id, toPersonal: false }); viewWallet(id); };
    }
    document.getElementById('wsave').onclick = async () => {
      WD.name = WD.name.trim();
      if (!WD.name) return toast('Give the wallet a name.');
      if (S.wallets.some((w) => w.id !== WD.id && w.name.toLowerCase() === WD.name.toLowerCase())) return toast('You already have a wallet with that name.');
      if (biz) {
        if (WD.rules.some((r) => !r.label.trim())) return toast('Every part needs a name.');
        if (!M.rulesValid(WD.rules)) return toast('The split must add up to exactly 100%. It is ' + M.pct(M.rulesTotal(WD.rules)) + '.');
      }
      const rec = clone(WD); delete rec._for;
      const ops = [{ store: 'wallets', put: rec }];
      if (isNew) ops.push(settingsOp({ currentWalletId: rec.id }));
      await commit(ops);
      WD = null;
      toast('Wallet saved');
      location.hash = '#/settings/wallets';
    };
    const del = document.getElementById('wdel');
    if (del) del.onclick = async () => {
      if (S.txns.some((t) => t.walletId === WD.id || t.toWalletId === WD.id)) return toast('This wallet has transactions, so it cannot be deleted.');
      if (!confirm('Delete the wallet "' + WD.name + '"?')) return;
      const ops = [{ store: 'wallets', del: WD.id }];
      if (S.settings.currentWalletId === WD.id) ops.push(settingsOp({ currentWalletId: personalWallet().id }));
      await commit(ops); WD = null; location.hash = '#/settings/wallets';
    };
  }
  function exampleText(rules) {
    if (!M.rulesValid(rules)) return 'fix the percentages first.';
    const a = M.splitAmounts(20000, rules);
    return rules.map((r, i) => fmt(a[i]) + ' to ' + esc(L.account(r.toAccountId))).join(', ');
  }

  // Categories
  function viewCategories() {
    setTitle('Categories');
    const group = (kind, title) => {
      const list = S.categories.filter((c) => c.kind === kind).sort(byOrder);
      return '<div class="section-title">' + title + '</div><section class="card"><ul class="list">' + list.map((c) => {
        const n = S.txns.filter((t) => t.categoryId === c.id).length;
        return '<li><button type="button" class="item" data-cat="' + c.id + '"><span class="main"><div class="t1">' + esc(c.name) + '</div><div class="t2">' + n + ' transaction' + (n === 1 ? '' : 's') + '</div></span><span class="amt">›</span></button></li>';
      }).join('') + '</ul></section>';
    };
    view.innerHTML = '<a class="link small" href="#/settings">‹ Settings</a>' + group('out', 'Money out') + group('in', 'Money in') + group('transfer', 'Transfers') + '<button type="button" class="btn primary block" id="cadd">Add category</button>';
    view.querySelectorAll('[data-cat]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); openCategory(b.dataset.cat); }));
    document.getElementById('cadd').onclick = () => openCategory(null);
  }
  const SYSTEM_CATS = ['c_client', 'c_salary', 'c_transfer'];
  function openCategory(id) {
    const c = id ? S.categories.find((x) => x.id === id) : { id: M.uid('c'), name: '', kind: 'out', order: S.categories.length + 1 };
    const used = id && (S.txns.some((t) => t.categoryId === id) || SYSTEM_CATS.includes(id) || S.wallets.some((w) => (w.splitCategoryIds || []).includes(id)));
    openForm({
      title: id ? 'Edit category' : 'Add category',
      fields: [{ name: 'name', label: 'Name', value: c.name }, { name: 'kind', label: 'Used for', type: 'select', value: c.kind, options: [['out', 'Money out'], ['in', 'Money in'], ['transfer', 'Transfers']] }],
      onSave: async (v) => {
        if (!v.name) return 'Give it a name.';
        if (S.categories.some((x) => x.id !== c.id && x.kind === v.kind && x.name.toLowerCase() === v.name.toLowerCase())) return 'That category already exists.';
        if (id && v.kind !== c.kind && used) return 'This category is in use, so its type cannot change.';
        await commit([{ store: 'categories', put: Object.assign(clone(c), { name: v.name, kind: v.kind }) }]);
      },
      onDelete: id ? async () => {
        if (used) { alert('"' + c.name + '" is in use, so it cannot be deleted. You can rename it.'); return false; }
        if (!confirm('Delete "' + c.name + '"?')) return false;
        await commit([{ store: 'categories', del: id }]);
      } : null,
    });
  }

  // Emergency fund goal
  function openGoal() {
    const g = S.settings.goal || {};
    openForm({
      title: 'Emergency fund goal',
      note: 'Choose the account or pot that holds your emergency fund. Its balance is your progress. You can add a pot (e.g. Zanaco · Emergency) under Accounts.',
      fields: [
        { name: 'target', label: 'Target', type: 'money', value: g.target ? M.plain(g.target).replace(/\.00$/, '') : '', placeholder: '0' },
        { name: 'accountId', label: 'Held in', type: 'select', value: g.accountId || '', options: [['', '— choose —']].concat(pickable().map((a) => [a.id, L.account(a.id)])) },
      ],
      onSave: async (v) => {
        const target = v.target === '' ? 0 : M.toNgwee(v.target);
        if (isNaN(target)) return 'Target must be a number.';
        if (target && !v.accountId) return 'Choose the account that holds the fund.';
        await commit([settingsOp({ goal: { target, accountId: v.accountId || null } })]);
        toast('Goal saved');
        if (location.hash.startsWith('#/settings/goal')) setTimeout(() => (location.hash = '#/home'), 0);
      },
    });
  }

  // Data: backup, restore, export
  async function viewData() {
    setTitle('Backup and restore');
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => false) : false;
    const lb = S.settings.lastBackup;
    view.innerHTML = '<a class="link small" href="#/settings">‹ Settings</a>' +
      '<section class="card" style="margin-top:8px"><h2>Backup</h2><p class="small muted" style="margin:0 0 12px">Saves everything (accounts, wallets, rules, transactions and splits) into one file. Keep it in Google Drive, WhatsApp to yourself or email, so you can move to a new phone.</p>' +
      '<button type="button" class="btn primary block" id="bk">Download backup file</button><div class="small muted" style="margin-top:8px">' + (lb ? 'Last backup: ' + new Date(lb).toLocaleString('en-GB') : 'No backup made yet.') + '</div></section>' +
      '<section class="card"><h2>Restore</h2><p class="small muted" style="margin:0 0 12px">Replaces everything on this phone with a backup file.</p><label class="btn block" for="rs">Choose backup file…</label><input id="rs" type="file" accept=".json,application/json" hidden></section>' +
      '<section class="card"><h2>Export</h2><p class="small muted" style="margin:0 0 12px">All transactions as a spreadsheet file. For filtered exports and PDF, use History.</p><button type="button" class="btn block" id="allcsv">Export all as CSV</button></section>' +
      '<section class="card"><h2>Storage</h2><p class="small" style="margin:0">' + (persisted ? '✓ This phone has agreed to keep your data even when space is low.' : 'Your data is saved on this phone. The browser has not promised to keep it when space runs low, so make regular backups. Installing the app to your home screen helps.') + '</p>' +
      '<p class="small muted">' + S.txns.length + ' transactions · ' + S.splits.length + ' splits</p><button type="button" class="btn danger block" id="erase">Erase everything</button></section>';
    document.getElementById('bk').onclick = async () => {
      const data = JSON.stringify(M.backup(S), null, 1);
      download(new Blob([data], { type: 'application/json' }), 'money-tracker-backup-' + M.today() + '.json');
      await commit([settingsOp({ lastBackup: Date.now() })]);
      toast('Backup downloaded'); viewData();
    };
    document.getElementById('allcsv').onclick = () => download(new Blob(['\ufeff' + M.toCSV(S, sortTxns(S.txns.slice()).reverse())], { type: 'text/csv;charset=utf-8' }), 'money-tracker-all-' + M.today() + '.csv');
    document.getElementById('rs').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      try {
        const st = M.readBackup(JSON.parse(await file.text()));
        if (!confirm('Replace everything on this phone with the backup from ' + file.name + '?\n\nIt has ' + st.txns.length + ' transactions. What is on this phone now (' + S.txns.length + ' transactions) will be replaced.')) return;
        await DB.replaceAll(st);
        S = st; L = M.lookup(S); updateBadge();
        toast('Backup restored'); location.hash = '#/home'; render();
      } catch (err) {
        alert('Could not restore: ' + (err instanceof SyntaxError ? 'the file is not a valid backup.' : err.message));
      }
    };
    document.getElementById('erase').onclick = async () => {
      const typed = prompt('This deletes every transaction, split and setting on this phone and cannot be undone. Make a backup first.\n\nType ERASE to continue.');
      if (typed !== 'ERASE') return;
      const st = M.seed();
      await DB.replaceAll(st);
      S = st; L = M.lookup(S); updateBadge();
      toast('Everything erased'); location.hash = '#/home'; render();
    };
  }

  // ---------- start ----------
  document.getElementById('fab').onclick = () => {
    const r = route();
    const w = r.name === 'split' ? (S.splits.find((s) => s.id === r.parts[1]) || {}).walletId : null;
    openTxnSheet({ walletId: w || currentWallet().id });
  };
  const net = () => (document.getElementById('offline').hidden = navigator.onLine);
  window.addEventListener('online', net); window.addEventListener('offline', net);

  async function start() {
    try {
      let st = await DB.load();
      if (!st) { st = M.seed(); await DB.replaceAll(st); }
      S = st; L = M.lookup(S);
      // Bank theme: move the two wallets off the old gold/navy starting colours, unless they were changed.
      if (!S.settings.colorsV2) {
        const ops = [];
        for (const [id, from, to] of [['w_snapsesh', '#d49c09', '#0E8C7E'], ['w_personal', '#0f1c38', '#1D5FD1']]) {
          const w = S.wallets.find((x) => x.id === id);
          if (w && String(w.color).toLowerCase() === from) ops.push({ store: 'wallets', put: Object.assign(clone(w), { color: to }) });
        }
        ops.push(settingsOp({ colorsV2: true }));
        await commit(ops);
      }
      updateBadge(); net(); render();
      DB.persist();
    } catch (e) {
      view.innerHTML = '<section class="card"><h2>Could not open your data</h2><p class="small">' + esc(e.message || e) + '</p><p class="small muted">If you are in a private/incognito window, open the app in a normal window.</p></section>';
    }
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  start();
})();
