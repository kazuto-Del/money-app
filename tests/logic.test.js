// 計算ルールのテスト。tests/index.html をブラウザで開くと実行される
import * as L from '../js/logic.js';

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, msg: e.message });
  }
}
function eq(actual, expected, label = '') {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label} 期待値 ${b} / 実際 ${a}`);
}

let n = 0;
const id = () => `id${++n}`;

function setup() {
  const s = L.defaultState(id);
  s.accounts.push({ id: 'bank', name: 'A銀行', type: 'bank', order: 0 }, { id: 'cash', name: '現金', type: 'cash', order: 1 });
  s.transactions.push(
    { id: 'i1', type: 'initial', amount: 100000, accountId: 'bank', date: '2026-11-01' },
    { id: 'i2', type: 'initial', amount: 5000, accountId: 'cash', date: '2026-11-01' }
  );
  return s;
}

test('最初の残高だけなら、合計資産は口座の合計', () => {
  const s = setup();
  eq(L.totalAssets(s), 105000);
  eq(L.accountBalance(s, 'bank'), 100000);
});

test('入金で増え、支出で減る', () => {
  const s = setup();
  s.transactions.push(
    { id: 't1', type: 'income', amount: 20000, accountId: 'bank', date: '2026-11-10' },
    { id: 't2', type: 'expense', amount: 1500, accountId: 'cash', date: '2026-11-11' }
  );
  eq(L.accountBalance(s, 'bank'), 120000);
  eq(L.accountBalance(s, 'cash'), 3500);
  eq(L.totalAssets(s), 123500);
});

test('振替は口座の残高を動かすが、合計資産は変わらない', () => {
  const s = setup();
  s.transactions.push({ id: 't1', type: 'transfer', amount: 10000, accountId: 'bank', toAccountId: 'cash', date: '2026-11-12' });
  eq(L.accountBalance(s, 'bank'), 90000);
  eq(L.accountBalance(s, 'cash'), 15000);
  eq(L.totalAssets(s), 105000);
});

test('振替はまとめの入金・支出に含まない', () => {
  const s = setup();
  s.transactions.push({ id: 't1', type: 'transfer', amount: 10000, accountId: 'bank', toAccountId: 'cash', date: '2026-11-12' });
  const m = L.monthSummary(s, '2026-11');
  eq([m.income, m.expense], [0, 0]);
});

test('使えるお金 = 合計資産 − 未払いの予定', () => {
  const s = setup();
  s.payments.push(
    { id: 'p1', name: 'カード', amount: 30000, accountId: 'bank', dueDate: '2026-11-27', status: 'pending', createdOn: '2026-11-05' },
    { id: 'p2', name: '済み', amount: 999, accountId: 'bank', dueDate: '2026-11-02', status: 'paid', createdOn: '2026-11-01', paidOn: '2026-11-02' }
  );
  eq(L.availableMoney(s), 75000);
});

test('支払い済みにすると口座から引かれ、使えるお金は変わらない', () => {
  const s = setup();
  s.payments.push({ id: 'p1', name: 'カード', amount: 30000, accountId: 'bank', dueDate: '2026-11-27', categoryId: null, status: 'pending', createdOn: '2026-11-05' });
  const before = L.availableMoney(s);
  L.payPayment(s, 'p1', '2026-11-20', id);
  eq(L.accountBalance(s, 'bank'), 70000);
  eq(L.availableMoney(s), before);
  eq(s.payments[0].status, 'paid');
  eq(s.payments[0].paidOn, '2026-11-20', '早く払えば今日の日付');
});

test('期限を過ぎてから支払い済みにすると、引き落とし日の日付で記録', () => {
  const s = setup();
  s.payments.push({ id: 'p1', name: '家賃', amount: 50000, accountId: 'bank', dueDate: '2026-11-25', status: 'pending', createdOn: '2026-11-01' });
  L.payPayment(s, 'p1', '2026-11-29', id);
  eq(s.payments[0].paidOn, '2026-11-25');
});

test('支払いの記録を消すと、予定は未払いに戻る', () => {
  const s = setup();
  s.payments.push({ id: 'p1', name: 'カード', amount: 30000, accountId: 'bank', dueDate: '2026-11-27', status: 'pending', createdOn: '2026-11-05' });
  const tx = L.payPayment(s, 'p1', '2026-11-27', id);
  L.deleteTransaction(s, tx.id);
  eq(s.payments[0].status, 'pending');
  eq(L.accountBalance(s, 'bank'), 100000);
});

test('期限切れの判定', () => {
  const p = { status: 'pending', dueDate: '2026-11-25' };
  eq(L.isOverdue(p, '2026-11-25'), false, '当日はまだ');
  eq(L.isOverdue(p, '2026-11-26'), true);
  eq(L.isOverdue({ ...p, status: 'paid' }, '2026-12-01'), false);
});

test('毎月の支払いは今月分まで作られ、2回目は増えない', () => {
  const s = setup();
  s.recurring.push({ id: 'r1', name: '家賃', amount: 50000, accountId: 'bank', day: 31, categoryId: null, startMonth: '2026-01', active: true, generated: [], createdOn: '2026-01-01' });
  L.generateRecurring(s, '2026-02-10', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-01-31', '2026-02-28'], '31日は2月なら28日');
  eq(L.generateRecurring(s, '2026-02-20', id), false);
  eq(s.payments.length, 2);
});

test('作られた予定を消しても、作り直されない', () => {
  const s = setup();
  s.recurring.push({ id: 'r1', name: 'サブスク', amount: 1000, accountId: 'bank', day: 5, categoryId: null, startMonth: '2026-11', active: true, generated: [], createdOn: '2026-11-01' });
  L.generateRecurring(s, '2026-11-10', id);
  s.payments = [];
  L.generateRecurring(s, '2026-11-11', id);
  eq(s.payments.length, 0);
});

test('止めた毎月の支払いは作られない', () => {
  const s = setup();
  s.recurring.push({ id: 'r1', name: 'x', amount: 1000, accountId: 'bank', day: 5, startMonth: '2026-11', active: false, generated: [], createdOn: '2026-11-01' });
  eq(L.generateRecurring(s, '2026-11-10', id), false);
});

test('残高の修正は差額を記録する', () => {
  const s = setup();
  const tx = L.adjustBalance(s, 'bank', 98765, '2026-11-15', id);
  eq(tx.amount, -1235);
  eq(L.accountBalance(s, 'bank'), 98765);
  eq(L.adjustBalance(s, 'bank', 98765, '2026-11-15', id), null, '同じなら何もしない');
});

test('グラフ用の毎日の値', () => {
  const s = setup();
  s.transactions.push({ id: 't1', type: 'expense', amount: 5000, accountId: 'bank', date: '2026-11-03' });
  s.payments.push({ id: 'p1', name: 'カード', amount: 1000, accountId: 'bank', dueDate: '2026-11-10', status: 'paid', createdOn: '2026-11-02', paidOn: '2026-11-04' });
  const pts = L.dailySeries(s, '2026-10-31', '2026-11-05');
  eq(pts.map((p) => p.assets), [0, 105000, 105000, 100000, 100000, 100000]);
  eq(pts.map((p) => p.available), [0, 105000, 104000, 99000, 100000, 100000]);
});

test('カテゴリ別のまとめ（大きい順）', () => {
  const s = setup();
  const food = L.findCategoryByName(s, '食費').id;
  const fun = L.findCategoryByName(s, '娯楽').id;
  s.transactions.push(
    { id: 'a', type: 'expense', amount: 1000, accountId: 'bank', date: '2026-11-03', categoryId: food },
    { id: 'b', type: 'expense', amount: 3000, accountId: 'bank', date: '2026-11-04', categoryId: fun },
    { id: 'c', type: 'expense', amount: 500, accountId: 'bank', date: '2026-11-05', categoryId: food },
    { id: 'd', type: 'expense', amount: 700, accountId: 'bank', date: '2026-10-05', categoryId: food },
    { id: 'e', type: 'income', amount: 9000, accountId: 'bank', date: '2026-11-25' }
  );
  const m = L.monthSummary(s, '2026-11');
  eq(m.byCategory.map((c) => [c.name, c.total]), [['娯楽', 3000], ['食費', 1500]]);
  eq([m.income, m.expense], [9000, 4500]);
});

test('金額の入力の読み取り', () => {
  eq(L.parseAmount('1,234'), 1234);
  eq(L.parseAmount('１２３４'), 1234);
  eq(L.parseAmount('¥500円'), 500);
  eq(L.parseAmount('-300'), -300);
  eq(L.parseAmount('12.5'), null);
  eq(L.parseAmount('abc'), null);
  eq(L.parseAmount(''), null);
});

test('日付の計算', () => {
  eq(L.addMonths('2026-12', 1), '2027-01');
  eq(L.addMonths('2026-01', -1), '2025-12');
  eq(L.dueDateFor('2028-02', 31), '2028-02-29');
  eq(L.addDays('2026-12-31', 1), '2027-01-01');
});

test('バックアップの確認', () => {
  eq(L.validateState(setup()), null);
  eq(typeof L.validateState({ accounts: [] }), 'string');
});

// 結果を表示
const failed = results.filter((r) => !r.ok);
document.getElementById('summary').textContent = failed.length ? `❌ ${failed.length} 件失敗 / ${results.length} 件` : `✅ すべて成功（${results.length} 件）`;
document.getElementById('list').innerHTML = results
  .map((r) => `<li>${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : `<br><small>${r.msg}</small>`}</li>`)
  .join('');
window.__testResults = { total: results.length, failed };
