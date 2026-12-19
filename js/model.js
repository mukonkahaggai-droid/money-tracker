/* Money Tracker — data model and the maths.
   No screen code here, so the same file runs in the browser and in Node tests.

   All money is stored as whole ngwee (K1 = 100 ngwee) so sums never drift.
   Split percentages are stored as basis points (30% = 3000) and must add to 10000. */
(function (root) {
  'use strict';

  const SCHEMA = 1;

  // ---------- small helpers ----------
  const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function today() {
    const d = new Date();
    return isoDate(d);
  }
  function isoDate(d) {
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function addDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    return isoDate(new Date(y, m - 1, d + n));
  }

  /** "1,200.50" / "K200" / "200" -> ngwee integer, or NaN. */
  function toNgwee(input) {
    if (typeof input === 'number') return Math.round(input * 100);
    const s = String(input || '').replace(/[k,\s]/gi, '');
    if (!/^\d*\.?\d{0,2}$/.test(s) || s === '' || s === '.') return NaN;
    const [whole, frac = ''] = s.split('.');
    return Number(whole || 0) * 100 + Number((frac + '00').slice(0, 2));
  }

  /** ngwee -> "K1,200" or "K1,200.50" (or "-K40"). */
  function fmt(n, opts) {
    n = Math.round(n || 0);
    const neg = n < 0;
    const abs = Math.abs(n);
    const whole = Math.floor(abs / 100).toLocaleString('en-US');
    const frac = abs % 100;
    const always = opts && opts.cents;
    const body = 'K' + whole + (frac || always ? '.' + String(frac).padStart(2, '0') : '');
    return (neg ? '-' : '') + body;
  }
  /** ngwee -> "1200.50" for inputs and CSV. */
  function plain(n) {
    n = Math.round(n || 0);
    const neg = n < 0, abs = Math.abs(n);
    return (neg ? '-' : '') + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
  }
  const pct = (bp) => (bp / 100).toString().replace(/\.0+$/, '') + '%';

  // ---------- starting data ----------
  function seed() {
    const accounts = [
      { id: 'a_airtel_wallet', name: 'Airtel Money wallet', kind: 'mobile', note: 'Income inbox', opening: 0, order: 1 },
      { id: 'a_airtel_card', name: 'Airtel Money card', kind: 'card', note: 'My salary', opening: 0, order: 2 },
      { id: 'a_mtn_momo', name: 'MTN MoMo', kind: 'mobile', note: 'SnapSesh day-to-day', opening: 0, order: 3 },
      { id: 'a_mtn_card', name: 'MTN MoMo card', kind: 'card', note: 'Online payments', opening: 0, order: 4 },
      { id: 'a_zanaco', name: 'Zanaco', kind: 'bank', note: 'Savings and tax', opening: 0, order: 5 },
      { id: 'a_zanaco_sav', name: 'Savings pot', kind: 'pot', parentId: 'a_zanaco', opening: 0, order: 6 },
      { id: 'a_zanaco_tax', name: 'Tax pot', kind: 'pot', parentId: 'a_zanaco', opening: 0, order: 7 },
    ];
    const categories = [
      ['c_client', 'Client payment', 'in'],
      ['c_salary', 'Owner salary', 'in'],
      ['c_other_in', 'Other income', 'in'],
      ['c_equipment', 'Equipment', 'out'],
      ['c_data', 'Data / airtime', 'out'],
      ['c_transport', 'Transport', 'out'],
      ['c_rent', 'Rent', 'out'],
      ['c_food', 'Food', 'out'],
      ['c_software', 'Software subscriptions', 'out'],
      ['c_ads', 'Ads', 'out'],
      ['c_bills', 'Bills & utilities', 'out'],
      ['c_family', 'Family', 'out'],
      ['c_fees', 'Charges & fees', 'out'],
      ['c_other_out', 'Other spending', 'out'],
      ['c_transfer', 'Transfer', 'transfer'],
      ['c_topup', 'Card top-up', 'transfer'],
    ].map(([id, name, kind], i) => ({ id, name, kind, order: i }));

    const wallets = [
      { id: 'w_personal', name: 'Personal', type: 'personal', color: '#1D5FD1', order: 0 },
      {
        id: 'w_snapsesh', name: 'SnapSesh Media', type: 'business', color: '#0E8C7E', order: 1,
        incomeAccountId: 'a_airtel_wallet',
        splitCategoryIds: ['c_client'],
        rules: defaultRules(),
      },
    ];
    const settings = { id: 'settings', schema: SCHEMA, goal: { target: 0, accountId: null }, currentWalletId: 'w_snapsesh' };
    return { accounts, wallets, categories, txns: [], splits: [], settings };
  }

  function defaultRules() {
    return [
      { id: 'r_salary', label: 'Owner salary', bp: 3000, toAccountId: 'a_airtel_card', toPersonal: true },
      { id: 'r_ops', label: 'Business day-to-day', bp: 5000, toAccountId: 'a_mtn_momo', toPersonal: false },
      { id: 'r_save', label: 'Business savings', bp: 1000, toAccountId: 'a_zanaco_sav', toPersonal: false },
      { id: 'r_tax', label: 'Tax set-aside', bp: 1000, toAccountId: 'a_zanaco_tax', toPersonal: false },
    ];
  }

  // ---------- split maths ----------
  const rulesTotal = (rules) => rules.reduce((s, r) => s + (Number(r.bp) || 0), 0);
  const rulesValid = (rules) => rules.length > 0 && rulesTotal(rules) === 10000 && rules.every((r) => r.bp >= 0 && r.toAccountId);

  /** Share `total` ngwee by the rules. Uses largest-remainder rounding so the lines add up exactly. */
  function splitAmounts(total, rules) {
    const raw = rules.map((r) => (total * r.bp) / 10000);
    const out = raw.map(Math.floor);
    let left = total - out.reduce((a, b) => a + b, 0);
    const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]] += 1;
    return out;
  }

  /** Build the "where to send it" record for an income transaction. */
  function makeSplit(txn, rules) {
    const amounts = splitAmounts(txn.amount, rules);
    return {
      id: uid('s'),
      walletId: txn.walletId,
      txnId: txn.id,
      fromAccountId: txn.accountId,
      total: txn.amount,
      date: txn.date,
      client: txn.client || '',
      createdAt: Date.now(),
      lines: rules.map((r, i) => ({
        id: uid('l'),
        label: r.label,
        bp: r.bp,
        amount: amounts[i],
        toAccountId: r.toAccountId,
        toPersonal: !!r.toPersonal,
        // Money that already landed in the right place needs no move, unless it is salary
        // (salary still has to be recorded as pay to the Personal wallet).
        done: r.toAccountId === txn.accountId && !r.toPersonal,
        txnId: null,
      })),
    };
  }

  /** The transfer transaction recorded when a split line is ticked. */
  function lineTransfer(split, line, personalWalletId) {
    return {
      id: uid('t'),
      walletId: split.walletId,
      type: 'transfer',
      amount: line.amount,
      date: today(),
      accountId: split.fromAccountId,
      toAccountId: line.toAccountId,
      toWalletId: line.toPersonal ? personalWalletId : null,
      categoryId: line.toPersonal ? 'c_salary' : 'c_transfer',
      note: line.label + (split.client ? ' — ' + split.client : ''),
      client: '',
      splitId: split.id,
      lineId: line.id,
      createdAt: Date.now(),
    };
  }

  const pendingLines = (split) => split.lines.filter((l) => !l.done);
  const pendingCount = (splits) => splits.reduce((n, s) => n + pendingLines(s).length, 0);

  // ---------- balances and totals ----------
  /** Balance of every account; a parent (Zanaco) includes its pots. */
  function balances(state) {
    const b = {};
    for (const a of state.accounts) b[a.id] = a.opening || 0;
    for (const t of state.txns) {
      if (t.type === 'in') b[t.accountId] = (b[t.accountId] || 0) + t.amount;
      else if (t.type === 'out') b[t.accountId] = (b[t.accountId] || 0) - t.amount;
      else if (t.type === 'transfer') {
        b[t.accountId] = (b[t.accountId] || 0) - t.amount;
        b[t.toAccountId] = (b[t.toAccountId] || 0) + t.amount;
      }
    }
    const own = Object.assign({}, b);
    for (const a of state.accounts) if (a.parentId) b[a.parentId] = (b[a.parentId] || 0) + own[a.id];
    return b;
  }

  /** How a transaction counts for one wallet: +amount (money in), -amount (money out) or 0. */
  function walletEffect(t, walletId) {
    if (t.type === 'in') return t.walletId === walletId ? t.amount : 0;
    if (t.type === 'out') return t.walletId === walletId ? -t.amount : 0;
    if (t.type === 'transfer' && t.toWalletId && t.toWalletId !== t.walletId) {
      if (t.walletId === walletId) return -t.amount; // e.g. SnapSesh paying the owner
      if (t.toWalletId === walletId) return t.amount; // e.g. Personal receiving salary
    }
    return 0;
  }

  /** Transactions that touch a wallet, including salary arriving from a business. */
  const inWallet = (t, walletId) => t.walletId === walletId || t.toWalletId === walletId;

  function inRange(t, from, to) {
    return (!from || t.date >= from) && (!to || t.date <= to);
  }

  /** In, out, net and spending by category for one wallet in a date range. */
  function walletSummary(state, walletId, from, to) {
    let tin = 0, tout = 0, paidOwner = 0;
    const byCat = {};
    for (const t of state.txns) {
      if (!inRange(t, from, to)) continue;
      const e = walletEffect(t, walletId);
      if (e > 0) tin += e;
      if (e < 0) {
        tout -= e;
        // Paying the owner is money out of the business, but it is shown as "paid you", not as spending.
        if (t.type === 'transfer' && t.walletId === walletId) paidOwner -= e;
        else byCat[t.categoryId] = (byCat[t.categoryId] || 0) - e;
      }
    }
    const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    return { in: tin, out: tout, net: tin - tout, byCat, top, paidOwner };
  }

  /** Money set aside for the emergency fund: the balance of the chosen account or pot. */
  function goalProgress(state, bal) {
    const g = state.settings.goal || {};
    const saved = g.accountId ? bal[g.accountId] || 0 : 0;
    const ratio = g.target > 0 ? Math.max(0, Math.min(1, saved / g.target)) : 0;
    return { target: g.target || 0, saved, ratio, accountId: g.accountId };
  }

  // ---------- export ----------
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(state, txns) {
    const name = lookup(state);
    const head = ['Date', 'Wallet', 'Type', 'Amount (ZMW)', 'From account', 'To account', 'To wallet', 'Category', 'Client', 'Note'];
    const rows = txns.map((t) => [
      t.date, name.wallet(t.walletId), t.type === 'in' ? 'Money in' : t.type === 'out' ? 'Money out' : 'Transfer',
      plain(t.amount), name.account(t.accountId), t.type === 'transfer' ? name.account(t.toAccountId) : '',
      t.toWalletId ? name.wallet(t.toWalletId) : '', name.category(t.categoryId), t.client || '', t.note || '',
    ]);
    return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  function lookup(state) {
    const by = (list) => { const m = {}; list.forEach((x) => (m[x.id] = x)); return m; };
    const A = by(state.accounts), W = by(state.wallets), C = by(state.categories);
    return {
      account: (id) => { const a = A[id]; if (!a) return ''; const p = a.parentId && A[a.parentId]; return p ? p.name + ' · ' + a.name : a.name; },
      wallet: (id) => (W[id] ? W[id].name : ''),
      category: (id) => (C[id] ? C[id].name : ''),
      A, W, C,
    };
  }

  // ---------- backup ----------
  const STORES = ['accounts', 'wallets', 'categories', 'txns', 'splits'];
  function backup(state) {
    const out = { app: 'money-tracker', schema: SCHEMA, exportedAt: new Date().toISOString(), settings: state.settings };
    for (const k of STORES) out[k] = state[k];
    return out;
  }
  /** Check a backup file before it replaces anything. Returns the state, or throws a plain message. */
  function readBackup(obj) {
    if (!obj || obj.app !== 'money-tracker') throw new Error('This is not a Money Tracker backup file.');
    if (obj.schema > SCHEMA) throw new Error('This backup is from a newer version of the app. Update the app first.');
    for (const k of STORES) if (!Array.isArray(obj[k])) throw new Error('The backup is incomplete (' + k + ' missing).');
    if (!obj.wallets.some((w) => w.type === 'personal')) throw new Error('The backup has no Personal wallet.');
    const bad = obj.txns.find((t) => !Number.isInteger(t.amount) || !t.date || !t.walletId);
    if (bad) throw new Error('The backup has a damaged transaction (' + (bad.id || '?') + ').');
    const st = { settings: Object.assign({ id: 'settings', goal: { target: 0, accountId: null } }, obj.settings, { schema: SCHEMA }) };
    for (const k of STORES) st[k] = obj[k];
    return st;
  }

  const Model = {
    SCHEMA, STORES, uid, today, isoDate, addDays, toNgwee, fmt, plain, pct, seed, defaultRules,
    rulesTotal, rulesValid, splitAmounts, makeSplit, lineTransfer, pendingLines, pendingCount,
    balances, walletEffect, inWallet, inRange, walletSummary, goalProgress, toCSV, lookup, backup, readBackup,
  };
  root.Model = Model;
  if (typeof module !== 'undefined' && module.exports) module.exports = Model;
})(typeof window !== 'undefined' ? window : globalThis);
