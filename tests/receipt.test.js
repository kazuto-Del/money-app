// レシートの文字から合計金額と日付を探す処理のテスト
import { parseReceipt, amountsInLine, findDate } from '../js/receipt.js';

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
const TODAY = '2026-11-29';

test('典型的なスーパーのレシート', () => {
  const text = `スーパーまるや 福岡店
TEL 092-123-4567
2026年11月28日(土) 18:42
牛乳 ¥198
食パン ¥158
たまご 10個 ¥248
小計 ¥604
(内消費税等 8% ¥44)
合計 ¥652
お預り ¥1,000
お釣り ¥348`;
  const r = parseReceipt(text, TODAY);
  eq(r.total, 652);
  eq(r.date, '2026-11-28');
  eq(r.candidates[0], 652, '一番の候補');
  eq(r.candidates.includes(1000), false, 'お預りは候補にしない');
  eq(r.candidates.includes(348), false, 'お釣りは候補にしない');
});

test('全角数字・「円」表記・スラッシュの日付', () => {
  const text = `コンビニ
２０２６/１１/２０ １２:０５
おにぎり　１５０円
お茶　１２８円
合　計　２７８円
クレジット　２７８円`;
  const r = parseReceipt(text, TODAY);
  eq(r.total, 278);
  eq(r.date, '2026-11-20');
});

test('「合計」の行に金額がなく次の行にある', () => {
  const r = parseReceipt('お買上合計\n¥3,280\n', TODAY);
  eq(r.total, 3280);
});

test('合計が読めないときは候補だけ返す', () => {
  const r = parseReceipt('ランチ ¥980\nドリンク ¥200\n', TODAY);
  eq(r.total, null);
  eq(r.candidates.slice(0, 2), [980, 200]);
});

test('読み間違いでカンマがピリオドになっても読む', () => {
  eq(parseReceipt('合計 ¥1.280', TODAY).total, 1280);
});

test('電話番号・時刻・日付の数字は金額にしない', () => {
  eq(amountsInLine('TEL 092-123-4567'), []);
  eq(amountsInLine('2026/11/28 18:42'), []);
  eq(amountsInLine('2026年11月28日(土)'), []);
});

test('日付：令和・2桁の年・未来は除外', () => {
  eq(findDate('令和8年11月3日', TODAY), '2026-11-03');
  eq(findDate('26.11.27 10:00', TODAY), '2026-11-27');
  eq(findDate('2026/12/25', TODAY), null, '未来の日付は読み間違い');
  eq(findDate('日付なし', TODAY), null);
});

const failed = results.filter((r) => !r.ok);
document.getElementById('summary2').textContent = failed.length ? `❌ ${failed.length} 件失敗 / ${results.length} 件` : `✅ すべて成功（${results.length} 件）`;
document.getElementById('list2').innerHTML = results.map((r) => `<li>${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : `<br><small>${r.msg}</small>`}</li>`).join('');
