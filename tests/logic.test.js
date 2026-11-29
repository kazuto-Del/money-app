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

test('月末なら、来月の家賃も支払い予定に入り「使えるお金」から引かれる', () => {
  const s = setup();
  s.recurring.push({ id: 'r1', name: '家賃', amount: 50000, accountId: 'bank', day: 25, categoryId: null, startMonth: '2026-12', active: true, generated: [], createdOn: '2026-11-29' });
  L.generateRecurring(s, '2026-11-29', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-12-25']);
  eq(L.availableMoney(s), 105000 - 50000);
});

test('引き落とし日が31日より先の分は、まだ作らない', () => {
  const s = setup();
  s.recurring.push({ id: 'r1', name: 'サブスク', amount: 1000, accountId: 'bank', day: 31, categoryId: null, startMonth: '2026-11', active: true, generated: [], createdOn: '2026-11-01' });
  L.generateRecurring(s, '2026-11-29', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-11-30'], '12/31 は 32 日先');
  L.generateRecurring(s, '2026-11-30', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-11-30', '2026-12-31'], '1日たてば出てくる');
  eq(s.payments[1].createdOn, '2026-11-30', 'グラフでは31日前から未払いとして数える');
});

test('毎月の支払いを変更すると、まだ来ていない予定も変わる', () => {
  const s = setup();
  const r = { id: 'r1', name: '家賃', amount: 50000, accountId: 'bank', day: 25, categoryId: null, startMonth: '2026-11', active: true, generated: [], createdOn: '2026-11-01' };
  s.recurring.push(r);
  L.generateRecurring(s, '2026-11-29', id); // 11/25（過ぎた） と 12/25
  L.updateRecurring(s, r, { name: '家賃', amount: 52000, accountId: 'bank', day: 27, categoryId: null }, true, '2026-11-29', id);
  eq(s.payments.map((p) => [p.dueDate, p.amount]), [['2026-11-25', 50000], ['2026-12-27', 52000]], '過ぎた回はそのまま');
});

test('毎月の支払いを止めると先の予定が消え、再開すると作り直される', () => {
  const s = setup();
  const r = { id: 'r1', name: 'サブスク', amount: 1000, accountId: 'bank', day: 10, categoryId: null, startMonth: '2026-11', active: true, generated: [], createdOn: '2026-11-01' };
  s.recurring.push(r);
  L.generateRecurring(s, '2026-11-29', id); // 11/10 と 12/10
  L.updateRecurring(s, r, {}, false, '2026-11-29', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-11-10'], '先の予定だけ消える');
  L.updateRecurring(s, r, {}, true, '2026-11-29', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-11-10', '2026-12-10']);
});

test('止めていた間の月は、再開しても作らない', () => {
  const s = setup();
  const r = { id: 'r1', name: 'x', amount: 1000, accountId: 'bank', day: 10, categoryId: null, startMonth: '2026-09', active: false, generated: ['2026-09'], createdOn: '2026-09-01' };
  s.recurring.push(r);
  L.updateRecurring(s, r, {}, true, '2026-11-29', id);
  eq(s.payments.map((p) => p.dueDate), ['2026-12-10']);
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

// ---------- 履歴の検索 ----------
function searchSetup() {
  const s = setup();
  s.cards.push({ id: 'c1', name: '楽天カード', accountId: 'bank', dueDay: 27, closingDay: 31, payOffset: 1 });
  const food = L.findCategoryByName(s, '食費').id;
  const fun = L.findCategoryByName(s, '娯楽').id;
  s.transactions.push(
    { id: 'a', type: 'expense', amount: 680, accountId: 'cash', date: '2026-10-03', categoryId: food, memo: 'セブンイレブン' },
    { id: 'b', type: 'expense', amount: 1280, accountId: 'bank', date: '2026-10-20', categoryId: food, memo: 'ｾﾌﾞﾝ 弁当' },
    { id: 'c', type: 'expense', amount: 3000, accountId: 'bank', date: '2026-11-05', categoryId: fun, memo: '映画' },
    { id: 'd', type: 'income', amount: 230000, accountId: 'bank', date: '2026-11-25', categoryId: L.findCategoryByName(s, '給料').id, memo: '給料' },
    { id: 'e', type: 'transfer', amount: 10000, accountId: 'bank', toAccountId: 'cash', date: '2026-11-26', memo: '' }
  );
  L.addCardPurchase(s, { cardId: 'c1', amount: 2500, date: '2026-11-10', memo: 'セブン', categoryId: food }, '2026-11-10', id);
  return { s, food, fun };
}

test('検索：メモで探す（全角・半角カナの違いは無視）と合計', () => {
  const { s } = searchSetup();
  const r = L.searchTransactions(s, { q: 'セブン' }, '2026-11-29');
  eq(r.items.map((t) => t.amount), [2500, 1280, 680], '新しい順、ｾﾌﾞﾝ も見つかる');
  eq([r.count, r.expense, r.income], [3, 4460, 0], 'カード払いも支出の合計に入る');
});

test('検索：先月だけ、カテゴリだけで絞り込む', () => {
  const { s, food, fun } = searchSetup();
  eq(L.searchTransactions(s, { q: 'セブン', period: 'lastMonth' }, '2026-11-29').expense, 1960);
  eq(L.searchTransactions(s, { categoryId: fun }, '2026-11-29').items.map((t) => t.memo), ['映画']);
  eq(L.searchTransactions(s, { categoryId: food, period: 'thisMonth' }, '2026-11-29').count, 1);
});

test('検索：口座・カード・種類で絞り込む', () => {
  const { s } = searchSetup();
  eq(L.searchTransactions(s, { accountId: 'cash' }, '2026-11-29').items.map((t) => t.id), ['e', 'i2', 'a'], '振替先と最初の残高（11/1）も含む');
  eq(L.searchTransactions(s, { accountId: 'card:c1' }, '2026-11-29').items.map((t) => t.amount), [2500]);
  eq(L.searchTransactions(s, { type: 'income' }, '2026-11-29').income, 230000);
  eq(L.searchTransactions(s, { type: 'adjust' }, '2026-11-29').count, 2, '最初の残高も「その他」に入る');
});

test('検索：金額・カテゴリ名・口座名でも見つかる。複数の言葉はすべて含むもの', () => {
  const { s } = searchSetup();
  eq(L.searchTransactions(s, { q: '1,280' }, '2026-11-29').items.map((t) => t.id), ['b']);
  eq(L.searchTransactions(s, { q: '娯楽' }, '2026-11-29').items.map((t) => t.id), ['c']);
  eq(L.searchTransactions(s, { q: 'セブン 弁当' }, '2026-11-29').items.map((t) => t.id), ['b']);
  eq(L.searchTransactions(s, { q: 'A銀行 映画' }, '2026-11-29').count, 1);
});

test('期間の範囲', () => {
  eq(L.periodRange('lastMonth', '2027-01-15'), ['2026-12-01', '2026-12-31']);
  eq(L.periodRange('3m', '2026-11-29'), ['2026-09-01', '2026-11-29']);
  eq(L.periodRange('thisYear', '2026-11-29'), ['2026-01-01', '2026-11-29']);
  eq(L.periodRange('all', '2026-11-29'), [null, null]);
});

// ---------- 入金予定 ----------
function salaryRule(s, extra = {}) {
  return { id: 'in1', name: '給料', amount: 250000, accountId: 'bank', day: 25, categoryId: L.findCategoryByName(s, '給料').id, startMonth: '2026-11', active: true, generated: [], createdOn: '2026-11-01', ...extra };
}

test('毎月の入金から入金予定が作られ、使えるお金には足さない', () => {
  const s = setup();
  s.incomeRules.push(salaryRule(s));
  L.generateRecurring(s, '2026-11-29', id);
  eq(s.incomes.map((i) => i.dueDate), ['2026-11-25', '2026-12-25']);
  eq(L.availableMoney(s), 105000, '入金予定は足さない');
  eq(s.payments.length, 0, '支払い予定には入らない');
});

test('入金済みにすると、実際の金額で口座に足される', () => {
  const s = setup();
  s.incomeRules.push(salaryRule(s));
  L.generateRecurring(s, '2026-11-20', id);
  const inc = s.incomes[0];
  L.receiveIncome(s, inc.id, 248500, '2026-11-25', id);
  eq(L.accountBalance(s, 'bank'), 348500);
  eq([inc.status, inc.amount, inc.receivedOn], ['received', 248500, '2026-11-25']);
  eq(L.monthSummary(s, '2026-11').income, 248500, 'まとめの入金にも入る');
});

test('入金の記録を消すと、入金予定に戻る', () => {
  const s = setup();
  s.incomeRules.push(salaryRule(s));
  L.generateRecurring(s, '2026-11-20', id);
  const tx = L.receiveIncome(s, s.incomes[0].id, 250000, '2026-11-25', id);
  L.deleteTransaction(s, tx.id);
  eq(s.incomes[0].status, 'pending');
  eq(L.accountBalance(s, 'bank'), 100000);
});

test('次の給料日までに使えるお金：給料日より後の支払いは引かない', () => {
  const s = setup();
  s.incomeRules.push(salaryRule(s));
  L.generateRecurring(s, '2026-11-29', id);
  L.receiveIncome(s, s.incomes[0].id, 250000, '2026-11-29', id); // 11/25分は確認済み
  s.payments.push(
    { id: 'p1', name: '家賃', amount: 55000, accountId: 'bank', dueDate: '2026-12-20', status: 'pending', createdOn: '2026-11-20' },
    { id: 'p2', name: 'カード', amount: 30000, accountId: 'bank', dueDate: '2026-12-27', status: 'pending', createdOn: '2026-11-20' },
    { id: 'p3', name: '同じ日', amount: 1000, accountId: 'bank', dueDate: '2026-12-25', status: 'pending', createdOn: '2026-11-20' }
  );
  const u = L.untilPayday(s, '2026-11-29');
  eq(u.payday.dueDate, '2026-12-25');
  eq(u.days, 26);
  eq(u.amount, 355000 - 55000 - 1000, '12/27 のカードは引かない、給料日当日の分は引く');
  eq(u.perDay, Math.floor(299000 / 26));
});

test('給料以外の入金予定は「次の給料日」にしない', () => {
  const s = setup();
  s.incomes.push({ id: 'x', name: 'お小遣い', amount: 5000, accountId: 'bank', dueDate: '2026-12-01', categoryId: L.findCategoryByName(s, 'お小遣い').id, status: 'pending', createdOn: '2026-11-29' });
  eq(L.untilPayday(s, '2026-11-29'), null);
});

test('給料日当日は1日あたりを出さない', () => {
  const s = setup();
  s.incomeRules.push(salaryRule(s));
  L.generateRecurring(s, '2026-11-25', id);
  const u = L.untilPayday(s, '2026-11-25');
  eq([u.days, u.perDay], [0, null]);
});

test('毎月の入金を変更・停止すると、先の入金予定も変わる', () => {
  const s = setup();
  const r = salaryRule(s);
  s.incomeRules.push(r);
  L.generateRecurring(s, '2026-11-29', id);
  L.updateRecurring(s, r, { amount: 260000, day: 24 }, true, '2026-11-29', id);
  eq(s.incomes.map((i) => [i.dueDate, i.amount]), [['2026-11-25', 250000], ['2026-12-24', 260000]]);
  L.updateRecurring(s, r, {}, false, '2026-11-29', id);
  eq(s.incomes.map((i) => i.dueDate), ['2026-11-25']);
  eq(s.payments.length, 0, '支払い予定には触らない');
});

// ---------- 予算 ----------
test('予算：口座からの支出とカード払いを数え、カードの請求の引き落としは数えない', () => {
  const s = setup();
  s.cards.push({ id: 'c1', name: 'カード', accountId: 'bank', dueDay: 27, closingDay: 31, payOffset: 1 });
  const food = L.findCategoryByName(s, '食費').id;
  const cardPay = L.findCategoryByName(s, 'カード支払い').id;
  s.budgets = { [food]: 30000, [cardPay]: 99999 };
  s.transactions.push({ id: 'e1', type: 'expense', amount: 10000, accountId: 'bank', date: '2026-11-05', categoryId: food });
  s.transactions.push({ id: 'e2', type: 'expense', amount: 9999, accountId: 'bank', date: '2026-10-05', categoryId: food }); // 先月
  L.addCardPurchase(s, { cardId: 'c1', amount: 15000, date: '2026-11-10', categoryId: food }, '2026-11-10', id);
  const bill = L.addCardPurchase(s, { cardId: 'c1', amount: 1, date: '2026-10-10', categoryId: null }, '2026-10-10', id).payment;
  L.payPayment(s, bill.id, '2026-11-27', id); // カード支払いカテゴリの引き落とし
  const u = L.budgetUsage(s, '2026-11');
  const f = u.items.find((i) => i.name === '食費');
  eq([f.spent, f.remaining, f.level], [25000, 5000, 'warn']);
  eq(u.items.find((i) => i.name === 'カード支払い').spent, 0, '請求の引き落としは数えない');
});

test('予算：8割で warn、超えたら over', () => {
  eq(L.budgetLevel(7999, 10000), 'ok');
  eq(L.budgetLevel(8000, 10000), 'warn');
  eq(L.budgetLevel(10000, 10000), 'warn');
  eq(L.budgetLevel(10001, 10000), 'over');
});

test('予算：予算を決めていないカテゴリは出さない', () => {
  const s = setup();
  s.transactions.push({ id: 'e1', type: 'expense', amount: 500, accountId: 'bank', date: '2026-11-05', categoryId: L.findCategoryByName(s, '娯楽').id });
  const u = L.budgetUsage(s, '2026-11');
  eq([u.items.length, u.total.budget], [0, 0]);
});

test('予算：8割・10割をまたいだときだけ知らせる', () => {
  const s = setup();
  const food = L.findCategoryByName(s, '食費').id;
  s.budgets = { [food]: 10000 };
  eq(L.budgetCrossing(s, food, 7000, 8500), { level: 'warn', name: '食費', amount: 1500 });
  eq(L.budgetCrossing(s, food, 8500, 9000), null, 'もう8割を超えている');
  eq(L.budgetCrossing(s, food, 9000, 11200), { level: 'over', name: '食費', amount: 1200 });
  eq(L.budgetCrossing(s, food, 11200, 12000), null, 'もう超えている');
  eq(L.budgetCrossing(s, food, 7000, 12000), { level: 'over', name: '食費', amount: 2000 }, '一気に超えたら超過を知らせる');
  eq(L.budgetCrossing(s, L.findCategoryByName(s, '娯楽').id, 0, 99999), null, '予算なし');
});

// ---------- カード払い ----------
const card = { id: 'c1', name: '楽天カード', accountId: 'bank', dueDay: 27, closingDay: 31, payOffset: 1 };

test('締め日から引き落としの月を決める', () => {
  eq(L.cardBillMonth(card, '2026-12-05'), '2027-01', '月末締め翌月払い');
  eq(L.cardBillMonth(card, '2026-12-31'), '2027-01', '締め日当日はその月の分');
  const c15 = { ...card, closingDay: 15 };
  eq(L.cardBillMonth(c15, '2026-12-15'), '2027-01');
  eq(L.cardBillMonth(c15, '2026-12-16'), '2027-02', '締め日の翌日は次の締め');
  eq(L.cardBillMonth({ ...card, payOffset: 2 }, '2026-12-05'), '2027-02', '翌々月払い');
  eq(L.cardBillMonth({ ...card, closingDay: 30 }, '2027-02-28'), '2027-03', '2月は月末で締める');
});

test('カード払いは見込みの請求に足され、合計資産は変わらない', () => {
  const s = setup();
  s.cards.push(card);
  const before = L.totalAssets(s);
  L.addCardPurchase(s, { cardId: 'c1', amount: 1200, date: '2026-12-05', memo: 'A' }, '2026-12-05', id);
  const r = L.addCardPurchase(s, { cardId: 'c1', amount: 800, date: '2026-12-10', memo: 'B' }, '2026-12-10', id);
  eq(s.payments.length, 1);
  eq(r.payment.amount, 2000);
  eq(r.payment.estimate, true);
  eq(r.payment.dueDate, '2027-01-27');
  eq(r.payment.name, '楽天カード（1月引き落とし・見込み）');
  eq(L.totalAssets(s), before);
  eq(L.availableMoney(s), before - 2000);
  eq(L.monthSummary(s, '2026-12').expense, 0, 'まとめには入らない');
});

test('請求額を入力すると見込みが置き換わる（二重にならない）', () => {
  const s = setup();
  s.cards.push(card);
  L.addCardPurchase(s, { cardId: 'c1', amount: 2000, date: '2026-12-05' }, '2026-12-05', id);
  eq(L.setCardBill(s, card, '2027-01', 35000, '2027-01-05', id), 'replaced');
  eq(s.payments.length, 1);
  eq([s.payments[0].amount, s.payments[0].estimate, s.payments[0].name], [35000, false, '楽天カード（1月引き落とし）']);
  eq(L.setCardBill(s, card, '2027-01', 35000, '2027-01-05', id), 'duplicate', '実際の請求額は二重に入れない');
});

test('請求額が入力済みの月のカード払いは足さない', () => {
  const s = setup();
  s.cards.push(card);
  L.setCardBill(s, card, '2027-01', 35000, '2026-12-01', id);
  const r = L.addCardPurchase(s, { cardId: 'c1', amount: 999, date: '2026-12-05' }, '2026-12-05', id);
  eq(r.added, false);
  eq(s.payments[0].amount, 35000);
});

test('カード払いを消すと見込みから引かれ、0円になれば見込みも消える', () => {
  const s = setup();
  s.cards.push(card);
  const a = L.addCardPurchase(s, { cardId: 'c1', amount: 1200, date: '2026-12-05' }, '2026-12-05', id);
  const b = L.addCardPurchase(s, { cardId: 'c1', amount: 800, date: '2026-12-06' }, '2026-12-06', id);
  L.deleteTransaction(s, a.tx.id);
  eq(s.payments[0].amount, 800);
  L.deleteTransaction(s, b.tx.id);
  eq(s.payments.length, 0);
});

test('見込みの請求を支払い済みにすると口座から引かれる', () => {
  const s = setup();
  s.cards.push(card);
  const r = L.addCardPurchase(s, { cardId: 'c1', amount: 3000, date: '2026-12-05' }, '2026-12-05', id);
  L.payPayment(s, r.payment.id, '2027-01-27', id);
  eq(L.accountBalance(s, 'bank'), 97000);
});

const failed = results.filter((r) => !r.ok);
document.getElementById('summary').textContent = failed.length ? `❌ ${failed.length} 件失敗 / ${results.length} 件` : `✅ すべて成功（${results.length} 件）`;
document.getElementById('list').innerHTML = results
  .map((r) => `<li>${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : `<br><small>${r.msg}</small>`}</li>`)
  .join('');
window.__testResults = { total: results.length, failed };
