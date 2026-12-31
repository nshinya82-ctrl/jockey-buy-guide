/**
 * 外部ライブラリ不使用の軽量SVGチャート群
 */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** 勝率・複勝率・回収率に応じたヒートマップ背景色 */
export function heatColor(val, metric = 'plcRate', lowSample = false) {
  if (lowSample && val === 0) return 'rgba(100,116,139,0.12)';
  let t = 0;
  if (metric === 'winRate') t = (val - 5) / 45;
  else if (metric === 'plcRate') t = (val - 25) / 60;
  else if (metric === 'winRoi' || metric === 'plcRoi') t = (val - 55) / 60;
  t = Math.max(0, Math.min(1, t));
  if (t >= 0.65) {
    const a = 0.22 + (t - 0.65) * 0.85;
    return `rgba(16, 185, 129, ${a.toFixed(2)})`; // emerald
  }
  if (t >= 0.42) {
    const a = 0.14 + (t - 0.42) * 0.55;
    return `rgba(245, 158, 11, ${a.toFixed(2)})`; // amber
  }
  const a = 0.18 + (0.42 - t) * 0.65;
  return `rgba(239, 68, 68, ${a.toFixed(2)})`; // red
}

/** オッズ帯別バー＆ラインチャート（勝率・複勝率） */
export function renderOddsBarChart(dataMap, bins, { markerAfter = null, markerLabel = '', baseMap = null } = {}) {
  const rows = bins.map((b) => ({ bin: b, st: dataMap[b] || { n: 0, winRate: 0, plcRate: 0, winRoi: 0, plcRoi: 0, lowSample: true } }));
  const w = 640;
  const h = 228;
  const padL = 36;
  const padR = 14;
  const padT = 28;
  const padB = 46;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / rows.length;
  const bw = Math.max(10, step * 0.34);

  let grid = '';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = padT + plotH - (pct / 100) * plotH;
    grid += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    grid += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)">${pct}%</text>`;
  }

  let bars = '';
  let marker = '';
  rows.forEach((row, i) => {
    const cx = padL + step * i + step / 2;
    const st = row.st;
    const opacity = st.n === 0 ? 0.18 : (st.lowSample ? 0.52 : 1);
    const hWin = (Math.min(100, st.winRate) / 100) * plotH;
    const hPlc = (Math.min(100, st.plcRate) / 100) * plotH;

    bars += `<g opacity="${opacity}">`;
    bars += `<rect x="${cx - bw - 1}" y="${padT + plotH - hWin}" width="${bw}" height="${Math.max(0, hWin)}" rx="3" fill="#f59e0b"><title>${esc(row.bin)}倍: ${st.n}戦 勝率${st.winRate}% 単回収${st.winRoi}%</title></rect>`;
    bars += `<rect x="${cx + 1}" y="${padT + plotH - hPlc}" width="${bw}" height="${Math.max(0, hPlc)}" rx="3" fill="#10b981"><title>${esc(row.bin)}倍: ${st.n}戦 複勝${st.plcRate}% 複回収${st.plcRoi}%</title></rect>`;
    if (st.n > 0) {
      bars += `<text x="${cx - bw / 2 - 1}" y="${Math.max(padT + 9, padT + plotH - hWin - 4)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#fbbf24">${Math.round(st.winRate)}</text>`;
      bars += `<text x="${cx + bw / 2 + 1}" y="${Math.max(padT + 9, padT + plotH - hPlc - 4)}" text-anchor="middle" font-size="9.5" fill="#34d399">${Math.round(st.plcRate)}</text>`;
    }
    bars += `</g>`;

    if (baseMap && baseMap[row.bin] && baseMap[row.bin].n > 0) {
      const by = padT + plotH - (baseMap[row.bin].winRate / 100) * plotH;
      bars += `<line x1="${cx - bw - 2}" y1="${by}" x2="${cx + bw + 2}" y2="${by}" stroke="#94a3b8" stroke-dasharray="3 2" stroke-width="1.3" opacity="0.7"/>`;
    }

    const labelShort = row.bin.length > 6 ? row.bin.replace('-', '–') : row.bin;
    bars += `<text x="${cx}" y="${h - 24}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-main)">${esc(labelShort)}</text>`;
    bars += `<text x="${cx}" y="${h - 10}" text-anchor="middle" font-size="9" fill="var(--text-muted)">${st.n}戦</text>`;

    if (markerAfter && row.bin === markerAfter) {
      const mx = padL + step * (i + 1);
      marker += `<line x1="${mx}" y1="${padT - 8}" x2="${mx}" y2="${padT + plotH}" stroke="#ef4444" stroke-width="2" stroke-dasharray="5 3"/>`;
      marker += `<rect x="${mx - 42}" y="4" width="84" height="17" rx="8" fill="#ef4444"/>`;
      marker += `<text x="${mx}" y="16" text-anchor="middle" font-size="9.5" font-weight="700" fill="#ffffff">${esc(markerLabel || '境界ライン')}</text>`;
    }
  });

  return `<div class="chart-scroll">
    <svg viewBox="0 0 ${w} ${h}" class="chart-svg" role="img" aria-label="オッズ帯別成績チャート">
      ${grid}${bars}${marker}
    </svg>
    <div class="chart-legend">
      <span><i class="lg-dot" style="background:#f59e0b"></i>勝率(%)</span>
      <span><i class="lg-dot" style="background:#10b981"></i>複勝率(%)</span>
      ${baseMap ? '<span><i class="lg-line"></i>JRA平均勝率</span>' : ''}
    </div>
  </div>`;
}

/** 8枠 × 芝/ダート ヒートマップテーブル */
export function renderWakuHeatmap(turfMap, dirtMap, metric = 'plcRate') {
  const metricLabel = { winRate: '勝率', plcRate: '複勝率', winRoi: '単回収', plcRoi: '複回収' }[metric] || '複勝率';
  const renderRow = (label, cls, map) => {
    const cells = ['1', '2', '3', '4', '5', '6', '7', '8'].map((w) => {
      const st = map[w] || { n: 0, winRate: 0, plcRate: 0, winRoi: 0, plcRoi: 0, lowSample: true };
      const val = st[metric] ?? 0;
      const bg = heatColor(val, metric, st.lowSample);
      const lowCls = st.lowSample ? 'hm-low' : '';
      return `<td class="hm-cell ${lowCls}" style="background:${bg}" title="${label}${w}枠: ${st.n}戦 勝率${st.winRate}% 複勝${st.plcRate}% 単回収${st.winRoi}% 複回収${st.plcRoi}%">
        <div class="hm-val">${st.n > 0 ? val.toFixed(1) + '%' : '—'}</div>
        <div class="hm-n">${st.n}戦${st.lowSample && st.n > 0 ? '*' : ''}</div>
      </td>`;
    }).join('');
    return `<tr><th class="hm-surf ${cls}">${label}</th>${cells}</tr>`;
  };

  const wakuHeaders = ['1', '2', '3', '4', '5', '6', '7', '8']
    .map((w) => `<th class="hm-wk wk-${w}">${w}枠</th>`).join('');

  return `<div class="hm-wrap">
    <table class="hm-table" aria-label="枠順ヒートマップ(${metricLabel})">
      <thead><tr><th>コース</th>${wakuHeaders}</tr></thead>
      <tbody>
        ${renderRow('芝', 'surf-t', turfMap)}
        ${renderRow('ダート', 'surf-d', dirtMap)}
      </tbody>
    </table>
    <div class="hm-note">表示指標: <strong>${metricLabel}</strong> ／ *印は10戦未満の参考値</div>
  </div>`;
}

/** 水平バーチャート（10場比較・距離別・月別等） */
export function renderHorizontalBars(items, { valueKey = 'plcRate', maxVal = 100, suffix = '%' } = {}) {
  const rows = items.map((it) => {
    const v = it.stat[valueKey] ?? 0;
    const pct = Math.max(0, Math.min(100, (v / maxVal) * 100));
    const color = heatColor(v, valueKey, it.stat.lowSample).replace(/0\.\d+\)$/, '0.9)');
    const barColor = v >= (valueKey === 'winRoi' || valueKey === 'plcRoi' ? 95 : valueKey === 'winRate' ? 25 : 55)
      ? '#10b981'
      : v >= (valueKey === 'winRoi' || valueKey === 'plcRoi' ? 75 : valueKey === 'winRate' ? 12 : 38)
      ? '#f59e0b'
      : '#ef4444';
    return `<div class="hbar-row ${it.stat.lowSample ? 'is-low' : ''}">
      <div class="hbar-label">${esc(it.label)}<span class="hbar-n">${it.stat.n}戦</span></div>
      <div class="hbar-track">
        <div class="hbar-fill" style="width:${pct.toFixed(1)}%;background:${barColor}"></div>
      </div>
      <div class="hbar-val">${it.stat.n > 0 ? v.toFixed(1) + suffix : '—'}</div>
    </div>`;
  }).join('');
  return `<div class="hbar-list">${rows}</div>`;
}

/** 月別推移SVG（1月〜12月） */
export function renderMonthlyChart(monthlyMap) {
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const w = 600;
  const h = 165;
  const padL = 32;
  const padR = 12;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / 12;

  let maxWin = 15;
  for (const m of months) {
    const st = monthlyMap[m];
    if (st && st.winRate > maxWin) maxWin = st.winRate;
  }
  maxWin = Math.ceil(maxWin / 10) * 10;

  let grid = '';
  for (const f of [0, 0.5, 1]) {
    const val = Math.round(maxWin * f);
    const y = padT + plotH - plotH * f;
    grid += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    grid += `<text x="${padL - 5}" y="${y + 4}" text-anchor="end" font-size="9.5" fill="var(--text-muted)">${val}%</text>`;
  }

  let bars = '';
  months.forEach((m, i) => {
    const st = monthlyMap[m] || { n: 0, winRate: 0, winRoi: 0 };
    const cx = padL + step * i + step / 2;
    const bh = (st.winRate / maxWin) * plotH;
    const color = st.winRoi >= 95 ? '#10b981' : st.winRate >= maxWin * 0.65 ? '#f59e0b' : '#38bdf8';
    bars += `<rect x="${cx - 12}" y="${padT + plotH - bh}" width="24" height="${Math.max(0, bh)}" rx="3" fill="${color}" opacity="${st.n < 10 ? 0.45 : 0.92}"><title>${Number(m)}月: ${st.n}戦 勝率${st.winRate}% 単回収${st.winRoi}%</title></rect>`;
    if (st.n > 0) bars += `<text x="${cx}" y="${Math.max(padT + 8, padT + plotH - bh - 3)}" text-anchor="middle" font-size="9" fill="var(--text-main)">${st.winRate.toFixed(0)}</text>`;
    bars += `<text x="${cx}" y="${h - 17}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--text-main)">${Number(m)}月</text>`;
    bars += `<text x="${cx}" y="${h - 5}" text-anchor="middle" font-size="8.5" fill="var(--text-muted)">${st.n}</text>`;
  });

  return `<div class="chart-scroll">
    <svg viewBox="0 0 ${w} ${h}" class="chart-svg" role="img" aria-label="月別勝率推移">
      ${grid}${bars}
    </svg>
  </div>`;
}
