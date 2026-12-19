// Checks the money maths: node tests/model.test.js
const assert = require('assert');
const M = require('../js/model.js');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('parses kwacha amounts into ngwee', () => {
  assert.strictEqual(M.toNgwee('200'), 20000);
  assert.strictEqual(M.toNgwee('K1,200.5'), 120050);
  assert.strictEqual(M.toNgwee('0.07'), 7);
  assert.ok(isNaN(M.toNgwee('abc')));
  assert.ok(isNaN(M.toNgwee('1.234')));
  assert.ok(isNaN(M.toNgwee('')));
});

t('formats ngwee as kwacha', () => {
  assert.strictEqual(M.fmt(6000), 'K60');
  assert.strictEqual(M.fmt(120050), 'K1,200.50');
  assert.strictEqual(M.fmt(-4000), '-K40');
});

t('K200 splits into 60 / 100 / 20 / 20', () => {
  const st = M.seed();
  const rules = st.wallets.find((w) => w.id === 'w_snapsesh').rules;
  assert.ok(M.rulesValid(rules));
  assert.deepStrictEqual(M.splitAmounts(20000, rules), [6000, 10000, 2000, 2000]);
});

t('odd amounts still add up exactly', () => {
  const rules = M.defaultRules();
  for (const total of [1, 7, 333, 9999, 12345, 100001]) {
    const a = M.splitAmounts(total, rules);
    assert.strictEqual(a.reduce((x, y) => x + y, 0), total, 'total ' + total);
  }
  const thirds = [{ bp: 3334, toAccountId: 'x' }, { bp: 3333, toAccountId: 'y' }, { bp: 3333, toAccountId: 'z' }];
  assert.deepStrictEqual(M.splitAmounts(100, thirds), [34, 33, 33]);
});

t('rules must add to 100%', () => {
  const r = M.defaultRules();
  r[0].bp = 2500;
  assert.ok(!M.rulesValid(r));
});

t('ticking the split moves money and pays the owner', () => {
  const st = M.seed();
  const inc = { id: 't1', walletId: 'w_snapsesh', type: 'in', amount: 20000, date: M.today(), accountId: 'a_airtel_wallet', categoryId: 'c_client', client: 'Banda' };
  st.txns.push(inc);
  const sp = M.makeSplit(inc, st.wallets[1].rules);
  assert.strictEqual(M.pendingLines(sp).length, 4);
  for (const l of sp.lines) { const tr = M.lineTransfer(sp, l, 'w_personal'); st.txns.push(tr); l.done = true; l.txnId = tr.id; }
  const b = M.balances(st);
  assert.strictEqual(b.a_airtel_wallet, 0);
  assert.strictEqual(b.a_airtel_card, 6000);
  assert.strictEqual(b.a_mtn_momo, 10000);
  assert.strictEqual(b.a_zanaco_sav, 2000);
  assert.strictEqual(b.a_zanaco_tax, 2000);
  assert.strictEqual(b.a_zanaco, 4000, 'Zanaco includes both pots');

  const biz = M.walletSummary(st, 'w_snapsesh', null, null);
  assert.strictEqual(biz.in, 20000);
  assert.strictEqual(biz.out, 6000, 'only the salary leaves the business ledger');
  assert.strictEqual(biz.paidOwner, 6000);
  assert.deepStrictEqual(biz.top, [], 'paying the owner is not counted as spending');
  const me = M.walletSummary(st, 'w_personal', null, null);
  assert.strictEqual(me.in, 6000, 'salary is money in for Personal');
  assert.strictEqual(me.out, 0);
});

t('money already in the right account needs no move', () => {
  const inc = { id: 't2', walletId: 'w_snapsesh', type: 'in', amount: 10000, date: M.today(), accountId: 'a_mtn_momo' };
  const sp = M.makeSplit(inc, M.defaultRules());
  assert.strictEqual(sp.lines.find((l) => l.toAccountId === 'a_mtn_momo').done, true);
  assert.strictEqual(M.pendingLines(sp).length, 3);
});

t('CSV escapes commas and quotes', () => {
  const st = M.seed();
  st.txns.push({ id: 'x', walletId: 'w_personal', type: 'out', amount: 1550, date: '2026-12-01', accountId: 'a_airtel_card', categoryId: 'c_food', note: 'Lunch, "nshima"' });
  const csv = M.toCSV(st, st.txns).split('\r\n');
  assert.strictEqual(csv[1], '2026-12-01,Personal,Money out,15.50,Airtel Money card,,,Food,,"Lunch, ""nshima"""');
});

t('backup round trip, and bad files are refused', () => {
  const st = M.seed();
  st.txns.push({ id: 'x', walletId: 'w_personal', type: 'out', amount: 100, date: '2026-12-01', accountId: 'a_airtel_card', categoryId: 'c_food' });
  const back = M.readBackup(JSON.parse(JSON.stringify(M.backup(st))));
  assert.strictEqual(back.txns.length, 1);
  assert.throws(() => M.readBackup({ hello: 1 }), /not a Money Tracker backup/);
  const broken = M.backup(st); broken.txns[0].amount = 1.5;
  assert.throws(() => M.readBackup(broken), /damaged/);
});

console.log('\n' + n + ' checks passed');
