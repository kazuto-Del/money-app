// 画面の表示と操作をまとめたファイル
import * as L from './logic.js';
import { loadState, saveState, requestPersist } from './db.js';
import { lineChart, donutChart, colorAt } from './charts.js';

// ---------- 準備 ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const newId = () =>
  globalThis.crypto?.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
const today = () => L.todayStr();

let state = null;
let saveFailed = false;
const ui = {
  route: 'home',
  chartRange: '1m',
  historyMonth: L.monthOf(L.todayStr()),
  search: { q: '', period: 'all', categoryId: '', accountId: '', type: '' },
  filtersOpen: false,
  summaryMonth: L.monthOf(L.todayStr()),
};

const TYPE_LABEL = { initial: '最初の残高', income: '入金', expense: '支出', transfer: '振替', adjust: '残高の修正', card: 'カード払い' };
const TITLES = { home: '財産ノート', history: '履歴', summary: '今月のまとめ', settings: '設定' };

const accountName = (id) => state.accounts.find((a) => a.id === id)?.name ?? '(削除した口座)';
const categoryName = (id) => state.categories.find((c) => c.id === id)?.name ?? '未分類';
const sortedAccounts = () => [...state.accounts].sort((a, b) => a.order - b.order);
const fmtDate = (s) => {
  const d = L.parseDate(s);
  return `${d.getMonth() + 1}月${d.getDate()}日(${'日月火水木金土'[d.getDay()]})`;
};
const fmtMonth = (m) => `${m.slice(0, 4)}年${Number(m.slice(5))}月`;
const daysSince = (s) => {
  const n = Math.round((L.parseDate(today()) - L.parseDate(s)) / 86400000);
  return n <= 0 ? '今日' : `${n}日前`;
};

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 2200);
}

// 変更して保存して描き直す
async function commit(change, msg) {
  change();
  try {
    await saveState(state);
    saveFailed = false;
  } catch (e) {
    console.error(e);
    saveFailed = true;
  }
  render();
  if (msg) toast(msg);
}

// ---------- 入力画面（モーダル）の共通部品 ----------
function openModal({ title, body, submitLabel = '保存', onSubmit, onDelete, deleteLabel = '削除', onOpen }) {
  const dlg = $('#modal');
  dlg.innerHTML = `<form class="modal-form" novalidate>
      <h2>${esc(title)}</h2>
      ${body}
      <p class="form-error" aria-live="assertive"></p>
      <div class="modal-actions">
        ${onDelete ? `<button type="button" class="btn danger" data-delete>${esc(deleteLabel)}</button><span class="spacer"></span>` : ''}
        <button type="button" class="btn ghost" data-close>キャンセル</button>
        ${onSubmit ? `<button type="submit" class="btn primary">${esc(submitLabel)}</button>` : ''}
      </div>
    </form>`;
  const form = $('form', dlg);
  const errEl = $('.form-error', dlg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = await onSubmit(new FormData(form), form);
    if (err != null) errEl.textContent = err;
    else dlg.close();
  });
  $('[data-close]', dlg).onclick = () => dlg.close();
  if (onDelete) {
    $('[data-delete]', dlg).onclick = async () => {
      const err = await onDelete();
      if (err != null) errEl.textContent = err;
      else dlg.close();
    };
  }
  onOpen?.(form);
  dlg.showModal();
}

const field = (label, inner, hint = '') =>
  `<label class="field"><span>${esc(label)}</span>${inner}${hint ? `<small class="hint">${esc(hint)}</small>` : ''}</label>`;
const amountInput = (name, value = '', placeholder = '0') =>
  `<input class="amount" name="${name}" inputmode="numeric" autocomplete="off" placeholder="${placeholder}" value="${value === '' ? '' : esc(value)}">`;
const accountSelect = (name, selected) =>
  `<select name="${name}">${sortedAccounts()
    .map((a) => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)}</option>`)
    .join('')}</select>`;
const categorySelect = (name, kind, selected) =>
  `<select name="${name}"><option value="">未分類</option>${state.categories
    .filter((c) => c.kind === kind)
    .map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`)
    .join('')}</select>`;

function readAmount(fd, name, { allowZero = false, allowNegative = false } = {}) {
  const n = L.parseAmount(fd.get(name));
  if (n === null) return { error: '金額を数字で入力してください' };
  if (!allowNegative && n < 0) return { error: '金額はプラスの数字で入力してください' };
  if (!allowZero && n === 0) return { error: '金額を入力してください' };
  return { value: n };
}

function needAccount() {
  if (state.accounts.length) return false;
  toast('先に口座を追加してください');
  openAccountModal();
  return true;
}

// ---------- 予算のお知らせ ----------
const spentFor = (categoryId, date) => (categoryId ? L.categorySpent(state, categoryId, L.monthOf(date)) : 0);

// 記録の前後で予算の 8 割・10 割をまたいだら、お知らせの文を返す
function budgetNotice(categoryId, date, before) {
  if (!categoryId) return null;
  const c = L.budgetCrossing(state, categoryId, before, spentFor(categoryId, date));
  if (!c) return null;
  return c.level === 'over' ? `⚠️ ${c.name}の予算を ${L.fmtYen(c.amount)} 超えました` : `${c.name}の予算の8割を使いました（残り ${L.fmtYen(c.amount)}）`;
}

// ---------- 入金・支出・振替の入力 ----------
// prefill: レシートから読み取った値 { amount, date, candidates }
function openEntryModal(tx = null, presetType = 'expense', presetAccountId = null, prefill = null) {
  if (needAccount()) return;
  if (tx && (tx.type === 'initial' || tx.type === 'adjust')) return openSimpleTxModal(tx);
  if (tx && tx.type === 'card') return openCardTxModal(tx);
  const type = tx?.type ?? presetType;
  const accounts = sortedAccounts();
  const from = tx?.accountId ?? presetAccountId ?? accounts[0].id;
  const to = tx?.toAccountId ?? (accounts.find((a) => a.id !== from)?.id || from);
  const linked = tx?.paymentId ? state.payments.find((p) => p.id === tx.paymentId) : null;
  const lastCat = state.meta?.lastExpenseCat ?? null;
  const expenseCat = tx?.type === 'expense' ? tx.categoryId : prefill ? lastCat : null;
  // 支出の「払い方」: 口座 or カード（カードは新しく記録するときだけ）
  const lastPay = prefill && state.meta?.lastPayWith;
  const payDefault = tx ? from : presetAccountId ?? (lastPay && payOptionExists(lastPay) ? lastPay : from);
  const payWithSelect = `<select name="payWith">
      <optgroup label="口座から">${accounts.map((a) => `<option value="${a.id}" ${a.id === payDefault ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</optgroup>
      ${!tx && state.cards.length ? `<optgroup label="カード払い">${state.cards.map((c) => `<option value="card:${c.id}" ${'card:' + c.id === payDefault ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>` : ''}
    </select>`;
  const chips = prefill?.candidates?.length
    ? `<div class="chips"><small class="hint">レシートで見つかった金額（タップで入力）</small><div class="row-btns">${prefill.candidates
        .map((v) => `<button type="button" class="btn small chip ${v === prefill.amount ? 'on' : ''}" data-amount="${v}">${L.fmtYen(v)}</button>`)
        .join('')}</div></div>`
    : '';
  const receiptNote = prefill
    ? `<small class="hint">${prefill.amount ? '読み取った合計金額を入れました。レシートと見比べて確認してください。' : '合計金額を見つけられませんでした。下の候補から選ぶか、入力してください。'}${prefill.date ? '' : ' 日付は読み取れなかったので今日にしています。'}</small>`
    : '';

  openModal({
    title: tx ? '記録を編集' : prefill ? 'レシートの内容を確認' : '記録を追加',
    body: `
      <div class="seg ${prefill ? 'hidden' : ''}" role="radiogroup" aria-label="種類">
        ${['expense', 'income', 'transfer']
          .map((t) => `<label><input type="radio" name="type" value="${t}" ${t === type ? 'checked' : ''}><span>${TYPE_LABEL[t]}</span></label>`)
          .join('')}
      </div>
      ${!tx && !prefill ? '<button type="button" class="btn receipt-btn" data-receipt>📷 レシートを読む</button>' : ''}
      ${receiptNote}
      ${field('金額（円）', amountInput('amount', tx?.amount ?? prefill?.amount ?? ''))}
      ${chips}
      <div data-show="expense">${field(tx ? '口座' : '払い方', payWithSelect)}<small class="hint hidden" data-card-note></small></div>
      <div data-show="income">${field('口座', accountSelect('accountId', from))}</div>
      <div data-show="transfer">${field('移す元の口座', accountSelect('fromId', from))}</div>
      <div data-show="transfer">${field('移す先の口座', accountSelect('toId', to))}</div>
      ${field('日付', `<input type="date" name="date" value="${tx?.date ?? prefill?.date ?? today()}">`)}
      <div data-show="expense">${field('カテゴリ', categorySelect('expenseCat', 'expense', expenseCat))}</div>
      <div data-show="income">${field('カテゴリ', categorySelect('incomeCat', 'income', tx?.type === 'income' ? tx.categoryId : null))}</div>
      ${field(prefill ? 'メモ（店名など）' : 'メモ（なくてもOK）', `<input name="memo" maxlength="80" value="${esc(tx?.memo ?? '')}">`)}
      ${linked ? `<small class="hint">「${esc(linked.name)}」の支払いの記録です。削除すると支払い予定は未払いに戻ります。</small>` : ''}
    `,
    onOpen(form) {
      const note = $('[data-card-note]', form);
      const sync = () => {
        const t = form.type.value;
        form.querySelectorAll('[data-show]').forEach((el) => el.classList.toggle('hidden', !el.dataset.show.split(' ').includes(t)));
        const pw = form.payWith.value;
        const card = pw.startsWith('card:') && state.cards.find((c) => c.id === pw.slice(5));
        note.classList.toggle('hidden', !card || t !== 'expense');
        if (card) {
          const m = L.cardBillMonth(card, form.date.value || today());
          note.textContent = `今は口座から引かず、${fmtMonth(m)}の引き落とし（${accountName(card.accountId)}）の見込みに足します。まとめのカテゴリ別には入りません。`;
        }
      };
      form.querySelectorAll('input[name=type]').forEach((r) => r.addEventListener('change', sync));
      form.payWith.addEventListener('change', sync);
      form.date.addEventListener('change', sync);
      form.querySelectorAll('[data-amount]').forEach((b) =>
        b.addEventListener('click', () => {
          form.amount.value = b.dataset.amount;
          form.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
        })
      );
      $('[data-receipt]', form)?.addEventListener('click', () => {
        $('#modal').close();
        startReceipt();
      });
      sync();
      if (!tx && !prefill) setTimeout(() => form.amount.focus(), 50);
    },
    async onSubmit(fd) {
      const t = fd.get('type');
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      const date = fd.get('date') || today();
      const memo = String(fd.get('memo') || '').trim();
      const payWith = String(fd.get('payWith') || '');
      if (t === 'expense' && payWith.startsWith('card:')) {
        const categoryId = fd.get('expenseCat') || null;
        const before = spentFor(categoryId, date);
        let res;
        await commit(() => {
          res = L.addCardPurchase(state, { cardId: payWith.slice(5), amount: amt.value, date, memo, categoryId }, today(), newId);
          state.meta ||= {};
          state.meta.lastPayWith = payWith;
          if (categoryId) state.meta.lastExpenseCat = categoryId;
        });
        toast(
          budgetNotice(categoryId, date, before) ??
            (res?.added ? `${res.payment.name}に足しました` : 'カード払いを記録しました（請求額は入力済みなので足していません）')
        );
        return;
      }
      const rec = { id: tx?.id ?? newId(), type: t, amount: amt.value, date, memo };
      if (tx?.paymentId) rec.paymentId = tx.paymentId;
      if (t === 'transfer') {
        rec.accountId = fd.get('fromId');
        rec.toAccountId = fd.get('toId');
        if (rec.accountId === rec.toAccountId) return '移す元と移す先に、別の口座を選んでください';
        delete rec.paymentId;
      } else {
        rec.accountId = t === 'expense' ? payWith : fd.get('accountId');
        rec.categoryId = fd.get(t === 'expense' ? 'expenseCat' : 'incomeCat') || null;
        if (t !== 'expense') delete rec.paymentId;
      }
      const before = t === 'expense' ? spentFor(rec.categoryId, date) : 0;
      await commit(() => {
        if (tx) {
          // 支払い記録を支出以外に変えたら、予定を未払いに戻す
          if (tx.paymentId && !rec.paymentId) L.deleteTransaction(state, tx.id);
          state.transactions = state.transactions.filter((x) => x.id !== tx.id);
        }
        state.transactions.push(rec);
        if (rec.paymentId) {
          const p = state.payments.find((x) => x.id === rec.paymentId);
          if (p) p.paidOn = rec.date;
        }
        if (t === 'expense' && !tx) {
          state.meta ||= {};
          state.meta.lastPayWith = rec.accountId;
          if (rec.categoryId) state.meta.lastExpenseCat = rec.categoryId;
        }
      });
      toast((t === 'expense' && budgetNotice(rec.categoryId, date, before)) || (tx ? '更新しました' : `${TYPE_LABEL[t]}を記録しました`));
    },
    onDelete: tx
      ? async () => {
          if (!confirm('この記録を削除しますか？')) return '';
          await commit(() => L.deleteTransaction(state, tx.id), '削除しました');
        }
      : null,
  });
}

function payOptionExists(v) {
  return v.startsWith('card:') ? state.cards.some((c) => 'card:' + c.id === v) : state.accounts.some((a) => a.id === v);
}

// カード払いの記録（金額は請求に足し込み済みなので、ここではメモとカテゴリだけ直せる）
function openCardTxModal(tx) {
  const card = state.cards.find((c) => c.id === tx.cardId);
  const p = state.payments.find((x) => x.id === tx.paymentId);
  openModal({
    title: 'カード払い',
    body: `
      <div class="hero"><div class="label">${esc(card?.name ?? '(削除したカード)')}・${fmtDate(tx.date)}</div><div class="big">${L.fmtYen(tx.amount)}</div></div>
      <small class="hint">${p ? `「${esc(p.name)}」${tx.addedToBill ? 'に足し込まれています。' : 'の請求額は入力済みだったので、足していません。'}` : ''}金額を直すときは、削除して記録し直してください。</small>
      ${field('カテゴリ（メモ代わり）', categorySelect('categoryId', 'expense', tx.categoryId))}
      ${field('メモ', `<input name="memo" maxlength="80" value="${esc(tx.memo ?? '')}">`)}
    `,
    async onSubmit(fd) {
      await commit(() => {
        tx.categoryId = fd.get('categoryId') || null;
        tx.memo = String(fd.get('memo') || '').trim();
      }, '更新しました');
    },
    async onDelete() {
      const msg =
        tx.addedToBill && p?.estimate && p.status === 'pending'
          ? `削除すると「${p.name}」から ${L.fmtYen(tx.amount)} 差し引きます。よろしいですか？`
          : 'この記録を削除しますか？';
      if (!confirm(msg)) return '';
      await commit(() => L.deleteTransaction(state, tx.id), '削除しました');
    },
  });
}

// ---------- レシート読み取り ----------
function startReceipt() {
  if (needAccount()) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*'; // iPhone では「写真を撮る」「写真ライブラリ」を選べる
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) runReceipt(file);
  });
  input.click();
}

async function runReceipt(file) {
  const dlg = $('#modal');
  dlg.innerHTML = `<div class="modal-form">
      <h2>レシートを読み取り中</h2>
      <p class="hint" data-status style="margin:0">準備しています</p>
      <div class="progress"><div data-bar></div></div>
      <small class="hint">初めてのときは読み取りの部品（約6MB）を読み込むので、少し時間がかかります。写真はこのスマホの外には送られません。</small>
    </div>`;
  dlg.showModal();
  const status = $('[data-status]', dlg);
  const bar = $('[data-bar]', dlg);
  try {
    const [{ readReceiptText }, { parseReceipt }] = await Promise.all([import('./ocr.js'), import('./receipt.js')]);
    const text = await readReceiptText(file, (p, label) => {
      bar.style.width = `${Math.round(p * 100)}%`;
      status.textContent = label;
    });
    const r = parseReceipt(text, today());
    console.info('[receipt]', text, r);
    dlg.close();
    openEntryModal(null, 'expense', null, { amount: r.total ?? '', date: r.date, candidates: r.candidates });
  } catch (e) {
    console.error(e);
    dlg.close();
    alert(`読み取りに失敗しました：${e.message || e}\n手で入力してください。`);
    openEntryModal();
  }
}

// 「最初の残高」「残高の修正」の編集
function openSimpleTxModal(tx) {
  const isInitial = tx.type === 'initial';
  openModal({
    title: `${TYPE_LABEL[tx.type]}（${accountName(tx.accountId)}）`,
    body: `
      ${field('金額（円）', amountInput('amount', tx.amount), isInitial ? '' : 'マイナスは残高を減らした修正です')}
      ${field('日付', `<input type="date" name="date" value="${tx.date}">`)}
    `,
    async onSubmit(fd) {
      const amt = readAmount(fd, 'amount', { allowZero: isInitial, allowNegative: true });
      if (amt.error) return amt.error;
      await commit(() => {
        tx.amount = amt.value;
        tx.date = fd.get('date') || tx.date;
      }, '更新しました');
    },
    onDelete: isInitial
      ? null
      : async () => {
          if (!confirm('この修正を削除しますか？')) return '';
          await commit(() => L.deleteTransaction(state, tx.id), '削除しました');
        },
  });
}

// ---------- 口座 ----------
function openAccountModal(acc = null) {
  const initial = acc ? state.transactions.find((t) => t.type === 'initial' && t.accountId === acc.id) : null;
  const used = acc && state.transactions.some((t) => t.type !== 'initial' && (t.accountId === acc.id || t.toAccountId === acc.id));
  const usedElsewhere =
    acc &&
    (state.cards.some((c) => c.accountId === acc.id) ||
      state.recurring.some((r) => r.accountId === acc.id) ||
      state.incomeRules.some((r) => r.accountId === acc.id) ||
      state.payments.some((p) => p.accountId === acc.id && p.status === 'pending') ||
      state.incomes.some((i) => i.accountId === acc.id && i.status === 'pending'));
  openModal({
    title: acc ? '口座を編集' : '口座を追加',
    body: `
      ${field('名前', `<input name="name" maxlength="30" placeholder="例：〇〇銀行、お財布" value="${esc(acc?.name ?? '')}">`)}
      <div class="seg">
        <label><input type="radio" name="type" value="bank" ${acc?.type !== 'cash' ? 'checked' : ''}><span>銀行</span></label>
        <label><input type="radio" name="type" value="cash" ${acc?.type === 'cash' ? 'checked' : ''}><span>現金</span></label>
      </div>
      ${acc ? '' : field('今の残高（円）', amountInput('initial', ''), '通帳やアプリに表示されている今の残高')}
      ${acc ? '' : field('この残高の日付', `<input type="date" name="date" value="${today()}">`)}
      ${acc && initial ? `<small class="hint">最初の残高は ${L.fmtYen(initial.amount)}（${fmtDate(initial.date)}）です。直すときは履歴から編集してください。</small>` : ''}
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      if (!name) return '名前を入力してください';
      if (acc) {
        await commit(() => {
          acc.name = name;
          acc.type = fd.get('type');
        }, '更新しました');
        return;
      }
      const amt = readAmount(fd, 'initial', { allowZero: true, allowNegative: true });
      if (fd.get('initial') === '') amt.value = 0;
      else if (amt.error) return amt.error;
      const id = newId();
      await commit(() => {
        state.accounts.push({ id, name, type: fd.get('type'), order: state.accounts.length });
        state.transactions.push({ id: newId(), type: 'initial', amount: amt.value, accountId: id, date: fd.get('date') || today(), memo: '' });
      }, `「${name}」を追加しました`);
    },
    onDelete: acc
      ? async () => {
          if (used) return 'この口座には入金・支出の記録があるので削除できません。名前の変更はできます。';
          if (usedElsewhere) return 'この口座はカード・毎月の支払い・毎月の入金・支払い予定・入金予定で使われているので、先にそちらを変更してください。';
          if (!confirm(`「${acc.name}」を削除しますか？`)) return '';
          await commit(() => {
            state.accounts = state.accounts.filter((a) => a.id !== acc.id);
            state.transactions = state.transactions.filter((t) => t.accountId !== acc.id);
          }, '削除しました');
        }
      : null,
  });
}

function openAccountDetail(acc) {
  const bal = L.accountBalance(state, acc.id);
  openModal({
    title: acc.name,
    body: `
      <div class="hero"><div class="label">今の残高</div><div class="big">${L.fmtYen(bal)}</div></div>
      ${field('通帳・アプリの実際の残高（円）', amountInput('actual', '', String(bal)), 'アプリの残高とずれているときに入力すると、差額を「残高の修正」として記録します')}
      <div class="row-btns">
        <button type="button" class="btn small" data-act="income">入金を記録</button>
        <button type="button" class="btn small" data-act="expense">支出を記録</button>
        <button type="button" class="btn small" data-act="edit">名前を編集</button>
      </div>
    `,
    submitLabel: '残高を修正',
    onOpen(form) {
      form.querySelectorAll('[data-act]').forEach((b) =>
        b.addEventListener('click', () => {
          const act = b.dataset.act;
          $('#modal').close();
          if (act === 'edit') openAccountModal(acc);
          else openEntryModal(null, act, acc.id);
        })
      );
    },
    async onSubmit(fd) {
      const amt = readAmount(fd, 'actual', { allowZero: true, allowNegative: true });
      if (amt.error) return amt.error;
      if (amt.value === bal) return 'アプリの残高と同じなので、修正の必要はありません';
      await commit(() => L.adjustBalance(state, acc.id, amt.value, today(), newId), '残高を修正しました');
    },
  });
}

// ---------- カード・支払い予定 ----------
function openCardModal(card = null) {
  if (needAccount()) return;
  openModal({
    title: card ? 'カードを編集' : 'カードを追加',
    body: `
      ${field('カードの名前', `<input name="name" maxlength="30" placeholder="例：〇〇カード" value="${esc(card?.name ?? '')}">`)}
      ${field('引き落とし口座', accountSelect('accountId', card?.accountId))}
      ${field('締め日', `<input name="closingDay" type="number" min="1" max="31" inputmode="numeric" value="${card?.closingDay ?? 31}">`, '月末締めなら 31。レシートのカード払いを、どの月の請求に足すかを決めるのに使います')}
      ${field('引き落としの月', `<select name="payOffset"><option value="1" ${(card?.payOffset ?? 1) === 1 ? 'selected' : ''}>締めた翌月</option><option value="2" ${card?.payOffset === 2 ? 'selected' : ''}>締めた翌々月</option></select>`)}
      ${field('引き落とし日', `<input name="dueDay" type="number" min="1" max="31" inputmode="numeric" value="${card?.dueDay ?? 27}">`, '月末なら 31 にしてください')}
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      const dueDay = Number(fd.get('dueDay'));
      const closingDay = Number(fd.get('closingDay'));
      const payOffset = Number(fd.get('payOffset')) === 2 ? 2 : 1;
      if (!name) return '名前を入力してください';
      if (!Number.isInteger(closingDay) || closingDay < 1 || closingDay > 31) return '締め日は 1〜31 で入力してください';
      if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return '引き落とし日は 1〜31 で入力してください';
      const vals = { name, accountId: fd.get('accountId'), dueDay, closingDay, payOffset };
      await commit(() => {
        if (card) Object.assign(card, vals);
        else state.cards.push({ id: newId(), ...vals });
      }, card ? '更新しました' : `「${name}」を追加しました`);
    },
    onDelete: card
      ? async () => {
          if (!confirm(`「${card.name}」を削除しますか？（これまでの請求の記録は残ります）`)) return '';
          await commit(() => (state.cards = state.cards.filter((c) => c.id !== card.id)), '削除しました');
        }
      : null,
  });
}

function openCardBillModal() {
  if (!state.cards.length) {
    toast('先にカードを登録してください');
    return openCardModal();
  }
  const thisMonth = L.monthOf(today());
  openModal({
    title: 'カードの請求額を入力',
    body: `
      ${field('カード', `<select name="cardId">${state.cards.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>`)}
      ${field('引き落としの月', `<input type="month" name="month" value="${thisMonth}">`)}
      ${field('請求額（円）', amountInput('amount'))}
      <small class="hint" data-due></small>
    `,
    onOpen(form) {
      const upd = () => {
        const c = state.cards.find((x) => x.id === form.cardId.value);
        const m = form.month.value || thisMonth;
        $('[data-due]', form).textContent = c ? `${fmtDate(L.dueDateFor(m, c.dueDay))}に「${accountName(c.accountId)}」から引き落とし` : '';
      };
      form.cardId.addEventListener('change', upd);
      form.month.addEventListener('change', upd);
      upd();
    },
    async onSubmit(fd) {
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      const card = state.cards.find((c) => c.id === fd.get('cardId'));
      const month = fd.get('month') || thisMonth;
      const est = state.payments.find((p) => p.cardId === card.id && p.month === month && p.status === 'pending' && p.estimate);
      if (est && !confirm(`見込み ${L.fmtYen(est.amount)} を、実際の請求額 ${L.fmtYen(amt.value)} に置き換えます。よろしいですか？`)) return '';
      let result;
      await commit(() => {
        result = L.setCardBill(state, card, month, amt.value, today(), newId);
      });
      if (result === 'duplicate') {
        if (!confirm(`${card.name} の ${fmtMonth(month)} の請求はもう入力されています。もう 1 件追加しますか？`)) return '';
        await commit(() => L.setCardBill(state, card, month, amt.value, today(), newId, { allowDuplicate: true }));
      }
      toast(result === 'replaced' ? '見込みを実際の請求額に置き換えました' : '請求額を追加しました');
    },
  });
}

function openPaymentModal(p = null) {
  if (needAccount()) return;
  const isPaid = p?.status === 'paid';
  openModal({
    title: p ? '支払い予定を編集' : '支払い予定を追加',
    body: `
      ${field('名前', `<input name="name" maxlength="40" placeholder="例：家賃、スマホ代" value="${esc(p?.name ?? '')}">`)}
      ${field('金額（円）', amountInput('amount', p?.amount ?? ''))}
      ${field('払う口座', accountSelect('accountId', p?.accountId))}
      ${field('引き落とし日', `<input type="date" name="dueDate" value="${p?.dueDate ?? today()}">`)}
      ${field('カテゴリ', categorySelect('categoryId', 'expense', p?.categoryId ?? L.findCategoryByName(state, '固定費')?.id))}
      ${p?.recurringId ? '<small class="hint">毎月の支払いから自動で作られた予定です。ここではこの回だけが変わります（毎回の金額は設定から変更できます）。</small>' : ''}
      ${isPaid ? '<small class="hint">支払い済みです。未払いに戻すには、履歴からこの支払いの記録を削除してください。</small>' : ''}
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      if (!name) return '名前を入力してください';
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      const vals = {
        name,
        amount: amt.value,
        accountId: fd.get('accountId'),
        dueDate: fd.get('dueDate') || today(),
        categoryId: fd.get('categoryId') || null,
      };
      await commit(() => {
        if (p) {
          Object.assign(p, vals);
          // 支払い済みなら、その支出の記録も合わせて直す
          const tx = p.paidTxId && state.transactions.find((t) => t.id === p.paidTxId);
          if (tx) Object.assign(tx, { amount: vals.amount, accountId: vals.accountId, categoryId: vals.categoryId, memo: vals.name });
        } else state.payments.push({ id: newId(), ...vals, status: 'pending', createdOn: today() });
      }, p ? '更新しました' : '支払い予定を追加しました');
    },
    onDelete:
      p && !isPaid
        ? async () => {
            if (!confirm(`「${p.name}」の予定を削除しますか？`)) return '';
            await commit(() => (state.payments = state.payments.filter((x) => x.id !== p.id)), '削除しました');
          }
        : null,
  });
}

// kind: 'expense' = 毎月の支払い、'income' = 毎月の入金（給料など）
function openRecurringModal(r = null, kind = null) {
  if (needAccount()) return;
  kind ||= r && state.incomeRules.includes(r) ? 'income' : 'expense';
  const inc = kind === 'income';
  const label = inc ? '毎月の入金' : '毎月の支払い';
  const listKey = inc ? 'incomeRules' : 'recurring';
  const defaultCat = L.findCategoryByName(state, inc ? '給料' : '固定費')?.id;
  openModal({
    title: r ? `${label}を編集` : `${label}を追加`,
    body: `
      ${field('名前', `<input name="name" maxlength="40" placeholder="${inc ? '例：給料、仕送り' : '例：家賃、サブスク'}" value="${esc(r?.name ?? '')}">`)}
      ${field(inc ? 'だいたいの金額（円）' : '毎月の金額（円）', amountInput('amount', r?.amount ?? ''), inc ? '毎月違う場合は、いつもの額で大丈夫です。入金済みにするときに実際の額に直せます' : '')}
      ${field(inc ? '入る口座' : '払う口座', accountSelect('accountId', r?.accountId))}
      ${field(inc ? '毎月の入金日' : '毎月の引き落とし日', `<input name="day" type="number" min="1" max="31" inputmode="numeric" value="${r?.day ?? 25}">`, '月末なら 31 にしてください')}
      ${field('カテゴリ', categorySelect('categoryId', kind, r?.categoryId ?? defaultCat), inc ? '「給料」にすると、ホームに「次の給料日まで」の金額が出ます' : '')}
      ${r ? '' : field('いつの分から', `<input type="month" name="startMonth" value="${L.monthOf(today())}">`)}
      ${r ? `<label class="field"><span>状態</span><select name="active"><option value="1" ${r.active ? 'selected' : ''}>続ける</option><option value="0" ${r.active ? '' : 'selected'}>止める${inc ? '' : '（解約した）'}</option></select></label>` : ''}
      ${
        r
          ? `<small class="hint">変更は、まだ${inc ? '入金日' : '引き落とし日'}が来ていない予定にも反映されます。「止める」にすると、先の予定は消えます。</small>`
          : inc
            ? '<small class="hint">入金日の1か月前から「入金予定」に表示されます。「使えるお金」には足しません。</small>'
            : '<small class="hint">引き落とし日の1か月前から「支払い予定」に表示され、「使えるお金」から差し引かれます。</small>'
      }
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      if (!name) return '名前を入力してください';
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      const day = Number(fd.get('day'));
      if (!Number.isInteger(day) || day < 1 || day > 31) return `${inc ? '入金日' : '引き落とし日'}は 1〜31 で入力してください`;
      const vals = { name, amount: amt.value, accountId: fd.get('accountId'), day, categoryId: fd.get('categoryId') || null };
      await commit(() => {
        if (r) {
          L.updateRecurring(state, r, vals, fd.get('active') === '1', today(), newId);
        } else {
          state[listKey].push({ id: newId(), ...vals, startMonth: fd.get('startMonth') || L.monthOf(today()), active: true, generated: [], createdOn: today() });
          L.generateRecurring(state, today(), newId);
        }
      }, r ? '更新しました' : `「${name}」を${label}に追加しました`);
    },
    onDelete: r
      ? async () => {
          if (!confirm(`「${r.name}」を削除しますか？（作られた予定や記録は残ります）`)) return '';
          await commit(() => (state[listKey] = state[listKey].filter((x) => x.id !== r.id)), '削除しました');
        }
      : null,
  });
}

// 入金予定の追加・編集（ボーナスなど 1 回だけのものもここから）
function openIncomeModal(inc = null) {
  if (needAccount()) return;
  const received = inc?.status === 'received';
  openModal({
    title: inc ? '入金予定を編集' : '入金予定を追加',
    body: `
      ${field('名前', `<input name="name" maxlength="40" placeholder="例：ボーナス、お祝い" value="${esc(inc?.name ?? '')}">`)}
      ${field('金額（円）', amountInput('amount', inc?.amount ?? ''))}
      ${field('入る口座', accountSelect('accountId', inc?.accountId))}
      ${field('入金日', `<input type="date" name="dueDate" value="${inc?.dueDate ?? today()}">`)}
      ${field('カテゴリ', categorySelect('categoryId', 'income', inc?.categoryId ?? null), '「給料」にすると、「次の給料日まで」の計算に使います')}
      ${inc?.recurringId ? '<small class="hint">毎月の入金から自動で作られた予定です。ここではこの回だけが変わります。</small>' : ''}
      ${received ? '<small class="hint">入金済みです。予定に戻すには、履歴からこの入金の記録を削除してください。</small>' : ''}
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      if (!name) return '名前を入力してください';
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      const vals = { name, amount: amt.value, accountId: fd.get('accountId'), dueDate: fd.get('dueDate') || today(), categoryId: fd.get('categoryId') || null };
      await commit(() => {
        if (inc) {
          Object.assign(inc, vals);
          const tx = inc.txId && state.transactions.find((t) => t.id === inc.txId);
          if (tx) Object.assign(tx, { amount: vals.amount, accountId: vals.accountId, categoryId: vals.categoryId, memo: vals.name });
        } else state.incomes.push({ id: newId(), ...vals, status: 'pending', createdOn: today() });
      }, inc ? '更新しました' : '入金予定を追加しました');
    },
    onDelete:
      inc && !received
        ? async () => {
            if (!confirm(`「${inc.name}」の入金予定を削除しますか？`)) return '';
            await commit(() => (state.incomes = state.incomes.filter((x) => x.id !== inc.id)), '削除しました');
          }
        : null,
  });
}

// 入金済みにする（実際に入った金額に直せる）
function openReceiveModal(inc) {
  openModal({
    title: `「${inc.name}」を入金済みにする`,
    body: `
      ${field('実際に入った金額（円）', amountInput('amount', inc.amount), '給料明細や通帳の金額に直してください')}
      <small class="hint">「${esc(accountName(inc.accountId))}」に足します。</small>
    `,
    submitLabel: '入金済みにする',
    async onSubmit(fd) {
      const amt = readAmount(fd, 'amount');
      if (amt.error) return amt.error;
      await commit(() => L.receiveIncome(state, inc.id, amt.value, today(), newId), `${L.fmtYen(amt.value)} を入金しました`);
    },
  });
}

function openCategoryModal(cat = null, kind = 'expense') {
  openModal({
    title: cat ? 'カテゴリを編集' : 'カテゴリを追加',
    body: `
      ${field('名前', `<input name="name" maxlength="20" value="${esc(cat?.name ?? '')}">`)}
      ${cat ? '' : `<div class="seg">
        <label><input type="radio" name="kind" value="expense" ${kind === 'expense' ? 'checked' : ''}><span>支出</span></label>
        <label><input type="radio" name="kind" value="income" ${kind === 'income' ? 'checked' : ''}><span>入金</span></label>
      </div>`}
    `,
    async onSubmit(fd) {
      const name = String(fd.get('name') || '').trim();
      if (!name) return '名前を入力してください';
      await commit(() => {
        if (cat) cat.name = name;
        else state.categories.push({ id: newId(), name, kind: fd.get('kind') });
      }, cat ? '更新しました' : '追加しました');
    },
    onDelete: cat
      ? async () => {
          if (!confirm(`「${cat.name}」を削除しますか？このカテゴリの記録は「未分類」になります。`)) return '';
          await commit(() => (state.categories = state.categories.filter((c) => c.id !== cat.id)), '削除しました');
        }
      : null,
  });
}

// ---------- 画面: ホーム ----------
function renderHome() {
  const t = today();
  if (!state.accounts.length) {
    return `<div class="card">
      <h2>はじめに</h2>
      <p>まずは銀行口座やお財布を登録しましょう。今の残高を入れると、そこから記録が始まります。</p>
      <button class="btn primary" data-act="add-account">口座を追加する</button>
    </div>`;
  }
  const assets = L.totalAssets(state);
  const pending = L.pendingPayments(state);
  const pendingSum = L.pendingTotal(state);
  const overdue = pending.filter((p) => L.isOverdue(p, t));
  const incomes = L.pendingIncomes(state);
  const overdueIncomes = incomes.filter((i) => i.dueDate < t);
  const payday = L.untilPayday(state, t);
  const accounts = sortedAccounts();

  const last = state.meta?.lastBackup;
  const backupOld = state.transactions.length > 5 && (!last || L.addDays(last, 30) < t);

  const series = L.dailySeries(state, L.rangeStart(t, ui.chartRange), t);

  return `
    ${saveFailed ? '<div class="notice">保存できませんでした。ブラウザの設定（プライベートモードなど）を確認してください。</div>' : ''}
    ${overdue.length ? `<div class="notice">引き落とし日を過ぎた支払いが ${overdue.length} 件あります。払えていたら「支払い済み」を押してください。</div>` : ''}
    ${overdueIncomes.length ? `<div class="notice">入金日を過ぎた入金予定が ${overdueIncomes.length} 件あります。入っていたら「入金済み」を押してください。</div>` : ''}
    ${backupOld ? `<div class="notice soft backup-notice"><span>${last ? `最後のバックアップから${daysSince(last)}です。` : 'まだバックアップがありません。'}iCloud Drive に保存しておくと安心です。</span><button class="btn small primary" data-act="export">今すぐ保存</button></div>` : ''}

    <section class="card hero">
      <div class="label">使えるお金</div>
      <div class="big">${L.fmtYen(assets - pendingSum)}</div>
      <div class="sub">
        <div>合計資産 <b>${L.fmtYen(assets)}</b></div>
        <div>支払い予定 <b>−${L.fmtYen(pendingSum).replace('-', '')}</b></div>
      </div>
      ${
        payday
          ? `<div class="payday">
              <div class="label">${payday.days > 0 ? `${fmtDate(payday.payday.dueDate)}の給料日まで あと${payday.days}日` : '今日は給料日です'}</div>
              <div><b class="${payday.amount < 0 ? 'over-text' : ''}">${L.fmtYen(payday.amount)}</b>${payday.perDay != null ? `<span class="meta">（1日あたり ${L.fmtYen(payday.perDay)}）</span>` : ''}</div>
            </div>`
          : ''
      }
      <button class="btn receipt-btn" data-act="receipt">📷 レシートを読む</button>
    </section>

    <section class="card">
      <h2>口座 <button class="btn small" data-act="add-account">＋ 追加</button></h2>
      <ul class="list">
        ${accounts
          .map(
            (a) => `<li class="tap" data-account="${a.id}">
              <span>${a.type === 'cash' ? '👛' : '🏦'}</span>
              <div class="grow"><div class="title">${esc(a.name)}</div></div>
              <span class="amt">${L.fmtYen(L.accountBalance(state, a.id))}</span>
            </li>`
          )
          .join('')}
      </ul>
    </section>

    <section class="card">
      <h2>支払い予定</h2>
      ${
        pending.length
          ? `<ul class="list">${pending
              .map((p) => {
                const od = L.isOverdue(p, t);
                return `<li class="${od ? 'overdue' : ''}">
                  <div class="grow tap" data-payment="${p.id}">
                    <div class="title">${od ? '<span class="badge danger">未確認</span> ' : ''}${p.estimate ? '<span class="badge">見込み</span> ' : ''}${esc(p.name)}</div>
                    <div class="meta">${fmtDate(p.dueDate)}・${esc(accountName(p.accountId))}</div>
                  </div>
                  <span class="amt">${L.fmtYen(p.amount)}</span>
                  <button class="btn small" data-pay="${p.id}">支払い済み</button>
                </li>`;
              })
              .join('')}</ul>`
          : '<div class="empty">まだ払っていない予定はありません</div>'
      }
      <div class="row-btns">
        <button class="btn small" data-act="add-bill">＋ カードの請求額</button>
        <button class="btn small" data-act="add-payment">＋ その他の支払い予定</button>
      </div>
    </section>

    <section class="card">
      <h2>入金予定</h2>
      ${
        incomes.length
          ? `<ul class="list">${incomes
              .map((i) => {
                const od = i.dueDate < t;
                return `<li class="${od ? 'overdue' : ''}">
                  <div class="grow tap" data-income="${i.id}">
                    <div class="title">${od ? '<span class="badge danger">未確認</span> ' : ''}${esc(i.name)}</div>
                    <div class="meta">${fmtDate(i.dueDate)}・${esc(accountName(i.accountId))}</div>
                  </div>
                  <span class="amt plus">+${L.fmtYen(i.amount)}</span>
                  <button class="btn small" data-receive="${i.id}">入金済み</button>
                </li>`;
              })
              .join('')}</ul>`
          : `<div class="empty">${state.incomeRules.length ? '近い入金予定はありません' : '給料日を登録すると、次の給料日まで使えるお金が分かります'}</div>`
      }
      <div class="row-btns">
        <button class="btn small" data-act="add-income-rule">＋ 毎月の入金（給料など）</button>
        <button class="btn small" data-act="add-income">＋ 1回だけの入金予定</button>
      </div>
    </section>

    ${renderHomeBudget()}

    <section class="card chart">
      <h2>資産の推移
        <span class="seg" style="width:170px">
          ${['1m', '3m', '1y'].map((r) => `<button data-range="${r}" class="${ui.chartRange === r ? 'on' : ''}">${{ '1m': '1か月', '3m': '3か月', '1y': '1年' }[r]}</button>`).join('')}
        </span>
      </h2>
      ${lineChart(series)}
      <div class="legend">
        <span><i style="background:var(--line-assets)"></i>合計資産</span>
        <span><i style="background:var(--line-available)"></i>使えるお金</span>
      </div>
    </section>
  `;
}

// ---------- 画面: 履歴 ----------
function txRow(tx) {
  let title, sign, cls;
  if (tx.type === 'card') {
    const card = state.cards.find((c) => c.id === tx.cardId);
    const meta = [`💳 ${esc(card?.name ?? 'カード')}`, tx.categoryId ? esc(categoryName(tx.categoryId)) : '', tx.memo ? esc(tx.memo) : ''].filter(Boolean).join('・');
    return `<li class="tap" data-tx="${tx.id}">
      <div class="grow"><div class="title">カード払い</div><div class="meta">${meta}</div></div>
      <span class="amt muted">${L.fmtYen(tx.amount)}</span>
    </li>`;
  }
  if (tx.type === 'transfer') {
    title = `${esc(accountName(tx.accountId))} → ${esc(accountName(tx.toAccountId))}`;
    sign = '';
    cls = '';
  } else {
    const signed = L.txTotalEffect(tx);
    title = tx.type === 'income' || tx.type === 'expense' ? esc(categoryName(tx.categoryId)) : TYPE_LABEL[tx.type];
    sign = signed >= 0 ? '+' : '−';
    cls = signed >= 0 ? 'plus' : 'minus';
  }
  const meta = [tx.type === 'transfer' ? '振替' : esc(accountName(tx.accountId)), tx.memo ? esc(tx.memo) : ''].filter(Boolean).join('・');
  return `<li class="tap" data-tx="${tx.id}">
    <div class="grow"><div class="title">${title}</div><div class="meta">${meta}</div></div>
    <span class="amt ${cls}">${sign}${L.fmtYen(Math.abs(tx.amount))}</span>
  </li>`;
}

// 日付ごとにまとめて並べる（今年でなければ年も出す）
function txGroups(txs) {
  const groups = new Map();
  for (const t of txs) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }
  const thisYear = today().slice(0, 4);
  return [...groups.entries()]
    .map(
      ([d, list]) =>
        `<div class="date-head">${d.slice(0, 4) === thisYear ? '' : `${d.slice(0, 4)}年`}${fmtDate(d)}</div><div class="card" style="padding:4px 16px"><ul class="list">${list.map(txRow).join('')}</ul></div>`
    )
    .join('');
}

const PERIODS = [['all', '全期間'], ['thisMonth', '今月'], ['lastMonth', '先月'], ['3m', '3か月'], ['thisYear', '今年']];
const TYPES = [['', '全種類'], ['expense', '支出'], ['card', 'カード払い'], ['income', '入金'], ['transfer', '振替'], ['adjust', '残高・修正']];
const searchActive = () => {
  const f = ui.search;
  return !!(f.q.trim() || f.period !== 'all' || f.categoryId || f.accountId || f.type);
};

function renderSearchResults() {
  if (!searchActive()) {
    const m = ui.historyMonth;
    const txs = state.transactions.filter((t) => L.monthOf(t.date) === m).sort((a, b) => b.date.localeCompare(a.date));
    return `
      <div class="month-nav">
        <button class="btn small" data-month="history:-1">‹ 前の月</button>
        <b>${fmtMonth(m)}</b>
        <button class="btn small" data-month="history:1">次の月 ›</button>
      </div>
      ${txs.length ? txGroups(txs) : '<div class="card empty">この月の記録はありません</div>'}`;
  }
  const r = L.searchTransactions(state, ui.search, today());
  return `
    <div class="card search-summary">
      <div><b>${r.count}件</b> 見つかりました</div>
      <div class="stats">
        <div><small>支出</small><b class="amt minus">${L.fmtYen(r.expense)}</b></div>
        <div><small>入金</small><b class="amt plus">${L.fmtYen(r.income)}</b></div>
      </div>
      <small class="hint" style="color:var(--muted)">支出の合計にはカード払いも含みます</small>
    </div>
    ${r.count ? txGroups(r.items.slice(0, 300)) : '<div class="card empty">条件に合う記録はありません</div>'}
    ${r.count > 300 ? '<div class="empty">最初の300件だけ表示しています。条件をしぼってください</div>' : ''}`;
}

function renderHistory() {
  const f = ui.search;
  const opt = (list, sel) => list.map(([v, l]) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const filterCount = [f.period !== 'all', f.categoryId, f.accountId, f.type].filter(Boolean).length;
  return `
    <div class="search-bar">
      <input type="search" data-search-q placeholder="メモ・カテゴリ・金額で探す" value="${esc(f.q)}" enterkeyhint="search" autocomplete="off">
      <button class="btn small ${filterCount ? 'on' : ''}" data-act="toggle-filters">絞り込み${filterCount ? `（${filterCount}）` : ''}</button>
    </div>
    <div class="filters ${ui.filtersOpen ? '' : 'hidden'}">
      <select data-filter="period" aria-label="期間">${opt(PERIODS, f.period)}</select>
      <select data-filter="categoryId" aria-label="カテゴリ">
        <option value="">全カテゴリ</option>
        <optgroup label="支出">${state.categories.filter((c) => c.kind === 'expense').map((c) => `<option value="${c.id}" ${c.id === f.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>
        <optgroup label="入金">${state.categories.filter((c) => c.kind === 'income').map((c) => `<option value="${c.id}" ${c.id === f.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>
      </select>
      <select data-filter="accountId" aria-label="口座・カード">
        <option value="">全口座・カード</option>
        ${sortedAccounts().map((a) => `<option value="${a.id}" ${a.id === f.accountId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        ${state.cards.map((c) => `<option value="card:${c.id}" ${'card:' + c.id === f.accountId ? 'selected' : ''}>💳 ${esc(c.name)}</option>`).join('')}
      </select>
      <select data-filter="type" aria-label="種類">${opt(TYPES, f.type)}</select>
      ${searchActive() ? '<button class="btn small ghost" data-act="clear-search">条件をクリア</button>' : ''}
    </div>
    <div id="history-results">${renderSearchResults()}</div>
  `;
}

// 検索欄に入力中は、結果の部分だけ描き直す（入力欄のカーソルが消えないように）
function updateSearchResults() {
  const box = $('#history-results');
  if (box) box.innerHTML = renderSearchResults();
}

// ---------- 予算の表示 ----------
const LEVEL_CLASS = { ok: '', warn: 'warn', over: 'over' };

function budgetBar(spent, budget, level) {
  const pct = Math.min(100, budget ? (spent / budget) * 100 : 0);
  return `<div class="bar ${LEVEL_CLASS[level]}" role="img" aria-label="${Math.round((spent / budget) * 100)}%"><div style="width:${pct}%"></div></div>`;
}

function remainingText(i) {
  return i.remaining >= 0 ? `残り ${L.fmtYen(i.remaining)}` : `<b class="over-text">${L.fmtYen(-i.remaining)} オーバー</b>`;
}

// まとめ画面の予算（カテゴリごとのバー）
function renderBudgetCard(month) {
  const u = L.budgetUsage(state, month);
  if (!u.items.length) {
    return `<div class="card"><h2>予算 <button class="btn small" data-act="budgets">予算を決める</button></h2>
      <div class="empty" style="padding:6px 0">カテゴリごとに毎月の予算を決めると、ここに残りが表示されます</div></div>`;
  }
  return `<div class="card">
    <h2>予算 <button class="btn small" data-act="budgets">予算を変える</button></h2>
    <div class="budget-total">
      <div><b>${L.fmtYen(u.total.spent)}</b> / ${L.fmtYen(u.total.budget)}</div>
      <div class="meta">${remainingText(u.total)}</div>
    </div>
    ${budgetBar(u.total.spent, u.total.budget, u.total.level)}
    <ul class="list budget-list">${u.items
      .map(
        (i) => `<li><div class="grow">
          <div class="budget-row"><span class="title">${esc(i.name)}</span><span class="meta">${L.fmtYen(i.spent)} / ${L.fmtYen(i.budget)}</span></div>
          ${budgetBar(i.spent, i.budget, i.level)}
          <div class="meta">${remainingText(i)}</div>
        </div></li>`
      )
      .join('')}</ul>
    <small class="hint" style="display:block;color:var(--muted)">カードで払った分も、選んだカテゴリの予算に数えます。カードの請求の引き落としは数えません。</small>
  </div>`;
}

// ホームの予算（残りの合計と、8割を超えたカテゴリだけ）
function renderHomeBudget() {
  const u = L.budgetUsage(state, L.monthOf(today()));
  if (!u.items.length) return '';
  const alerts = u.items.filter((i) => i.level !== 'ok');
  return `<section class="card tap-card" data-route-to="summary">
    <h2>今月の予算 <span class="meta">まとめを見る ›</span></h2>
    <div class="budget-total">
      <div class="${u.total.remaining < 0 ? 'over-text' : ''}"><b>${u.total.remaining >= 0 ? `残り ${L.fmtYen(u.total.remaining)}` : `${L.fmtYen(-u.total.remaining)} オーバー`}</b></div>
      <div class="meta">${L.fmtYen(u.total.spent)} / ${L.fmtYen(u.total.budget)}</div>
    </div>
    ${budgetBar(u.total.spent, u.total.budget, u.total.level)}
    ${
      alerts.length
        ? `<ul class="list budget-list">${alerts
            .map((i) => `<li><span class="badge ${i.level === 'over' ? 'danger' : 'warn'}">${i.level === 'over' ? '超過' : '8割'}</span><div class="grow"><span class="title">${esc(i.name)}</span></div><span class="meta">${remainingText(i)}</span></li>`)
            .join('')}</ul>`
        : ''
    }
  </section>`;
}

function openBudgetModal() {
  const cardCat = L.findCategoryByName(state, 'カード支払い')?.id;
  const cats = state.categories.filter((c) => c.kind === 'expense' && c.id !== cardCat);
  const b = state.budgets || {};
  openModal({
    title: '毎月の予算',
    body: `
      <small class="hint">カテゴリごとに毎月の予算を入れてください。空欄のカテゴリは予算なしになります。毎月同じ額が使われ、余っても翌月には繰り越しません。</small>
      ${cats.map((c) => field(c.name, amountInput(`b_${c.id}`, b[c.id] ? String(b[c.id]) : '', '予算なし'))).join('')}
    `,
    async onSubmit(fd) {
      const next = {};
      for (const c of cats) {
        const raw = String(fd.get(`b_${c.id}`) || '').trim();
        if (!raw) continue;
        const n = L.parseAmount(raw);
        if (n === null || n < 0) return `「${c.name}」の予算を数字で入力してください`;
        if (n > 0) next[c.id] = n;
      }
      await commit(() => (state.budgets = next), '予算を保存しました');
    },
  });
}

// ---------- 画面: 今月のまとめ ----------
function renderSummary() {
  const m = ui.summaryMonth;
  const s = L.monthSummary(state, m);
  const items = s.byCategory.map((c, i) => ({ ...c, color: colorAt(i) }));
  return `
    <div class="month-nav">
      <button class="btn small" data-month="summary:-1">‹ 前の月</button>
      <b>${fmtMonth(m)}</b>
      <button class="btn small" data-month="summary:1">次の月 ›</button>
    </div>
    <div class="card">
      <div class="stats">
        <div><small>入金</small><b class="amt plus">${L.fmtYen(s.income)}</b></div>
        <div><small>支出</small><b class="amt minus">${L.fmtYen(s.expense)}</b></div>
        <div><small>差し引き</small><b>${L.fmtYen(s.income - s.expense)}</b></div>
      </div>
      <small class="hint" style="display:block;margin-top:8px;color:var(--muted)">振替と最初の残高・残高の修正は含みません</small>
    </div>
    ${renderBudgetCard(m)}
    <div class="card">
      <h2>カテゴリ別の支出</h2>
      ${
        items.length
          ? `<div class="donut-wrap">${donutChart(items, L.fmtYen(s.expense))}</div>
             <ul class="list">${items
               .map(
                 (c) => `<li><span class="dot" style="background:${c.color}"></span>
                   <div class="grow"><div class="title">${esc(c.name)}</div></div>
                   <span class="meta">${Math.round((c.total / s.expense) * 100)}%</span>
                   <span class="amt">${L.fmtYen(c.total)}</span></li>`
               )
               .join('')}</ul>`
          : '<div class="empty">この月の支出はまだありません</div>'
      }
    </div>
  `;
}

// ---------- 画面: 設定 ----------
function renderSettings() {
  const listOr = (arr, empty, fn) => (arr.length ? `<ul class="list">${arr.map(fn).join('')}</ul>` : `<div class="empty">${empty}</div>`);
  const cats = (kind) =>
    state.categories
      .filter((c) => c.kind === kind)
      .map((c) => `<button class="btn small" data-category="${c.id}">${esc(c.name)}</button>`)
      .join('');
  const last = state.meta?.lastBackup;
  return `
    <section class="card">
      <h2>口座 <button class="btn small" data-act="add-account">＋ 追加</button></h2>
      ${listOr(sortedAccounts(), 'まだありません', (a) => `<li class="tap" data-edit-account="${a.id}">
        <div class="grow"><div class="title">${esc(a.name)}</div><div class="meta">${a.type === 'cash' ? '現金' : '銀行'}</div></div><span>›</span></li>`)}
    </section>

    <section class="card">
      <h2>カード <button class="btn small" data-act="add-card">＋ 追加</button></h2>
      ${listOr(state.cards, 'まだありません', (c) => `<li class="tap" data-card="${c.id}">
        <div class="grow"><div class="title">${esc(c.name)}</div><div class="meta">${(c.closingDay ?? 31) >= 31 ? '月末' : `${c.closingDay}日`}締め・${(c.payOffset ?? 1) === 2 ? '翌々月' : '翌月'}${c.dueDay}日・${esc(accountName(c.accountId))}から</div></div><span>›</span></li>`)}
    </section>

    <section class="card">
      <h2>毎月の支払い <button class="btn small" data-act="add-recurring">＋ 追加</button></h2>
      ${listOr(state.recurring, '家賃やサブスクなど、毎月同じ額の支払いを登録できます', (r) => `<li class="tap" data-recurring="${r.id}">
        <div class="grow"><div class="title">${esc(r.name)} ${r.active ? '' : '<span class="badge">停止中</span>'}</div>
        <div class="meta">毎月${r.day}日・${esc(accountName(r.accountId))}</div></div>
        <span class="amt">${L.fmtYen(r.amount)}</span></li>`)}
    </section>

    <section class="card">
      <h2>毎月の入金 <button class="btn small" data-act="add-income-rule">＋ 追加</button></h2>
      ${listOr(state.incomeRules, '給料など、毎月決まった日に入るお金を登録できます', (r) => `<li class="tap" data-income-rule="${r.id}">
        <div class="grow"><div class="title">${esc(r.name)} ${r.active ? '' : '<span class="badge">停止中</span>'}</div>
        <div class="meta">毎月${r.day}日・${esc(accountName(r.accountId))}・${esc(categoryName(r.categoryId))}</div></div>
        <span class="amt plus">+${L.fmtYen(r.amount)}</span></li>`)}
    </section>

    <section class="card">
      <h2>予算 <button class="btn small" data-act="budgets">${Object.keys(state.budgets || {}).length ? '変える' : '決める'}</button></h2>
      ${(() => {
        const u = L.budgetUsage(state, L.monthOf(today()));
        return u.items.length
          ? `<ul class="list">${u.items.map((i) => `<li class="tap" data-act="budgets"><div class="grow"><div class="title">${esc(i.name)}</div></div><span class="amt">${L.fmtYen(i.budget)}</span></li>`).join('')}
             <li><div class="grow"><div class="title">合計</div></div><span class="amt">${L.fmtYen(u.total.budget)}</span></li></ul>`
          : '<div class="empty">食費などのカテゴリごとに、毎月の予算を決められます</div>';
      })()}
    </section>

    <section class="card">
      <h2>カテゴリ</h2>
      <div class="meta" style="color:var(--muted);font-size:13px">支出</div>
      <div class="row-btns">${cats('expense')}<button class="btn small" data-act="add-cat-expense">＋</button></div>
      <div class="meta" style="color:var(--muted);font-size:13px;margin-top:12px">入金</div>
      <div class="row-btns">${cats('income')}<button class="btn small" data-act="add-cat-income">＋</button></div>
    </section>

    <section class="card">
      <h2>バックアップ</h2>
      <p style="margin:0 0 6px">データはこのスマホの中だけに保存されています。機種変更や故障に備えて、月に1回くらい iCloud Drive に保存しておいてください。</p>
      <ol class="steps">
        <li>「バックアップを書き出す」を押す</li>
        <li>共有メニューで「"ファイル"に保存」を選ぶ</li>
        <li>「iCloud Drive」を選んで「保存」</li>
      </ol>
      <div class="meta" style="color:var(--muted);font-size:13px">最後に書き出した日：${last ? `${fmtDate(last)}（${daysSince(last)}）` : 'まだありません'}</div>
      <div class="row-btns">
        <button class="btn primary" data-act="export">バックアップを書き出す</button>
        <label class="btn">バックアップを読み込む<input type="file" accept=".json,application/json" data-import hidden></label>
      </div>
      <small class="hint" style="display:block;margin-top:8px;color:var(--muted)">新しいiPhoneでは、「バックアップを読み込む」→ iCloud Drive の保存したファイルを選ぶと元に戻せます。</small>
    </section>

    <p style="color:var(--muted);font-size:12px;text-align:center">財産ノート v8</p>
  `;
}

// ---------- バックアップ ----------
// iPhone では共有メニューが開くので、「"ファイル"に保存」→ iCloud Drive を選べる
// 共有メニューはボタンを押した直後でないと開けないため、保存の処理より先に呼ぶ
async function exportBackup() {
  const date = today();
  const snapshot = { ...state, meta: { ...(state.meta || {}), lastBackup: date } };
  const data = JSON.stringify({ app: 'zaisan-note', version: L.STATE_VERSION, exportedAt: new Date().toISOString(), state: snapshot }, null, 2);
  const file = new File([data], `zaisan-backup-${date}.json`, { type: 'application/json' });

  let shared = false;
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      shared = true;
    } catch (e) {
      if (e?.name === 'AbortError') {
        toast('書き出しをやめました');
        return;
      }
      console.warn('share failed, falling back to download', e);
    }
  }
  if (!shared) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  await commit(() => {
    state.meta ||= {};
    state.meta.lastBackup = date;
  }, shared ? 'バックアップを渡しました。保存先を確認してください' : 'バックアップを書き出しました');
}

async function importBackup(file) {
  try {
    const obj = JSON.parse(await file.text());
    const s = obj?.state ?? obj;
    const err = L.validateState(s);
    if (err) return alert(`このファイルは読み込めません：${err}`);
    if (!confirm(`今のデータを、このバックアップ（記録 ${s.transactions.length} 件）で置き換えます。よろしいですか？`)) return;
    await commit(() => {
      state = { ...L.defaultState(newId), ...s, budgets: s.budgets ?? {}, meta: s.meta ?? {} };
      L.generateRecurring(state, today(), newId);
    }, 'バックアップを読み込みました');
  } catch (e) {
    console.error(e);
    alert('このファイルは読み込めません（JSON 形式ではありません）');
  }
}

// ---------- 描画と操作の受け付け ----------
function render() {
  $('#page-title').textContent = TITLES[ui.route];
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.route === ui.route));
  const view = { home: renderHome, history: renderHistory, summary: renderSummary, settings: renderSettings }[ui.route];
  $('#view').innerHTML = view();
}

function onRoute() {
  const r = location.hash.replace('#', '') || 'home';
  ui.route = TITLES[r] ? r : 'home';
  render();
  window.scrollTo(0, 0);
}

function bindEvents() {
  $('#fab').addEventListener('click', () => openEntryModal());
  window.addEventListener('hashchange', onRoute);

  $('#view').addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act],[data-account],[data-edit-account],[data-payment],[data-pay],[data-range],[data-tx],[data-month],[data-card],[data-recurring],[data-category],[data-route-to],[data-income],[data-receive],[data-income-rule]');
    if (!el) return;
    const d = el.dataset;
    if (d.routeTo) {
      ui.summaryMonth = L.monthOf(today());
      location.hash = `#${d.routeTo}`;
    } else if (d.act) {
      ({
        'add-account': () => openAccountModal(),
        receipt: () => startReceipt(),
        'toggle-filters': () => {
          ui.filtersOpen = !ui.filtersOpen;
          render();
        },
        'clear-search': () => {
          ui.search = { q: '', period: 'all', categoryId: '', accountId: '', type: '' };
          render();
        },
        'add-bill': () => openCardBillModal(),
        'add-payment': () => openPaymentModal(),
        'add-card': () => openCardModal(),
        'add-recurring': () => openRecurringModal(null, 'expense'),
        'add-income-rule': () => openRecurringModal(null, 'income'),
        'add-income': () => openIncomeModal(),
        'add-cat-expense': () => openCategoryModal(null, 'expense'),
        'add-cat-income': () => openCategoryModal(null, 'income'),
        budgets: () => openBudgetModal(),
        export: () => exportBackup(),
      })[d.act]?.();
    } else if (d.account) openAccountDetail(state.accounts.find((a) => a.id === d.account));
    else if (d.editAccount) openAccountModal(state.accounts.find((a) => a.id === d.editAccount));
    else if (d.pay) {
      const p = state.payments.find((x) => x.id === d.pay);
      if (confirm(`「${p.name}」${L.fmtYen(p.amount)} を「${accountName(p.accountId)}」から支払い済みにしますか？`)) {
        await commit(() => L.payPayment(state, p.id, today(), newId), '支払い済みにしました');
      }
    } else if (d.payment) openPaymentModal(state.payments.find((x) => x.id === d.payment));
    else if (d.range) {
      ui.chartRange = d.range;
      render();
    } else if (d.tx) openEntryModal(state.transactions.find((t) => t.id === d.tx));
    else if (d.month) {
      const [which, delta] = d.month.split(':');
      ui[`${which}Month`] = L.addMonths(ui[`${which}Month`], Number(delta));
      render();
    } else if (d.card) openCardModal(state.cards.find((c) => c.id === d.card));
    else if (d.recurring) openRecurringModal(state.recurring.find((r) => r.id === d.recurring));
    else if (d.incomeRule) openRecurringModal(state.incomeRules.find((r) => r.id === d.incomeRule));
    else if (d.receive) openReceiveModal(state.incomes.find((i) => i.id === d.receive));
    else if (d.income) openIncomeModal(state.incomes.find((i) => i.id === d.income));
    else if (d.category) openCategoryModal(state.categories.find((c) => c.id === d.category));
  });

  $('#view').addEventListener('change', (e) => {
    if (e.target.matches('[data-import]') && e.target.files[0]) {
      importBackup(e.target.files[0]);
      e.target.value = '';
    }
    if (e.target.matches('[data-filter]')) {
      ui.search[e.target.dataset.filter] = e.target.value;
      render(); // 絞り込みのボタンの数字も変えるため全体を描き直す
    }
  });

  $('#view').addEventListener('input', (e) => {
    if (e.target.matches('[data-search-q]')) {
      ui.search.q = e.target.value;
      updateSearchResults();
    }
  });

  // 日付が変わったまま開きっぱなしでも、戻ってきたら毎月の支払いを作り直す
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && state && L.generateRecurring(state, today(), newId)) await commit(() => {});
  });
}

async function init() {
  try {
    state = await loadState();
  } catch (e) {
    console.error(e);
    saveFailed = true;
  }
  if (!state) {
    state = L.defaultState(newId);
    try {
      await saveState(state);
    } catch {
      saveFailed = true;
    }
  }
  state.budgets ||= {}; // 予算機能より前に作ったデータ
  state.incomeRules ||= []; // 入金予定より前に作ったデータ
  state.incomes ||= [];
  if (L.generateRecurring(state, today(), newId)) await saveState(state).catch(() => (saveFailed = true));
  bindEvents();
  onRoute();
  requestPersist();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('service worker', e));
  }
}

init();
