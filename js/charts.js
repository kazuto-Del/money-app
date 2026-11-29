// グラフ（折れ線・円）を SVG で描くファイル。外部のライブラリは使わない

const PALETTE = ['#0f766e', '#d97706', '#2563eb', '#db2777', '#7c3aed', '#65a30d', '#0891b2', '#dc2626', '#64748b', '#a16207'];

export function colorAt(i) {
  return PALETTE[i % PALETTE.length];
}

// 軸に書く短い金額: 123万 / 4.5万 / 8,000
function shortYen(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 100000000) return sign + (a / 100000000).toFixed(1).replace(/\.0$/, '') + '億';
  if (a >= 10000) return sign + (a / 10000).toFixed(a >= 1000000 ? 0 : 1).replace(/\.0$/, '') + '万';
  return sign + a.toLocaleString('ja-JP');
}

function niceStep(range) {
  const raw = range / 3;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

// points: [{ date, assets, available }]
export function lineChart(points) {
  const W = 340, H = 190, L = 44, R = 8, T = 10, B = 24;
  const vals = points.flatMap((p) => [p.assets, p.available]);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) { max += 1000; min -= 1000; }
  const step = niceStep(max - min);
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;

  const x = (i) => L + (points.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (points.length - 1));
  const y = (v) => T + ((max - v) * (H - T - B)) / (max - min);
  const path = (key) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');

  let grid = '';
  for (let v = min; v <= max + 0.5; v += step) {
    grid += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    grid += `<text class="axis" x="${L - 5}" y="${y(v) + 3}" text-anchor="end">${shortYen(v)}</text>`;
  }
  const label = (i, anchor) => {
    const [, m, d] = points[i].date.split('-');
    return `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="${anchor}">${Number(m)}/${Number(d)}</text>`;
  };
  const xlabels = label(0, 'start') + label(Math.floor((points.length - 1) / 2), 'middle') + label(points.length - 1, 'end');
  const last = points.length - 1;

  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="合計資産と使えるお金の推移">
    ${grid}${xlabels}
    <path d="${path('available')}" fill="none" stroke="var(--line-available)" stroke-width="2" stroke-linejoin="round"/>
    <path d="${path('assets')}" fill="none" stroke="var(--line-assets)" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="${x(last)}" cy="${y(points[last].available)}" r="3" fill="var(--line-available)"/>
    <circle cx="${x(last)}" cy="${y(points[last].assets)}" r="3.5" fill="var(--line-assets)"/>
  </svg>`;
}

// items: [{ total, color }]
export function donutChart(items, centerText) {
  const size = 180, r = 64, sw = 26, c = 2 * Math.PI * r;
  const total = items.reduce((s, it) => s + it.total, 0);
  let offset = 0;
  const arcs = items.map((it) => {
    const len = total ? (it.total / total) * c : 0;
    const seg = `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${it.color}" stroke-width="${sw}"
      stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 90 90)"/>`;
    offset += len;
    return seg;
  });
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="カテゴリ別の支出">
    <circle cx="90" cy="90" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="${sw}"/>
    ${arcs.join('')}
    <text x="90" y="86" text-anchor="middle" font-size="12" fill="var(--muted)">支出合計</text>
    <text x="90" y="106" text-anchor="middle" font-size="17" font-weight="700" fill="var(--text)">${centerText}</text>
  </svg>`;
}
