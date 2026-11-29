// レシートの文字（読み取り結果）から、合計金額と日付を探すファイル
// 読み取りは間違いが多いので、「合計」らしい行を優先しつつ、候補を複数返す

// 全角を半角に、よくある読み間違いを直す
export function normalizeText(text) {
  return String(text || '')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[，、]/g, ',')
    .replace(/[．。]/g, '.')
    .replace(/[：]/g, ':')
    .replace(/[／]/g, '/')
    .replace(/[－ー―‐]/g, (c, i, s) => (/\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || '') ? '-' : c))
    .replace(/[￥\\]/g, '¥')
    .replace(/[ \t\u3000]+/g, ' ');
}

const TOTAL_WORDS = /(合\s*計|総\s*合\s*計|総\s*額|お?買\s*上\s*(げ)?\s*(計|額)?|ご?請\s*求|お?支\s*払\s*(い)?\s*(金\s*額|額|合\s*計)|税\s*込\s*(合\s*計)?|TOTAL)/i;
const SUBTOTAL_WORDS = /(小\s*計)/;
const IGNORE_WORDS = /(預\s*(り|かり)?|お\s*釣|釣\s*(り|銭)|おつり|ポイント|残\s*高|TEL|電\s*話|No\.?|番\s*号|登録|対象|内\s*消\s*費\s*税|消\s*費\s*税|税\s*率|%|点\s*数|個|会員)/i;

// 1 行から金額らしい数字を取り出す
export function amountsInLine(line) {
  const out = [];
  // 1,234 / 1.234 / 1234 / ¥1234 / 1234円。電話番号や時刻（12:30）は除く
  const re = /(?:¥\s*)?(\d{1,3}(?:[,.]\d{3})+|\d{1,7})(?!\s*[:\d/-]|\s*[年月日時分])\s*(円)?/g;
  let m;
  while ((m = re.exec(line))) {
    const raw = m[1];
    const before = line[m.index - 1] || '';
    if (/[\d:/-]/.test(before)) continue; // 日付・時刻・電話番号の一部
    const n = Number(raw.replace(/[,.]/g, ''));
    if (!Number.isFinite(n) || n <= 0 || n > 9999999) continue;
    const yenMarked = m[0].includes('¥') || !!m[2] || /[,.]/.test(raw);
    out.push({ value: n, yenMarked });
  }
  return out;
}

// 日付を探す（西暦・令和・2 桁の年）
export function findDate(text, today) {
  const t = normalizeText(text);
  const pats = [
    /(20\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})/,
    /(?:令\s*和|R)\s*(\d{1,2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})/,
    /(?<![\d])(\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})(?![\d])/,
  ];
  const ty = Number(today.slice(0, 4));
  for (let i = 0; i < pats.length; i++) {
    const re = new RegExp(pats[i].source, 'g');
    let m;
    while ((m = re.exec(t))) {
      let y = Number(m[1]);
      if (i === 1) y += 2018;
      if (i === 2) y += 2000;
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
      if (y < ty - 1 || y > ty) continue;
      const s = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (s > today) continue; // 未来の日付は読み間違い
      return s;
    }
  }
  return null;
}

// 合計金額の候補を、それらしい順に返す
// 返り値: { total: 数字 | null（自信があるときだけ）, candidates: [数字...], date }
export function parseReceipt(text, today) {
  const lines = normalizeText(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const score = new Map();
  const bump = (v, s) => score.set(v, Math.max(score.get(v) ?? -Infinity, s));
  let keywordHit = null;

  lines.forEach((line, i) => {
    const isTotal = TOTAL_WORDS.test(line) && !SUBTOTAL_WORDS.test(line);
    const isSub = SUBTOTAL_WORDS.test(line);
    const ignored = IGNORE_WORDS.test(line) && !isTotal;
    let amts = amountsInLine(line);
    // 「合計」の行に金額がなければ、次の行の金額を見る
    if (isTotal && !amts.length && lines[i + 1]) amts = amountsInLine(lines[i + 1]);
    for (const a of amts) {
      if (ignored) continue;
      let s = a.yenMarked ? 2 : 0;
      if (a.value < 10) s -= 3;
      if (isTotal) s += 10;
      if (isSub) s += 4;
      bump(a.value, s);
    }
    if (isTotal && amts.length && keywordHit === null) keywordHit = amts[amts.length - 1].value;
  });

  const candidates = [...score.entries()]
    .sort((a, b) => b[1] - a[1] || b[0] - a[0])
    .map(([v]) => v)
    .slice(0, 6);

  return { total: keywordHit, candidates, date: findDate(text, today) };
}
