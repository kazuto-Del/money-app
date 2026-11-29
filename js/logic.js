// 計算のルールをまとめたファイル（画面には関係しない純粋な計算だけ）
// state の形:
// {
//   version: 1,
//   accounts:     [{ id, name, type: 'bank'|'cash', order }],
//   categories:   [{ id, name, kind: 'expense'|'income' }],
//   transactions: [{ id, type: 'initial'|'income'|'expense'|'transfer'|'adjust',
//                    amount, accountId, toAccountId?, date, categoryId?, memo?, paymentId? }],
//   cards:        [{ id, name, accountId, dueDay }],
//   recurring:    [{ id, name, amount, accountId, day, categoryId, startMonth, active, generated: ['YYYY-MM'], createdOn }],
//   payments:     [{ id, name, amount, accountId, dueDate, categoryId, cardId?, recurringId?, month?,
//                    status: 'pending'|'paid', createdOn, paidOn?, paidTxId? }],
//   meta:         { lastBackup? }
// }
// 金額はすべて円の整数。日付はすべて 'YYYY-MM-DD' の文字列（端末の現地時間）。

export const STATE_VERSION = 1;

// ---------- 日付 ----------
const pad = (n) => String(n).padStart(2, '0');

export function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return todayStr(d);
}

export function monthOf(s) {
  return s.slice(0, 7);
}

export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

// 引き落とし日が 31 日でも、2 月なら 28/29 日に丸める
export function dueDateFor(month, day) {
  return `${month}-${pad(Math.min(day, daysInMonth(month)))}`;
}

// ---------- 表示用 ----------
export function fmtYen(n) {
  return (n < 0 ? '-' : '') + '¥' + Math.abs(n).toLocaleString('ja-JP');
}

// "1,234" や "１２３４" のような入力を整数にする。不正なら null
export function parseAmount(input) {
  if (input == null) return null;
  const s = String(input)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[,，\s円¥￥]/g, '')
    .replace(/^[−ー－]/, '-');
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

// ---------- 初期状態 ----------
export const DEFAULT_CATEGORIES = [
  ['食費', 'expense'], ['日用品', 'expense'], ['交通費', 'expense'], ['娯楽', 'expense'],
  ['交際費', 'expense'], ['衣服', 'expense'], ['医療', 'expense'], ['固定費', 'expense'],
  ['カード支払い', 'expense'], ['その他', 'expense'],
  ['給料', 'income'], ['お小遣い', 'income'], ['その他収入', 'income'],
];

export function defaultState(newId) {
  return {
    version: STATE_VERSION,
    accounts: [],
    categories: DEFAULT_CATEGORIES.map(([name, kind]) => ({ id: newId(), name, kind })),
    transactions: [],
    cards: [],
    recurring: [],
    payments: [],
    incomeRules: [],
    incomes: [],
    budgets: {},
    meta: {},
  };
}

export function findCategoryByName(state, name) {
  return state.categories.find((c) => c.name === name) || null;
}

// ---------- 残高 ----------
// 1 件の記録が、ある口座の残高をいくら動かすか
export function txEffect(tx, accountId) {
  switch (tx.type) {
    case 'initial':
    case 'income':
    case 'adjust': // adjust はマイナスもありうる
      return tx.accountId === accountId ? tx.amount : 0;
    case 'expense':
      return tx.accountId === accountId ? -tx.amount : 0;
    case 'transfer': {
      let e = 0;
      if (tx.accountId === accountId) e -= tx.amount;
      if (tx.toAccountId === accountId) e += tx.amount;
      return e;
    }
    default:
      return 0;
  }
}

// 1 件の記録が、合計資産をいくら動かすか（振替は 0）
export function txTotalEffect(tx) {
  switch (tx.type) {
    case 'initial':
    case 'income':
    case 'adjust':
      return tx.amount;
    case 'expense':
      return -tx.amount;
    default:
      return 0;
  }
}

export function accountBalance(state, accountId, asOf = null) {
  let sum = 0;
  for (const tx of state.transactions) {
    if (asOf && tx.date > asOf) continue;
    sum += txEffect(tx, accountId);
  }
  return sum;
}

export function totalAssets(state, asOf = null) {
  let sum = 0;
  for (const tx of state.transactions) {
    if (asOf && tx.date > asOf) continue;
    sum += txTotalEffect(tx);
  }
  return sum;
}

// ---------- 支払い予定 ----------
export function pendingPayments(state) {
  return state.payments
    .filter((p) => p.status === 'pending')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export function isOverdue(payment, today) {
  return payment.status === 'pending' && payment.dueDate < today;
}

export function pendingTotal(state) {
  return pendingPayments(state).reduce((s, p) => s + p.amount, 0);
}

// ある日の時点で「まだ払っていなかった」予定の合計（グラフ用）
export function outstandingAt(state, date) {
  let sum = 0;
  for (const p of state.payments) {
    if (p.createdOn > date) continue;
    if (p.status === 'pending' || (p.paidOn && p.paidOn > date)) sum += p.amount;
  }
  return sum;
}

// 使えるお金 = 合計資産 − 未払いの予定
export function availableMoney(state) {
  return totalAssets(state) - pendingTotal(state);
}

// 支払い済みにする。早めに払えば今日、期限を過ぎていれば引き落とし日の日付で記録する
export function payPayment(state, paymentId, today, newId) {
  const p = state.payments.find((x) => x.id === paymentId);
  if (!p || p.status !== 'pending') return null;
  const date = p.dueDate < today ? p.dueDate : today;
  const tx = {
    id: newId(),
    type: 'expense',
    amount: p.amount,
    accountId: p.accountId,
    date,
    categoryId: p.categoryId ?? null,
    memo: p.name,
    paymentId: p.id,
  };
  state.transactions.push(tx);
  p.status = 'paid';
  p.paidOn = date;
  p.paidTxId = tx.id;
  return tx;
}

// 支払いの記録を消したら、予定を「未払い」に戻す
export function deleteTransaction(state, txId) {
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) return;
  state.transactions = state.transactions.filter((t) => t.id !== txId);
  if (tx.type === 'card') {
    // カード払いを消したら、まだ見込みの請求からは差し引く
    const p = state.payments.find((x) => x.id === tx.paymentId);
    if (p && tx.addedToBill && p.estimate && p.status === 'pending') {
      p.amount -= tx.amount;
      if (p.amount <= 0 && !state.transactions.some((t) => t.paymentId === p.id)) {
        state.payments = state.payments.filter((x) => x.id !== p.id);
      }
    }
    return;
  }
  if (tx.incomeId) {
    const inc = (state.incomes || []).find((x) => x.id === tx.incomeId);
    if (inc) {
      inc.status = 'pending';
      delete inc.receivedOn;
      delete inc.txId;
    }
  }
  if (tx.paymentId) {
    const p = state.payments.find((x) => x.id === tx.paymentId);
    if (p) {
      p.status = 'pending';
      delete p.paidOn;
      delete p.paidTxId;
    }
  }
}

// 毎月の支払いを、引き落とし日の何日前から「支払い予定」に出すか
export const RECURRING_LOOKAHEAD_DAYS = 31;

// 毎月くり返しの支払いから、まだ作っていない月の予定を作る
// 引き落とし日が今日から 31 日以内に来る分まで作るので、月末でも来月の家賃が「使えるお金」から引かれる
// 一度作った月は generated に記録するので、予定を消しても作り直されない
// 毎月の入金（給料など）も同じ仕組みで「入金予定」を作る
export function generateRecurring(state, today, newId) {
  const a = generateFromRules(state, 'recurring', 'payments', today, newId);
  const b = generateFromRules(state, 'incomeRules', 'incomes', today, newId);
  return a || b;
}

function generateFromRules(state, ruleKey, listKey, today, newId) {
  const horizon = addDays(today, RECURRING_LOOKAHEAD_DAYS);
  const lastMonth = monthOf(horizon);
  let changed = false;
  state[listKey] ||= [];
  for (const r of state[ruleKey] || []) {
    if (!r.active) continue;
    r.generated ||= [];
    for (let m = r.startMonth; m <= lastMonth; m = addMonths(m, 1)) {
      if (r.generated.includes(m)) continue;
      const dueDate = dueDateFor(m, r.day);
      if (dueDate > horizon) continue; // まだ先なので、近づいてから作る
      // グラフ用：引き落とし日の 31 日前から「まだ払っていない予定」として数える
      const shownFrom = addDays(dueDate, -RECURRING_LOOKAHEAD_DAYS);
      state[listKey].push({
        id: newId(),
        name: r.name,
        amount: r.amount,
        accountId: r.accountId,
        dueDate,
        categoryId: r.categoryId ?? null,
        recurringId: r.id,
        month: m,
        status: 'pending',
        createdOn: r.createdOn > shownFrom ? r.createdOn : shownFrom,
      });
      r.generated.push(m);
      changed = true;
    }
  }
  return changed;
}

// 毎月の支払いを変更する。まだ引き落とし日が来ていない作成済みの予定にも反映する
// 止めた（解約した）ときは、先の予定を消す
// 毎月の入金にも使う（r が incomeRules の中にあれば入金予定を直す）
export function updateRecurring(state, r, vals, active, today, newId) {
  const listKey = (state.incomeRules || []).includes(r) ? 'incomes' : 'payments';
  const wasActive = r.active;
  Object.assign(r, vals, { active });
  r.generated ||= [];
  const upcoming = state[listKey].filter((p) => p.recurringId === r.id && p.status === 'pending' && p.dueDate > today);
  if (!active) {
    state[listKey] = state[listKey].filter((p) => !upcoming.includes(p));
    r.generated = r.generated.filter((m) => !upcoming.some((p) => p.month === m));
  } else {
    for (const p of upcoming) {
      Object.assign(p, {
        name: r.name,
        amount: r.amount,
        accountId: r.accountId,
        categoryId: r.categoryId ?? null,
        dueDate: dueDateFor(p.month, r.day),
      });
    }
    // 止めていた間に引き落とし日が過ぎた月は作らない
    if (!wasActive) {
      for (let m = r.startMonth; dueDateFor(m, r.day) <= today; m = addMonths(m, 1)) {
        if (!r.generated.includes(m)) r.generated.push(m);
      }
    }
  }
  generateRecurring(state, today, newId);
}

// ---------- 入金予定（給料など） ----------
// state.incomeRules: 毎月の入金（形は recurring と同じ）
// state.incomes: 入金予定 [{ id, name, amount, accountId, dueDate, categoryId, recurringId?, month?,
//                          status: 'pending'|'received', createdOn, receivedOn?, txId? }]
export function pendingIncomes(state) {
  return (state.incomes || []).filter((i) => i.status === 'pending').sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

// 入金済みにする。実際の金額で口座に足す（給料は毎月少し違うので）
// 早めに入っていれば今日、日付を過ぎて確認したなら入金日の日付で記録する
export function receiveIncome(state, incomeId, amount, today, newId) {
  const inc = (state.incomes || []).find((x) => x.id === incomeId);
  if (!inc || inc.status !== 'pending') return null;
  const date = inc.dueDate < today ? inc.dueDate : today;
  const tx = {
    id: newId(),
    type: 'income',
    amount,
    accountId: inc.accountId,
    date,
    categoryId: inc.categoryId ?? null,
    memo: inc.name,
    incomeId: inc.id,
  };
  state.transactions.push(tx);
  Object.assign(inc, { status: 'received', amount, receivedOn: date, txId: tx.id });
  return tx;
}

// 次の給料日：カテゴリが「給料」の入金予定のうち、今日以降でいちばん近いもの
export function nextPayday(state, today) {
  const salary = findCategoryByName(state, '給料')?.id;
  if (!salary) return null;
  return pendingIncomes(state).find((i) => i.categoryId === salary && i.dueDate >= today) || null;
}

// 次の給料日までに使えるお金 = 合計資産 − 給料日までに引き落とされる支払い予定
// 給料日より後の支払いは、給料で払う前提にして引かない
export function untilPayday(state, today) {
  const payday = nextPayday(state, today);
  if (!payday) return null;
  const dueBefore = pendingPayments(state).filter((p) => p.dueDate <= payday.dueDate);
  const amount = totalAssets(state) - dueBefore.reduce((s, p) => s + p.amount, 0);
  const days = Math.round((parseDate(payday.dueDate) - parseDate(today)) / 86400000);
  return { payday, amount, days, perDay: days > 0 ? Math.floor(amount / days) : null };
}

// ---------- カード払い（レシートから） ----------
// 買った日から、何月の引き落としになるかを決める
// closingDay: 締め日（31 = 月末）、payOffset: 締めた月の何か月後に払うか（翌月 = 1）
export function cardBillMonth(card, purchaseDate) {
  const month = monthOf(purchaseDate);
  const closing = Math.min(card.closingDay ?? 31, daysInMonth(month));
  const day = Number(purchaseDate.slice(8, 10));
  const closingMonth = day <= closing ? month : addMonths(month, 1);
  return addMonths(closingMonth, card.payOffset ?? 1);
}

export function cardBillName(card, month, estimate) {
  return `${card.name}（${Number(month.slice(5))}月引き落とし${estimate ? '・見込み' : ''}）`;
}

// カード払いを記録して、その月の請求の見込みに足し込む
// 返り値: { tx, payment, added } added=false のときは、実際の請求額が入力済みなので足していない
export function addCardPurchase(state, { cardId, amount, date, memo, categoryId }, today, newId) {
  const card = state.cards.find((c) => c.id === cardId);
  if (!card) return null;
  const month = cardBillMonth(card, date);
  let payment = state.payments.find((p) => p.cardId === cardId && p.month === month);
  let added = true;
  if (!payment) {
    payment = {
      id: newId(),
      name: cardBillName(card, month, true),
      amount: 0,
      accountId: card.accountId,
      dueDate: dueDateFor(month, card.dueDay),
      categoryId: findCategoryByName(state, 'カード支払い')?.id ?? null,
      cardId,
      month,
      status: 'pending',
      estimate: true,
      createdOn: today,
    };
    state.payments.push(payment);
  }
  if (payment.estimate && payment.status === 'pending') payment.amount += amount;
  else added = false;
  const tx = {
    id: newId(),
    type: 'card', // 残高・合計資産・まとめには影響しない（請求を払ったときに引く）
    amount,
    accountId: null,
    cardId,
    date,
    memo: memo || '',
    categoryId: categoryId ?? null,
    paymentId: payment.id,
    addedToBill: added,
  };
  state.transactions.push(tx);
  return { tx, payment, added };
}

// カードの請求額を入力する。見込みがあれば実際の金額に置き換える
// 返り値: 'replaced' | 'created' | 'duplicate'（実際の請求額がもう入っている）
export function setCardBill(state, card, month, amount, today, newId, { allowDuplicate = false } = {}) {
  const existing = state.payments.find((p) => p.cardId === card.id && p.month === month && p.status === 'pending');
  if (existing?.estimate) {
    existing.amount = amount;
    existing.estimate = false;
    existing.name = cardBillName(card, month, false);
    existing.dueDate = dueDateFor(month, card.dueDay);
    existing.accountId = card.accountId;
    return 'replaced';
  }
  if (existing && !allowDuplicate) return 'duplicate';
  state.payments.push({
    id: newId(),
    name: cardBillName(card, month, false),
    amount,
    accountId: card.accountId,
    dueDate: dueDateFor(month, card.dueDay),
    categoryId: findCategoryByName(state, 'カード支払い')?.id ?? null,
    cardId: card.id,
    month,
    status: 'pending',
    createdOn: today,
  });
  return 'created';
}

// 残高を通帳に合わせる。差額を「調整」として記録する
export function adjustBalance(state, accountId, actual, date, newId) {
  const diff = actual - accountBalance(state, accountId);
  if (diff === 0) return null;
  const tx = { id: newId(), type: 'adjust', amount: diff, accountId, date, memo: '残高を修正' };
  state.transactions.push(tx);
  return tx;
}

// ---------- グラフ ----------
// from〜to の毎日について { date, assets, available } を返す
export function dailySeries(state, from, to) {
  const txs = [...state.transactions].sort((a, b) => a.date.localeCompare(b.date));
  let i = 0;
  let assets = 0;
  while (i < txs.length && txs[i].date < from) assets += txTotalEffect(txs[i++]);
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    while (i < txs.length && txs[i].date <= d) assets += txTotalEffect(txs[i++]);
    out.push({ date: d, assets, available: assets - outstandingAt(state, d) });
  }
  return out;
}

export function rangeStart(today, range) {
  if (range === '1y') return addDays(today, -364);
  if (range === '3m') return addDays(today, -89);
  return addDays(today, -29);
}

// ---------- 今月のまとめ ----------
export function monthSummary(state, month) {
  let income = 0;
  let expense = 0;
  const byCat = new Map();
  for (const tx of state.transactions) {
    if (monthOf(tx.date) !== month) continue;
    if (tx.type === 'income') income += tx.amount;
    if (tx.type === 'expense') {
      expense += tx.amount;
      const key = tx.categoryId ?? null;
      byCat.set(key, (byCat.get(key) || 0) + tx.amount);
    }
  }
  const byCategory = [...byCat.entries()]
    .map(([categoryId, total]) => ({
      categoryId,
      name: state.categories.find((c) => c.id === categoryId)?.name ?? '未分類',
      total,
    }))
    .sort((a, b) => b.total - a.total);
  return { income, expense, byCategory };
}

// ---------- 月の予算 ----------
// state.budgets = { [カテゴリID]: 毎月の予算額 }
export const BUDGET_WARN_RATIO = 0.8;

// カードの請求の引き落とし（予算には数えない。カードで使った分は買ったときに数えるので二重になる）
function isCardBillPayment(state, tx) {
  if (!tx.paymentId) return false;
  return !!state.payments.find((p) => p.id === tx.paymentId)?.cardId;
}

// そのカテゴリで、その月に使った額（口座からの支出 + カード払い）
export function categorySpent(state, categoryId, month) {
  let sum = 0;
  for (const tx of state.transactions) {
    if (tx.categoryId !== categoryId || monthOf(tx.date) !== month) continue;
    if (tx.type === 'card' || (tx.type === 'expense' && !isCardBillPayment(state, tx))) sum += tx.amount;
  }
  return sum;
}

export function budgetLevel(spent, budget) {
  if (spent > budget) return 'over';
  if (spent >= budget * BUDGET_WARN_RATIO) return 'warn';
  return 'ok';
}

// 予算を決めたカテゴリごとの使い具合と、その合計
export function budgetUsage(state, month) {
  const budgets = state.budgets || {};
  const items = state.categories
    .filter((c) => c.kind === 'expense' && budgets[c.id] > 0)
    .map((c) => {
      const budget = budgets[c.id];
      const spent = categorySpent(state, c.id, month);
      return { categoryId: c.id, name: c.name, budget, spent, remaining: budget - spent, level: budgetLevel(spent, budget) };
    });
  const budget = items.reduce((s, i) => s + i.budget, 0);
  const spent = items.reduce((s, i) => s + i.spent, 0);
  return { items, total: { budget, spent, remaining: budget - spent, level: items.length ? budgetLevel(spent, budget) : 'ok' } };
}

// 記録の前後で、予算の 80% や 100% を超えたかを調べる（お知らせ用）
// before: 記録する前に使っていた額、after: 記録したあとの額
export function budgetCrossing(state, categoryId, before, after) {
  const budget = state.budgets?.[categoryId];
  if (!budget || after <= before) return null;
  const name = state.categories.find((c) => c.id === categoryId)?.name ?? '';
  if (before <= budget && after > budget) return { level: 'over', name, amount: after - budget };
  const warnAt = budget * BUDGET_WARN_RATIO;
  if (before < warnAt && after >= warnAt && after <= budget) return { level: 'warn', name, amount: budget - after };
  return null;
}

// ---------- 履歴の検索 ----------
// 全角・半角、大文字・小文字の違いを無視して比べる
export function normalizeForSearch(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[,\s¥円]/g, '');
}

export function periodRange(period, today) {
  const thisMonth = monthOf(today);
  switch (period) {
    case 'thisMonth':
      return [`${thisMonth}-01`, today];
    case 'lastMonth': {
      const m = addMonths(thisMonth, -1);
      return [`${m}-01`, `${m}-${String(daysInMonth(m)).padStart(2, '0')}`];
    }
    case '3m':
      return [`${addMonths(thisMonth, -2)}-01`, today];
    case 'thisYear':
      return [`${today.slice(0, 4)}-01-01`, today];
    default:
      return [null, null];
  }
}

const TYPE_GROUP = { initial: 'adjust', adjust: 'adjust' };

// filters: { q, period, categoryId, accountId（'card:ID' ならカード）, type }
// 返り値: { items（新しい順）, count, expense（支出＋カード払いの合計）, income }
export function searchTransactions(state, filters, today) {
  const words = normalizeForSearch(filters.q || '').length
    ? String(filters.q).normalize('NFKC').toLowerCase().split(/\s+/).map(normalizeForSearch).filter(Boolean)
    : [];
  const [from, to] = periodRange(filters.period, today);
  const catName = (id) => state.categories.find((c) => c.id === id)?.name ?? '';
  const accName = (id) => state.accounts.find((a) => a.id === id)?.name ?? '';
  const cardName = (id) => state.cards.find((c) => c.id === id)?.name ?? '';
  const items = state.transactions.filter((tx) => {
    if (from && (tx.date < from || tx.date > to)) return false;
    if (filters.categoryId && tx.categoryId !== filters.categoryId) return false;
    if (filters.type && (TYPE_GROUP[tx.type] ?? tx.type) !== filters.type) return false;
    if (filters.accountId) {
      if (filters.accountId.startsWith('card:')) {
        if (tx.cardId !== filters.accountId.slice(5)) return false;
      } else if (tx.accountId !== filters.accountId && tx.toAccountId !== filters.accountId) return false;
    }
    if (words.length) {
      const hay = normalizeForSearch(
        [tx.memo, catName(tx.categoryId), accName(tx.accountId), accName(tx.toAccountId), cardName(tx.cardId), String(tx.amount)].join('|')
      );
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  items.sort((a, b) => b.date.localeCompare(a.date));
  let expense = 0;
  let income = 0;
  for (const tx of items) {
    if (tx.type === 'expense' || tx.type === 'card') expense += tx.amount;
    if (tx.type === 'income') income += tx.amount;
  }
  return { items, count: items.length, expense, income };
}

// ---------- バックアップ読み込みの確認 ----------
export function validateState(s) {
  if (!s || typeof s !== 'object') return '中身が読み取れません';
  for (const key of ['accounts', 'categories', 'transactions', 'cards', 'recurring', 'payments']) {
    if (!Array.isArray(s[key])) return `「${key}」がありません`;
  }
  for (const tx of s.transactions) {
    if (typeof tx.amount !== 'number' || !Number.isInteger(tx.amount)) return '金額が正しくない記録があります';
    if (typeof tx.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) return '日付が正しくない記録があります';
  }
  if (s.budgets != null && (typeof s.budgets !== 'object' || Array.isArray(s.budgets))) return '予算の形が正しくありません';
  return null;
}
