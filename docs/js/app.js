import { renderQrSvg } from './qrcode.js';
import { renderOddsBarChart, renderWakuHeatmap, renderHorizontalBars, renderMonthlyChart, heatColor } from './charts.js';
import { evaluateJockey, rankJockeysForCondition } from './checker.js';
import {
  loadUserData, saveUserData, mergeUserData,
  loadGistConfig, saveGistConfig, clearGistConfig,
  pushToGist, pullFromGist,
  exportSyncCode, importSyncCode, downloadUserJson,
} from './sync.js';

const state = {
  meta: null,
  index: [],
  jockeyCache: new Map(),
  userData: loadUserData(),
  gistCfg: loadGistConfig(),
  view: 'list',
  filter: 'all',
  sort: 'rank2026',
  search: '',
  currentCode: null,
  detailTab: 'signals',
  wakuMode: 'fav1',      // fav1 | all
  wakuMetric: 'plcRate', // plcRate | winRate | winRoi | plcRoi
  deepVenue: '05',
  deepMode: 'fav1',
  deepPanelTab: 'ritto',
  deferredInstallPrompt: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

function roiClass(v) {
  if (v >= 95) return 'roi-hi';
  if (v > 0 && v < 70) return 'roi-lo';
  return '';
}

function toHira(str) {
  return String(str || '')
    .normalize('NFKC')
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .toLowerCase()
    .replace(/[\s.・]/g, '');
}

async function fetchJockey(code) {
  if (state.jockeyCache.has(code)) return state.jockeyCache.get(code);
  const res = await fetch(`./data/jockeys/${code}.json`);
  if (!res.ok) throw new Error(`データ読込失敗 (${code})`);
  const data = await res.json();
  state.jockeyCache.set(code, data);
  return data;
}

// ===== Theme =====
function initTheme() {
  const saved = localStorage.getItem('jbg_theme') || 'dark';
  document.documentElement.dataset.theme = saved;
  $('#themeBtn').textContent = saved === 'light' ? '🌙' : '☀️';
  $('#themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('jbg_theme', next);
    $('#themeBtn').textContent = next === 'light' ? '🌙' : '☀️';
  });
}

// ===== Navigation =====
function switchView(viewName, { pushHash = true } = {}) {
  state.view = viewName;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  const navTarget = viewName === 'detail' ? 'list' : viewName;
  $$('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === navTarget));

  if (pushHash) {
    const h = viewName === 'detail' && state.currentCode ? `#jockey/${state.currentCode}` : `#${viewName}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }
  if (viewName === 'checker') renderChecker();
  if (viewName === 'compare') renderCompare();
  if (viewName === 'memo') renderMemo();
  if (viewName === 'sync') renderSync();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function openJockey(code, tab = null) {
  state.currentCode = code;
  state.deepVenue = '';
  const det = $('#view-detail');
  det.innerHTML = `<div class="card empty-msg">データを読み込み中...</div>`;
  switchView('detail');
  try {
    const j = await fetchJockey(code);
    state.detailTab = tab || (j.deepDive ? 'deep' : 'signals');
    renderDetail(j);
  } catch (err) {
    det.innerHTML = `<div class="card empty-msg">読込エラー: ${esc(err.message)}<br><button class="btn-sec" style="margin-top:10px" id="errBackBtn">一覧へ戻る</button></div>`;
    $('#errBackBtn')?.addEventListener('click', () => switchView('list'));
  }
}

function toggleFav(code) {
  const idx = state.userData.favorites.indexOf(code);
  if (idx >= 0) {
    state.userData.favorites.splice(idx, 1);
    toast('お気に入りから解除しました');
  } else {
    state.userData.favorites.push(code);
    toast('お気に入りに登録しました ★');
  }
  saveUserData(state.userData);
  renderList();
  if (state.view === 'detail' && state.currentCode === code && state.jockeyCache.has(code)) {
    renderDetail(state.jockeyCache.get(code));
  }
  if (state.view === 'memo') renderMemo();
}

// ===== List View =====
function renderFeaturedAndMeta() {
  const m = state.meta;
  $('#headerSub').textContent = `${m.period} / 全${m.totalJockeys}名（深掘り${m.deepDive?.total || 1}名）`;
  const deepChip = $('[data-filter="deep"]');
  if (deepChip && m.deepDive?.total) deepChip.textContent = `★超深掘り(${m.deepDive.total}名)`;
  $('#metaStrip').innerHTML = `
    <span class="meta-chip">対象: ${m.totalRaces.toLocaleString()}レース</span>
    <span class="meta-chip">深掘り: ${m.deepDive?.total || 52}名（美浦10・栗東10・外国人・注目）</span>
    <span class="meta-chip">JRA現役: ${m.jraActiveCount}名</span>
    <span class="meta-chip">短期外国人: ${m.foreignCount}名</span>
    <span class="meta-chip">更新: ${m.updatedAt}</span>
  `;

  const lem = state.index.find((x) => x.code === m.featuredCode);
  if (!lem) return;
  const o13 = lem.fav1ByOdds['1.3-1.4'] || [0, 0, 0, 0];
  const o15 = lem.fav1ByOdds['1.5-1.6'] || [0, 0, 0, 0];
  const d8 = lem.wakuZone.df1.outer || [0, 0, 0, 0];
  $('#featuredBanner').innerHTML = `
    <div class="featured-banner" id="openFeatured">
      <div class="featured-top">
        <div>
          <span class="featured-pill">特別特集・超深掘り収録</span>
          <h2 class="featured-name">${esc(lem.name)}（1番人気 完全解剖）</h2>
          <p class="featured-desc">0.1倍刻みオッズ境界・6場×芝ダ×内中外3軸・ノーザンF×厩舎TOP12・G1〜G3別成績</p>
        </div>
        <span class="featured-cta">深掘りを開く →</span>
      </div>
      <div class="featured-metrics">
        <div class="fm-box"><span class="fm-label">1人気 勝率/複勝</span><span class="fm-val em">${lem.fav1.winRate}% / ${lem.fav1.plcRate}%</span></div>
        <div class="fm-box"><span class="fm-label">1.3–1.4倍 勝率</span><span class="fm-val">${o13[1]}%</span></div>
        <div class="fm-box"><span class="fm-label">1.5–1.6倍 急落</span><span class="fm-val" style="color:#fca5a5">${o15[1]}%</span></div>
        <div class="fm-box"><span class="fm-label">ダ外枠1人気 複勝</span><span class="fm-val em">${d8[2]}%</span></div>
      </div>
    </div>
  `;
  $('#openFeatured').addEventListener('click', () => openJockey(lem.code, 'deep'));
  renderDeepPanel();
}

function renderDeepPanel() {
  const dp = $('#deepPanel');
  if (!dp || !state.meta?.deepDive) return;
  const ddMeta = state.meta.deepDive;
  const tab = state.deepPanelTab;
  const codes = tab === 'miho'
    ? ddMeta.mihoTop10
    : tab === 'foreign'
      ? (ddMeta.foreign || [])
      : tab === 'picked'
        ? (ddMeta.picked || ddMeta.extra || [])
        : ddMeta.rittoTop10;
  const rows = codes.map((c) => state.index.find((x) => x.code === c)).filter(Boolean);
  const isForeign = tab === 'foreign';
  dp.innerHTML = `
    <div class="deep-panel">
      <div class="deep-panel-head">
        <span class="deep-panel-title">★ 超深掘り特集（計${ddMeta.total || rows.length}名：美浦10・栗東10・外国人・注目）</span>
        <div class="seg-group">
          <button type="button" class="seg-btn ${tab === 'ritto' ? 'active' : ''}" data-dptab="ritto">栗東TOP10</button>
          <button type="button" class="seg-btn ${tab === 'miho' ? 'active' : ''}" data-dptab="miho">美浦TOP10</button>
          ${(ddMeta.foreign || []).length ? `<button type="button" class="seg-btn ${tab === 'foreign' ? 'active' : ''}" data-dptab="foreign">外国人(${ddMeta.foreign.length})</button>` : ''}
          ${(ddMeta.picked || []).length ? `<button type="button" class="seg-btn ${tab === 'picked' ? 'active' : ''}" data-dptab="picked">指名注目</button>` : ''}
        </div>
      </div>
      <div class="deep-grid ${isForeign ? 'scrollable' : ''}">
        ${rows.map((it, idx) => `
          <button type="button" class="deep-pill" data-dpopen="${it.code}">
            <span class="deep-pill-rk">${tab === 'picked' ? '★' : idx + 1}</span>
            <div class="deep-pill-body">
              <div class="deep-pill-name">${esc(it.shortName)}</div>
              <div class="deep-pill-sub">${isForeign ? `5年${it.all5y.n}戦${it.all5y.w}勝・単回${it.all5y.winRoi}%` : `${it.y2026AllW}勝・1人気複${it.fav1.plcRate}%`}</div>
            </div>
          </button>
        `).join('')}
      </div>
    </div>
  `;
  $$('#deepPanel [data-dptab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.deepPanelTab = b.dataset.dptab;
      renderDeepPanel();
    });
  });
  $$('#deepPanel [data-dpopen]').forEach((b) => {
    b.addEventListener('click', () => openJockey(b.dataset.dpopen, 'deep'));
  });
}

function getFilteredSorted() {
  const q = toHira(state.search);
  const favSet = new Set(state.userData.favorites);
  let rows = state.index.filter((it) => {
    if (state.filter === 'deep' && !it.hasDeepDive) return false;
    if (state.filter === 'fav' && !favSet.has(it.code)) return false;
    if (state.filter === 'jra_active' && it.category !== 'jra_active') return false;
    if (state.filter === 'top50' && it.tier !== 'top50' && it.tier !== 'featured') return false;
    if (state.filter === 'miho' && it.tozai !== '美浦') return false;
    if (state.filter === 'ritto' && it.tozai !== '栗東') return false;
    if (state.filter === 'foreign' && it.category !== 'foreign') return false;
    if (q) {
      const hay = [it.name, it.shortName, it.kanaHira, it.engName, it.trainerName].map(toHira).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const s = state.sort;
  rows.sort((a, b) => {
    if (s === 'rank2026') {
      const ra = a.rank2026 ?? (a.category === 'foreign' ? 500 : 999);
      const rb = b.rank2026 ?? (b.category === 'foreign' ? 500 : 999);
      return ra - rb || b.all5y.w - a.all5y.w;
    }
    if (s === 'all5yW') return b.all5y.w - a.all5y.w;
    if (s === 'fav1Win') return (b.fav1.n >= 15 ? b.fav1.winRate : -1) - (a.fav1.n >= 15 ? a.fav1.winRate : -1);
    if (s === 'fav1Plc') return (b.fav1.n >= 15 ? b.fav1.plcRate : -1) - (a.fav1.n >= 15 ? a.fav1.plcRate : -1);
    if (s === 'fav1Roi') return (b.fav1.n >= 15 ? b.fav1.winRoi : -1) - (a.fav1.n >= 15 ? a.fav1.winRoi : -1);
    if (s === 'allRoi') return (b.all5y.n >= 50 ? b.all5y.winRoi : -1) - (a.all5y.n >= 50 ? a.all5y.winRoi : -1);
    if (s === 'turfWin') return (b.turf.n >= 30 ? b.turf.winRate : -1) - (a.turf.n >= 30 ? a.turf.winRate : -1);
    if (s === 'dirtWin') return (b.dirt.n >= 30 ? b.dirt.winRate : -1) - (a.dirt.n >= 30 ? a.dirt.winRate : -1);
    return 0;
  });
  return rows;
}

function renderList() {
  const rows = getFilteredSorted();
  const favSet = new Set(state.userData.favorites);
  $('#listCount').textContent = `${rows.length}名を表示中（タップで買い条件・全データ図鑑を表示）`;

  if (rows.length === 0) {
    $('#jockeyGrid').innerHTML = `<div class="card empty-msg" style="grid-column:1/-1">該当する騎手が見つかりません。検索条件を変えてみてください。</div>`;
    return;
  }

  $('#jockeyGrid').innerHTML = rows.map((it) => {
    const isFav = favSet.has(it.code);
    const tozaiCls = it.tozai === '美浦' ? 'miho' : (it.tozai === '栗東' ? 'ritto' : 'foreign');
    const rk = it.rank2026 ? `${it.rank2026}位` : '短期';
    const rkCls = it.rank2026 && it.rank2026 <= 3 ? 'top3' : '';
    return `<article class="j-card ${it.tier === 'featured' ? 'is-featured' : ''}" data-open="${it.code}">
      <div class="j-head">
        <div class="j-name-wrap">
          <span class="j-rank ${rkCls}">${rk}</span>
          <span class="j-name">${esc(it.name)}</span>
          <span class="j-tag ${tozaiCls}">${esc(it.tozai)}</span>
          ${it.hasDeepDive ? '<span class="j-tag deep">★深掘り</span>' : ''}
        </div>
        <button type="button" class="fav-btn ${isFav ? 'on' : ''}" data-fav="${it.code}" aria-label="お気に入り">${isFav ? '★' : '☆'}</button>
      </div>
      <div class="j-stats">
        <div class="js-box"><span class="js-lbl">26年勝利</span><span class="js-val gold">${it.y2026AllW}勝</span></div>
        <div class="js-box"><span class="js-lbl">1人気勝率</span><span class="js-val ${it.fav1.winRate >= 35 ? 'hi' : ''}">${it.fav1.n ? it.fav1.winRate + '%' : '—'}</span></div>
        <div class="js-box"><span class="js-lbl">1人気複勝</span><span class="js-val ${it.fav1.plcRate >= 68 ? 'hi' : ''}">${it.fav1.n ? it.fav1.plcRate + '%' : '—'}</span></div>
        <div class="js-box"><span class="js-lbl">全体単回収</span><span class="js-val ${roiClass(it.all5y.winRoi)}">${it.all5y.winRoi}%</span></div>
      </div>
      <div class="j-sigs">
        ${it.topBuy ? `<div class="j-sig-buy">✅ ${esc(it.topBuy)}</div>` : ''}
        ${it.topAvoid ? `<div class="j-sig-avd">⚠️ ${esc(it.topAvoid)}</div>` : ''}
      </div>
    </article>`;
  }).join('');

  $$('#jockeyGrid [data-open]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-fav]')) return;
      openJockey(card.dataset.open);
    });
  });
  $$('#jockeyGrid [data-fav]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFav(btn.dataset.fav);
    });
  });
}

// ===== Detail View =====
function statTableRows(entries) {
  return entries.map(([label, st, rowCls = '']) => `
    <tr class="${rowCls} ${st.lowSample ? 'is-low' : ''}">
      <td>${esc(label)}${st.lowSample && st.n > 0 ? ' *' : ''}</td>
      <td>${st.n}</td>
      <td>${st.w}</td>
      <td>${st.n ? st.winRate.toFixed(1) + '%' : '—'}</td>
      <td>${st.n ? st.quaRate.toFixed(1) + '%' : '—'}</td>
      <td>${st.n ? st.plcRate.toFixed(1) + '%' : '—'}</td>
      <td class="${roiClass(st.winRoi)}">${st.n ? st.winRoi.toFixed(1) + '%' : '—'}</td>
      <td class="${roiClass(st.plcRoi)}">${st.n ? st.plcRoi.toFixed(1) + '%' : '—'}</td>
    </tr>
  `).join('');
}

function statTable(headers, rowsHtml) {
  return `<div class="tbl-wrap"><table class="data-tbl">
    <thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table></div>`;
}

function renderDetail(j) {
  const p = j.profile;
  const s = j.summary;
  const isFav = state.userData.favorites.includes(p.code);
  const tabs = [];
  if (j.deepDive) tabs.push({ id: 'deep', label: '★ 超深掘り', cls: 'deep' });
  tabs.push(
    { id: 'signals', label: '買い/消し' },
    { id: 'odds', label: 'オッズ・人気' },
    { id: 'waku', label: '芝ダ×枠順' },
    { id: 'venues', label: '10場・コース' },
    { id: 'cond', label: '馬場・脚質・格' },
    { id: 'aff', label: '厩舎・血統・馬主' },
  );

  const noteObj = state.userData.jockeyNotes[p.code] || { text: '' };

  let bodyHtml = '';
  if (state.detailTab === 'deep' && j.deepDive) {
    const dd = j.deepDive;
    const fineBins = state.meta.bins.fineOdds;
    // JSのObject.keysは"10"等の数値キーを先頭に並べるため、実騎乗数降順で並び替える
    const venueKeys = Object.keys(dd.venueSurfWaku || {}).sort((a, b) => (j.venues[b]?.all?.n || 0) - (j.venues[a]?.all?.n || 0));
    if (!dd.venueSurfWaku[state.deepVenue] && venueKeys.length > 0) {
      state.deepVenue = venueKeys[0];
    }
    const vsw = dd.venueSurfWaku[state.deepVenue];
    const vswKey = state.deepMode === 'fav1' ? ['turfFav1', 'dirtFav1'] : ['turf', 'dirt'];
    const zoneRows = (label, map) => ['inner', 'mid', 'outer'].map((zk) => {
      const zLbl = zk === 'inner' ? '内(1-3)' : zk === 'mid' ? '中(4-6)' : '外(7-8)';
      return [`${label}・${zLbl}`, map[zk]];
    });
    const highlightBins = new Set(['1.1', '1.2', '1.3', '1.4']);
    const btRows = dd.breederTrainer || [];
    const nfRows = dd.northernByTrainer || [];

    bodyHtml = `
      <div class="card">
        <h3 class="card-title">${esc(dd.title)}</h3>
        ${Array.isArray(dd.quickSummary) && dd.quickSummary.length ? `
          <ul class="summary-bullets">
            ${dd.quickSummary.map((line) => `<li>${esc(line)}</li>`).join('')}
          </ul>
        ` : ''}
        <div class="insight-box">💡 <strong>オッズ境界の要点：</strong>${esc(dd.oddsInsight)}</div>
        <h4 class="card-title" style="margin-top:8px">1番人気 0.1倍刻み推移${dd.cliffLabel ? `（${esc(dd.cliffLabel)}）` : ''}</h4>
        ${renderOddsBarChart(dd.oddsFine, fineBins, dd.cliffAfter ? { markerAfter: dd.cliffAfter, markerLabel: dd.cliffLabel } : {})}
        ${statTable(
          ['オッズ', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows(fineBins.map((b) => [
            b + (b.includes('+') ? '' : '倍'),
            dd.oddsFine[b],
            (dd.cliffAfter && b === dd.cliffAfter) || (highlightBins.has(b) && dd.oddsFine[b].winRoi >= 95 && dd.oddsFine[b].n >= 5)
              ? 'highlight-row'
              : (dd.oddsFine[b].winRoi > 0 && dd.oddsFine[b].winRoi < 68 && dd.oddsFine[b].n >= 15) ? 'danger-row' : '',
          ]))
        )}
      </div>

      ${vsw ? `<div class="card">
        <div class="card-title">
          <span>主力6競馬場 × 芝ダ × 枠3軸クロス</span>
          <div class="seg-group">
            <button type="button" class="seg-btn ${state.deepMode === 'fav1' ? 'active' : ''}" data-deepmode="fav1">1番人気</button>
            <button type="button" class="seg-btn ${state.deepMode === 'all' ? 'active' : ''}" data-deepmode="all">全体</button>
          </div>
        </div>
        <div class="chip-row" style="margin-bottom:8px">
          ${venueKeys.map((vc) => `<button type="button" class="chip ${state.deepVenue === vc ? 'active' : ''}" data-deepvenue="${vc}">${dd.venueSurfWaku[vc].name}</button>`).join('')}
        </div>
        ${statTable(
          [`${vsw.name} 条件`, '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows([
            ...zoneRows('芝', vsw[vswKey[0]]),
            ...zoneRows('ダート', vsw[vswKey[1]]),
          ])
        )}
      </div>` : ''}

      <div class="two-col">
        <div class="card">
          <h3 class="card-title">生産者 × 厩舎 勝負タッグ TOP12</h3>
          ${btRows.length ? statTable(
            ['生産者 × 厩舎', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(btRows.map((t) => [t.name, t, t.winRoi >= 95 ? 'highlight-row' : '']))
          ) : '<div class="empty-msg">該当データ少なめ</div>'}
        </div>
        <div class="card">
          <h3 class="card-title">ノーザンファーム × 厩舎 TOP12</h3>
          ${nfRows.length ? statTable(
            ['厩舎', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(nfRows.map((t) => [t.name, t, t.winRoi >= 90 ? 'highlight-row' : '']))
          ) : `<div class="empty-msg">ノーザンファーム生産馬の騎乗が少なめ（計${dd.northernTotal || 0}戦）のため、左の「生産者 × 厩舎」タッグをご参照ください。</div>`}
        </div>
      </div>

      <div class="card">
        <h3 class="card-title">重賞グレード別（G1 / G2 / G3）</h3>
        ${statTable(
          ['条件', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows([
            ['G1 全体', dd.gradedBreakdown['重賞(G1)'].all],
            ['G1 1番人気', dd.gradedBreakdown['重賞(G1)'].fav1, 'highlight-row'],
            ['G1 2番人気', dd.gradedBreakdown['重賞(G1)'].fav2],
            ['G1 単勝1倍台', dd.gradedBreakdown['重賞(G1)'].odds1x],
            ['G2 全体', dd.gradedBreakdown['重賞(G2)'].all],
            ['G2 1番人気', dd.gradedBreakdown['重賞(G2)'].fav1],
            ['G2 2番人気', dd.gradedBreakdown['重賞(G2)'].fav2],
            ['G2 単勝1倍台', dd.gradedBreakdown['重賞(G2)'].odds1x, dd.gradedBreakdown['重賞(G2)'].odds1x.n >= 5 && dd.gradedBreakdown['重賞(G2)'].odds1x.winRate < 45 ? 'danger-row' : ''],
            ['G3 全体', dd.gradedBreakdown['重賞(G3)'].all],
            ['G3 1番人気', dd.gradedBreakdown['重賞(G3)'].fav1, dd.gradedBreakdown['重賞(G3)'].fav1.n >= 10 && dd.gradedBreakdown['重賞(G3)'].fav1.plcRate < 60 ? 'danger-row' : ''],
            ['G3 2番人気', dd.gradedBreakdown['重賞(G3)'].fav2],
            ['G3 単勝1倍台', dd.gradedBreakdown['重賞(G3)'].odds1x],
          ])
        )}
      </div>
    `;
  } else if (state.detailTab === 'signals') {
    bodyHtml = `
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">✅ 買い条件（実測データから自動抽出）</h3>
          <div class="signal-list">
            ${j.signals.buy.map((sg) => `
              <div class="sig-card buy">
                <div class="sig-head"><span class="sig-badge ${sg.rank.toLowerCase()}">${sg.rank}</span>${esc(sg.title)}</div>
                <div class="sig-stat">${esc(sg.stat)}</div>
                <div class="sig-reason">${esc(sg.reason)}</div>
              </div>
            `).join('') || '<div class="empty-msg">該当データ少なめ</div>'}
          </div>
        </div>
        <div class="card">
          <h3 class="card-title">⚠️ 消し・割引条件（取りこぼし注意）</h3>
          <div class="signal-list">
            ${j.signals.avoid.map((sg) => `
              <div class="sig-card avoid">
                <div class="sig-head"><span class="sig-badge ${sg.level === '危険' ? 'danger' : 'warn'}">${sg.level}</span>${esc(sg.title)}</div>
                <div class="sig-stat">${esc(sg.stat)}</div>
                <div class="sig-reason">${esc(sg.reason)}</div>
              </div>
            `).join('') || '<div class="empty-msg">目立った危険条件なし</div>'}
          </div>
        </div>
      </div>
      <div class="card">
        <h3 class="card-title">継続騎乗 vs 乗り替わり ＆ 前走着順別</h3>
        ${statTable(
          ['区分', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows([
            ['継続騎乗（全体）', j.extra.rideChange.continueAll],
            ['乗り替わり（全体）', j.extra.rideChange.changeAll],
            ['継続騎乗（1人気）', j.extra.rideChange.continueFav1],
            ['乗り替わり（1人気）', j.extra.rideChange.changeFav1],
            ['前走1着', j.extra.prevRank['前走1着']],
            ['前走2-3着', j.extra.prevRank['前走2-3着']],
            ['前走4着以下', j.extra.prevRank['前走4着以下']],
            ['初出走', j.extra.prevRank['初出走']],
          ])
        )}
      </div>
      <div class="card">
        <h3 class="card-title">月別勝率推移（1〜12月）</h3>
        ${renderMonthlyChart(j.extra.monthly)}
      </div>
    `;
  } else if (state.detailTab === 'odds') {
    const fBins = state.meta.bins.fav1Odds;
    const aBins = state.meta.bins.allOdds;
    const pBins = state.meta.bins.pop;
    bodyHtml = `
      <div class="card">
        <div class="card-title">
          <span>1番人気 単勝オッズ帯別</span>
          <span class="card-sub">頭50%超: <strong>${s.fav1Border.win50}</strong> / 複勝70%超: <strong>${s.fav1Border.plc70}</strong></span>
        </div>
        ${renderOddsBarChart(j.fav1ByOdds, fBins, { baseMap: state.meta.baseline.fav1ByOdds })}
        ${statTable(
          ['オッズ帯', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows(fBins.map((b) => [b + '倍', j.fav1ByOdds[b], j.fav1ByOdds[b].winRoi >= 95 ? 'highlight-row' : '']))
        )}
      </div>
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">全出走 オッズ帯別</h3>
          ${statTable(
            ['オッズ帯', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(aBins.map((b) => [b + '倍', j.allByOdds[b], j.allByOdds[b].winRoi >= 100 ? 'highlight-row' : '']))
          )}
        </div>
        <div class="card">
          <h3 class="card-title">人気別成績</h3>
          ${statTable(
            ['人気', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(pBins.map((b) => [b, j.byPopularity[b], j.byPopularity[b].winRoi >= 100 ? 'highlight-row' : '']))
          )}
        </div>
      </div>
    `;
  } else if (state.detailTab === 'waku') {
    const tMap = state.wakuMode === 'fav1' ? j.waku.turfFav1 : j.waku.turfAll;
    const dMap = state.wakuMode === 'fav1' ? j.waku.dirtFav1 : j.waku.dirtAll;
    const zt = state.wakuMode === 'fav1' ? j.wakuZones.turfFav1 : j.wakuZones.turfAll;
    const zd = state.wakuMode === 'fav1' ? j.wakuZones.dirtFav1 : j.wakuZones.dirtAll;
    bodyHtml = `
      <div class="card">
        <div class="card-title">
          <span>芝・ダート × 8枠ヒートマップ</span>
          <div class="seg-group">
            <button type="button" class="seg-btn ${state.wakuMode === 'fav1' ? 'active' : ''}" data-wkmode="fav1">1番人気</button>
            <button type="button" class="seg-btn ${state.wakuMode === 'all' ? 'active' : ''}" data-wkmode="all">全体</button>
          </div>
        </div>
        <div class="seg-group" style="margin-bottom:8px">
          ${[['plcRate', '複勝率'], ['winRate', '勝率'], ['winRoi', '単回収'], ['plcRoi', '複回収']].map(([k, lbl]) =>
            `<button type="button" class="seg-btn ${state.wakuMetric === k ? 'active' : ''}" data-wkmet="${k}">${lbl}</button>`
          ).join('')}
        </div>
        ${renderWakuHeatmap(tMap, dMap, state.wakuMetric)}
      </div>
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">芝 内/中/外ゾーン（${state.wakuMode === 'fav1' ? '1人気' : '全体'}）</h3>
          ${statTable(['枠ゾーン', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([['内(1-2枠)', zt.inner], ['中(3-5枠)', zt.mid], ['外(6-8枠)', zt.outer]]))}
        </div>
        <div class="card">
          <h3 class="card-title">ダート 内/中/外ゾーン（${state.wakuMode === 'fav1' ? '1人気' : '全体'}）</h3>
          ${statTable(['枠ゾーン', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([['内(1-2枠)', zd.inner], ['中(3-5枠)', zd.mid], ['外(6-8枠)', zd.outer]]))}
        </div>
      </div>
    `;
  } else if (state.detailTab === 'venues') {
    const vList = Object.entries(j.venues).map(([c, v]) => ({ code: c, ...v }));
    bodyHtml = `
      <div class="card">
        <h3 class="card-title">全10競馬場 1番人気 複勝率</h3>
        ${renderHorizontalBars(vList.map((v) => ({ label: v.name, stat: v.fav1 })), { valueKey: 'plcRate', maxVal: 100 })}
      </div>
      <div class="card">
        <h3 class="card-title">全10競馬場 詳細成績（芝・ダート・1人気）</h3>
        ${statTable(
          ['競馬場', '全体n', '全体勝', '全体複', '単回収', '芝勝', 'ダ勝', '1人気勝', '1人気複', '1人気単回'],
          vList.map((v) => `
            <tr class="${v.all.lowSample ? 'is-low' : ''}">
              <td>${v.name}</td>
              <td>${v.all.n}</td>
              <td>${v.all.n ? v.all.winRate.toFixed(1) + '%' : '—'}</td>
              <td>${v.all.n ? v.all.plcRate.toFixed(1) + '%' : '—'}</td>
              <td class="${roiClass(v.all.winRoi)}">${v.all.n ? v.all.winRoi.toFixed(1) + '%' : '—'}</td>
              <td>${v.turf.n ? v.turf.winRate.toFixed(1) + '%' : '—'}</td>
              <td>${v.dirt.n ? v.dirt.winRate.toFixed(1) + '%' : '—'}</td>
              <td>${v.fav1.n ? v.fav1.winRate.toFixed(1) + '%' : '—'}</td>
              <td>${v.fav1.n ? v.fav1.plcRate.toFixed(1) + '%' : '—'}</td>
              <td class="${roiClass(v.fav1.winRoi)}">${v.fav1.n ? v.fav1.winRoi.toFixed(1) + '%' : '—'}</td>
            </tr>
          `).join('')
        )}
      </div>
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">得意コース TOP8</h3>
          ${statTable(['コース', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(j.bestCourses.map((c) => [c.label, c, 'highlight-row'])))}
        </div>
        <div class="card">
          <h3 class="card-title">苦戦コース WORST5</h3>
          ${statTable(['コース', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(j.worstCourses.map((c) => [c.label, c, 'danger-row'])))}
        </div>
      </div>
    `;
  } else if (state.detailTab === 'cond') {
    bodyHtml = `
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">芝 距離帯別（全体 / 1人気）</h3>
          ${statTable(['距離', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([
              ...state.meta.bins.turfDist.map((b) => [`芝${b}m`, j.distances.turfAll[b]]),
              ...state.meta.bins.turfDist.map((b) => [`1人気 ${b}m`, j.distances.turfFav1[b]]),
            ]))}
        </div>
        <div class="card">
          <h3 class="card-title">ダート 距離帯別（全体 / 1人気）</h3>
          ${statTable(['距離', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([
              ...state.meta.bins.dirtDist.map((b) => [`ダ${b}m`, j.distances.dirtAll[b]]),
              ...state.meta.bins.dirtDist.map((b) => [`1人気 ${b}m`, j.distances.dirtFav1[b]]),
            ]))}
        </div>
      </div>
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">馬場状態別（芝・ダート）</h3>
          ${statTable(['馬場', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([
              ...['良', '稍重', '重', '不良', '道悪(重・不)'].map((b) => [`芝・${b}`, j.baba.turf[b]]),
              ...['良', '稍重', '重', '不良', '道悪(重・不)'].map((b) => [`ダ・${b}`, j.baba.dirt[b]]),
            ]))}
        </div>
        <div class="card">
          <h3 class="card-title">脚質別（全体 / 1番人気）</h3>
          ${statTable(['脚質', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows([
              ...['逃げ', '先行', '差し', '追込'].map((k) => [`全体・${k}`, j.runningStyle.all[k]]),
              ...['逃げ', '先行', '差し', '追込'].map((k) => [`1人気・${k}`, j.runningStyle.fav1[k], k === '逃げ' ? 'highlight-row' : (k === '追込' ? 'danger-row' : '')]),
            ]))}
        </div>
      </div>
      <div class="card">
        <h3 class="card-title">クラス別成績 ＆ 単勝1倍台（平場 vs 重賞）</h3>
        ${statTable(['クラス', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows([
            ...state.meta.bins.classes.map((c) => [c, j.classes.byClass[c]]),
            ['重賞1番人気', j.classes.gradedFav1],
            ['重賞 単勝1倍台', j.classes.gradedOdds1x],
            ['平場 単勝1倍台', j.classes.flatOdds1x],
          ]))}
      </div>
    `;
  } else if (state.detailTab === 'aff') {
    const aff = j.affiliations;
    bodyHtml = `
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">得意厩舎 TOP10</h3>
          ${statTable(['厩舎', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(aff.trainers.map((t) => [t.name, t, t.winRoi >= 100 ? 'highlight-row' : ''])))}
        </div>
        <div class="card">
          <h3 class="card-title">得意種牡馬（父）TOP10</h3>
          ${statTable(['父馬', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(aff.sires.map((t) => [t.name, t, t.winRoi >= 100 ? 'highlight-row' : ''])))}
        </div>
      </div>
      <div class="two-col">
        <div class="card">
          <h3 class="card-title">得意生産者 TOP8</h3>
          ${statTable(['生産者', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(aff.breeders.map((t) => [t.name, t, t.winRoi >= 100 ? 'highlight-row' : ''])))}
        </div>
        <div class="card">
          <h3 class="card-title">得意馬主 TOP10</h3>
          ${statTable(['馬主', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
            statTableRows(aff.owners.map((t) => [t.name, t, t.winRoi >= 100 ? 'highlight-row' : ''])))}
        </div>
      </div>
      <div class="card">
        <h3 class="card-title">得意母父（BMS）TOP8</h3>
        ${statTable(['母父', '戦数', '1着', '勝率', '連対', '複勝', '単回収', '複回収'],
          statTableRows(aff.bms.map((t) => [t.name, t])))}
      </div>
    `;
  }

  $('#view-detail').innerHTML = `
    <div class="detail-back-row">
      <button type="button" class="btn-back" id="detBack">← 一覧へ</button>
      <div style="display:flex;gap:6px">
        <button type="button" class="btn-sec" id="detCheck">診断で開く</button>
        <button type="button" class="btn-sec" id="detFav">${isFav ? '★ 登録済' : '☆ お気に入り'}</button>
      </div>
    </div>
    <div class="detail-hero ${p.tier === 'featured' ? 'featured' : ''}">
      <div class="dh-top">
        <div>
          <h2 class="dh-name">${esc(p.name)}</h2>
          <div class="dh-meta">${esc(p.tozai)}${p.trainerName ? '・' + esc(p.trainerName) + '厩舎' : ''} / 2026年${p.rank2026 ? p.rank2026 + '位' : '短期'} / 5年計${s.all5y.n}戦${s.all5y.w}勝${p.menkyoYear ? ` / 免許${p.menkyoYear}年` : ''}</div>
        </div>
      </div>
      <div class="kpi-grid">
        <div class="kpi"><span class="kpi-lbl">2026年(総合)</span><span class="kpi-val">${s.y2026All.w}勝</span><span class="kpi-sub">${s.y2026All.n}戦 ${s.y2026All.winRate}%</span></div>
        <div class="kpi"><span class="kpi-lbl">1人気(5年)</span><span class="kpi-val" style="color:var(--accent)">${s.fav1_5y.winRate}%</span><span class="kpi-sub">複勝${s.fav1_5y.plcRate}%</span></div>
        <div class="kpi"><span class="kpi-lbl">1人気単回収</span><span class="kpi-val ${roiClass(s.fav1_5y.winRoi)}">${s.fav1_5y.winRoi}%</span><span class="kpi-sub">複回${s.fav1_5y.plcRoi}%</span></div>
        <div class="kpi"><span class="kpi-lbl">芝 / ダ勝率</span><span class="kpi-val">${s.turf5y.winRate}%</span><span class="kpi-sub">ダ ${s.dirt5y.winRate}%</span></div>
      </div>
    </div>
    <div class="subtab-bar">
      ${tabs.map((t) => `<button type="button" class="subtab ${t.cls || ''} ${state.detailTab === t.id ? 'active' : ''}" data-dtab="${t.id}">${t.label}</button>`).join('')}
    </div>
    ${bodyHtml}
    <div class="card">
      <h3 class="card-title">📝 ${esc(p.name)} マイ買い条件メモ（スマホ同期対象）</h3>
      <textarea id="detNoteInput" class="textarea-full" placeholder="自分なりの買い・消しルールをメモ（例: ダ1枠は切る、単勝1.4倍まで頭固定）">${esc(noteObj.text)}</textarea>
      <div class="btn-row">
        <button type="button" class="btn-pri" id="detNoteSave">メモを保存</button>
      </div>
    </div>
  `;

  $('#detBack').addEventListener('click', () => switchView('list'));
  $('#detFav').addEventListener('click', () => toggleFav(p.code));
  $('#detCheck').addEventListener('click', () => {
    $('#chkTarget').value = p.code;
    switchView('checker');
  });
  $$('#view-detail [data-dtab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.detailTab = b.dataset.dtab;
      renderDetail(j);
    });
  });
  $$('#view-detail [data-wkmode]').forEach((b) => {
    b.addEventListener('click', () => {
      state.wakuMode = b.dataset.wkmode;
      renderDetail(j);
    });
  });
  $$('#view-detail [data-wkmet]').forEach((b) => {
    b.addEventListener('click', () => {
      state.wakuMetric = b.dataset.wkmet;
      renderDetail(j);
    });
  });
  $$('#view-detail [data-deepvenue]').forEach((b) => {
    b.addEventListener('click', () => {
      state.deepVenue = b.dataset.deepvenue;
      renderDetail(j);
    });
  });
  $$('#view-detail [data-deepmode]').forEach((b) => {
    b.addEventListener('click', () => {
      state.deepMode = b.dataset.deepmode;
      renderDetail(j);
    });
  });
  $('#detNoteSave').addEventListener('click', () => {
    const text = $('#detNoteInput').value.trim();
    if (text) {
      state.userData.jockeyNotes[p.code] = { text, updatedAt: new Date().toISOString() };
    } else {
      delete state.userData.jockeyNotes[p.code];
    }
    saveUserData(state.userData);
    toast('マイメモを保存しました');
  });
}

// ===== Checker View =====
function renderChecker() {
  const cond = {
    venue: $('#chkVenue').value,
    surf: $('#chkSurf').value,
    waku: $('#chkWaku').value,
    oddsBin: $('#chkOdds').value,
    baba: $('#chkBaba').value,
    style: $('#chkStyle').value,
    fav1: $('#chkFav1').checked,
  };
  const cat = $('#chkCat').value;
  const targetCode = $('#chkTarget').value;
  const targetItem = state.index.find((x) => x.code === targetCode);

  if (targetItem) {
    const ev = evaluateJockey(targetItem, cond);
    $('#checkerSingle').innerHTML = `
      <div class="card">
        <h3 class="card-title">個別判定：${esc(targetItem.name)}</h3>
        <div class="score-row" data-open="${targetItem.code}">
          <div class="score-badge ${ev.cls}"><span class="sb-rank">${ev.rank}</span><span class="sb-num">${ev.score}点</span></div>
          <div class="sr-body">
            <div class="sr-name">${esc(targetItem.name)} <span class="j-tag">${ev.label}</span></div>
            <div class="sr-reasons">
              ${ev.reasons.map((r) => `<div class="${r.delta >= 4 ? 'sr-reason-pos' : (r.delta <= -4 ? 'sr-reason-neg' : '')}">${r.delta > 0 ? '▲' : r.delta < 0 ? '▼' : '•'} ${esc(r.text)}</div>`).join('')}
            </div>
          </div>
        </div>
      </div>
    `;
    $('#checkerSingle [data-open]')?.addEventListener('click', () => openJockey(targetItem.code));
  } else {
    $('#checkerSingle').innerHTML = '';
  }

  const ranked = rankJockeysForCondition(state.index, cond, { minRides: 80, category: cat, limit: 15 });
  $('#checkerRanking').innerHTML = ranked.map((ev, i) => `
    <div class="score-row" data-open="${ev.item.code}">
      <div class="score-badge ${ev.cls}"><span class="sb-rank">${ev.rank}</span><span class="sb-num">${ev.score}点</span></div>
      <div class="sr-body">
        <div class="sr-name"><span class="j-rank">${i + 1}</span>${esc(ev.item.name)} <span class="j-tag">${esc(ev.item.tozai)}</span></div>
        <div class="sr-reasons">${ev.reasons.slice(0, 2).map((r) => esc(r.text)).join(' / ')}</div>
      </div>
    </div>
  `).join('') || '<div class="empty-msg">条件に一致する十分なサンプルの騎手がいません</div>';

  $$('#checkerRanking [data-open]').forEach((el) => {
    el.addEventListener('click', () => openJockey(el.dataset.open));
  });
}

// ===== Compare View =====
function renderCompare() {
  const codes = [$('#cmp1').value, $('#cmp2').value, $('#cmp3').value].filter(Boolean);
  const items = codes.map((c) => state.index.find((x) => x.code === c)).filter(Boolean);
  if (items.length === 0) {
    $('#compareBody').innerHTML = '<div class="empty-msg">比較したい騎手を選択してください</div>';
    return;
  }

  const row = (label, fn) => `<tr><td>${label}</td>${items.map((it) => `<td>${fn(it)}</td>`).join('')}</tr>`;
  const vRows = state.meta.venues.map((v) =>
    row(`${v.name} 1人気複`, (it) => {
      const a = it.venues[v.code]?.f || [0, 0, 0, 0];
      return a[0] >= 5 ? `${a[2]}% <span class="card-sub">(${a[0]})</span>` : '—';
    })
  ).join('');

  $('#compareBody').innerHTML = statTable(
    ['指標', ...items.map((it) => esc(it.shortName))],
    [
      row('所属 / 26順位', (it) => `${it.tozai} ${it.rank2026 ? it.rank2026 + '位' : '短期'}`),
      row('5年勝利 / 戦数', (it) => `${it.all5y.w} / ${it.all5y.n}`),
      row('5年全体 勝/複/単回', (it) => `${it.all5y.winRate}% / ${it.all5y.plcRate}% / <span class="${roiClass(it.all5y.winRoi)}">${it.all5y.winRoi}%</span>`),
      row('1人気 勝率/複勝', (it) => `<strong>${it.fav1.winRate}%</strong> / ${it.fav1.plcRate}%`),
      row('1人気 単回収/複回収', (it) => `<span class="${roiClass(it.fav1.winRoi)}">${it.fav1.winRoi}%</span> / ${it.fav1.plcRoi}%`),
      row('頭50%ボーダー', (it) => esc(it.fav1Border.win50)),
      row('1.3–1.4倍 勝率', (it) => it.fav1ByOdds['1.3-1.4'][0] ? `${it.fav1ByOdds['1.3-1.4'][1]}% (${it.fav1ByOdds['1.3-1.4'][0]})` : '—'),
      row('1.5–1.6倍 勝率', (it) => it.fav1ByOdds['1.5-1.6'][0] ? `${it.fav1ByOdds['1.5-1.6'][1]}% (${it.fav1ByOdds['1.5-1.6'][0]})` : '—'),
      row('芝 1人気内/外 複勝', (it) => `${it.wakuZone.tf1.inner[0] ? it.wakuZone.tf1.inner[2] + '%' : '—'} / ${it.wakuZone.tf1.outer[0] ? it.wakuZone.tf1.outer[2] + '%' : '—'}`),
      row('ダ 1人気内/外 複勝', (it) => `${it.wakuZone.df1.inner[0] ? it.wakuZone.df1.inner[2] + '%' : '—'} / ${it.wakuZone.df1.outer[0] ? it.wakuZone.df1.outer[2] + '%' : '—'}`),
      vRows,
    ].join('')
  );
}

// ===== Memo View =====
function renderMemo() {
  const favItems = state.userData.favorites
    .map((c) => state.index.find((x) => x.code === c))
    .filter(Boolean);
  $('#memoFavList').innerHTML = favItems.length
    ? favItems.map((it) => `<button type="button" class="chip active" data-open="${it.code}">★ ${esc(it.name)}</button>`).join('')
    : '<span class="small-note">お気に入りはまだありません。図鑑の☆ボタンで追加できます。</span>';
  $$('#memoFavList [data-open]').forEach((b) => b.addEventListener('click', () => openJockey(b.dataset.open)));

  const noteEntries = Object.entries(state.userData.jockeyNotes);
  $('#memoJockeyNotes').innerHTML = noteEntries.length
    ? noteEntries.map(([code, no]) => {
        const it = state.index.find((x) => x.code === code);
        return `<div class="memo-item">
          <div class="memo-head">
            <button type="button" style="font-weight:800;color:var(--accent)" data-open="${code}">${esc(it ? it.name : code)}</button>
            <button type="button" class="btn-danger" style="padding:3px 8px;font-size:11px" data-delnote="${code}">削除</button>
          </div>
          <div class="memo-text">${esc(no.text)}</div>
        </div>`;
      }).join('')
    : '<div class="small-note">騎手詳細画面の下部から、各騎手ごとの買いルールメモを残せます。</div>';
  $$('#memoJockeyNotes [data-open]').forEach((b) => b.addEventListener('click', () => openJockey(b.dataset.open)));
  $$('#memoJockeyNotes [data-delnote]').forEach((b) => b.addEventListener('click', () => {
    delete state.userData.jockeyNotes[b.dataset.delnote];
    saveUserData(state.userData);
    renderMemo();
  }));

  const rmList = state.userData.raceMemos;
  $('#raceMemoList').innerHTML = rmList.length
    ? rmList.map((m) => `<div class="memo-item">
        <div class="memo-head">
          <span>${esc(m.title)}</span>
          <button type="button" class="btn-danger" style="padding:3px 8px;font-size:11px" data-delrm="${m.id}">削除</button>
        </div>
        <div class="memo-meta">${esc(m.date || '')} ${esc(m.venue || '')} / 騎手: ${esc(m.jockeyName || '')}</div>
        <div class="memo-text">${esc(m.memo)}</div>
      </div>`).join('')
    : '<div class="small-note">週末の狙いレースや騎手メモを登録して、Androidと同期できます。</div>';
  $$('#raceMemoList [data-delrm]').forEach((b) => b.addEventListener('click', () => {
    state.userData.raceMemos = state.userData.raceMemos.filter((x) => x.id !== b.dataset.delrm);
    saveUserData(state.userData);
    renderMemo();
  }));
}

// ===== Sync View =====
function renderSync() {
  const url = location.href.split('#')[0];
  $('#qrBox').innerHTML = renderQrSvg(url, { pixelSize: 196, margin: 3 });
  $('#qrUrl').textContent = url;
  $('#gistToken').value = state.gistCfg.token || '';
  $('#gistId').value = state.gistCfg.gistId || '';
  $('#gistStatus').textContent = state.gistCfg.lastSyncAt
    ? `最終同期: ${new Date(state.gistCfg.lastSyncAt).toLocaleString('ja-JP')}`
    : '未設定（設定しなくても下の同期コード/JSONで転送可能です）';
  $('#installPwaBtn').style.display = state.deferredInstallPrompt ? 'inline-flex' : 'none';
}

function populateSelects() {
  const opts = state.index
    .map((it) => `<option value="${it.code}">${esc(it.name)} (${it.tozai}${it.rank2026 ? ' ' + it.rank2026 + '位' : ''})</option>`)
    .join('');
  $('#chkTarget').innerHTML = `<option value="">（選択すると個別スコア表示）</option>${opts}`;
  $('#chkTarget').value = '05339';
  $('#rmJockey').innerHTML = opts;
  $('#rmJockey').value = '05339';
  $('#cmp1').innerHTML = opts;
  $('#cmp2').innerHTML = opts;
  $('#cmp3').innerHTML = `<option value="">— なし —</option>${opts}`;
  $('#cmp1').value = '05339';
  $('#cmp2').value = state.index.some((x) => x.code === '01088') ? '01088' : (state.index[1]?.code || '');
  $('#cmp3').value = state.index.some((x) => x.code === '05386') ? '05386' : (state.index[2]?.code || '');
}

function wireEvents() {
  $$('[data-nav]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.nav)));

  $('#searchInput').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderList();
  });
  $('#sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderList();
  });
  $$('#filterChips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      $$('#filterChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderList();
    });
  });

  ['#chkVenue', '#chkSurf', '#chkWaku', '#chkOdds', '#chkBaba', '#chkStyle', '#chkCat', '#chkTarget', '#chkFav1'].forEach((id) => {
    $(id).addEventListener('change', renderChecker);
  });
  ['#cmp1', '#cmp2', '#cmp3'].forEach((id) => $(id).addEventListener('change', renderCompare));
  $$('[data-preset]').forEach((b) => {
    b.addEventListener('click', () => {
      const [c1, c2, c3] = b.dataset.preset.split(',');
      if (state.index.some((x) => x.code === c1)) $('#cmp1').value = c1;
      if (state.index.some((x) => x.code === c2)) $('#cmp2').value = c2;
      if (state.index.some((x) => x.code === c3)) $('#cmp3').value = c3;
      renderCompare();
    });
  });

  // Race memo add
  $('#rmDate').value = new Date().toISOString().slice(0, 10);
  $('#rmAddBtn').addEventListener('click', () => {
    const title = $('#rmTitle').value.trim();
    const memo = $('#rmMemo').value.trim();
    if (!title) { toast('レース名を入力してください'); return; }
    const jCode = $('#rmJockey').value;
    const jItem = state.index.find((x) => x.code === jCode);
    state.userData.raceMemos.unshift({
      id: 'rm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      date: $('#rmDate').value,
      venue: $('#rmVenue').value,
      title,
      jockeyCode: jCode,
      jockeyName: jItem ? jItem.name : '',
      memo,
      createdAt: new Date().toISOString(),
    });
    saveUserData(state.userData);
    $('#rmTitle').value = '';
    $('#rmMemo').value = '';
    renderMemo();
    toast('注目レースメモを保存しました');
  });

  // Sync & PWA actions
  $('#copyUrlBtn').addEventListener('click', async () => {
    const url = location.href.split('#')[0];
    try {
      await navigator.clipboard.writeText(url);
      toast('URLをコピーしました');
    } catch {
      toast('コピーに失敗しました');
    }
  });
  $('#installPwaBtn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const res = await state.deferredInstallPrompt.userChoice;
    if (res.outcome === 'accepted') toast('ホーム画面に追加しました！');
    state.deferredInstallPrompt = null;
    $('#installPwaBtn').style.display = 'none';
  });

  $('#precacheBtn').addEventListener('click', async () => {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
      toast('Service Worker準備中です。1度再読み込みしてお試しください。');
      return;
    }
    const urls = state.index.map((x) => `./data/jockeys/${x.code}.json`);
    const btn = $('#precacheBtn');
    btn.disabled = true;
    $('#precacheStatus').textContent = `ダウンロード中... 0 / ${urls.length}`;
    const mc = new MessageChannel();
    mc.port1.onmessage = (ev) => {
      const { type, done, total, failed } = ev.data;
      const pct = Math.round((done / total) * 100);
      $('#precacheBar').style.width = `${pct}%`;
      if (type === 'PROGRESS') {
        $('#precacheStatus').textContent = `ダウンロード中... ${done} / ${total} (${pct}%)`;
      } else if (type === 'DONE') {
        btn.disabled = false;
        $('#precacheStatus').textContent = failed
          ? `完了（${done - failed}/${total}件保存・失敗${failed}件）`
          : `完了！全${total}名のデータを端末にオフライン保存しました。`;
        toast('全騎手のオフライン保存が完了しました！');
      }
    };
    navigator.serviceWorker.controller.postMessage({ type: 'PRECACHE_ALL_JOCKEYS', urls }, [mc.port2]);
  });

  $('#gistSaveCfgBtn').addEventListener('click', () => {
    state.gistCfg = saveGistConfig({
      ...state.gistCfg,
      token: $('#gistToken').value.trim(),
      gistId: $('#gistId').value.trim(),
    });
    toast('Gist設定を端末内に保存しました');
  });
  $('#gistPushBtn').addEventListener('click', async () => {
    try {
      state.gistCfg = saveGistConfig({
        ...state.gistCfg,
        token: $('#gistToken').value.trim(),
        gistId: $('#gistId').value.trim(),
      });
      $('#gistStatus').textContent = '送信中...';
      const res = await pushToGist(state.userData, state.gistCfg);
      state.gistCfg = res.cfg;
      $('#gistId').value = res.gistId;
      $('#gistStatus').textContent = `送信完了！Gist ID: ${res.gistId}（Androidにも同じIDを入れてPull）`;
      toast('クラウドへ送信しました');
    } catch (e) {
      $('#gistStatus').textContent = `エラー: ${e.message}`;
      toast('送信エラーが発生しました');
    }
  });
  $('#gistPullBtn').addEventListener('click', async () => {
    try {
      state.gistCfg = saveGistConfig({
        ...state.gistCfg,
        token: $('#gistToken').value.trim(),
        gistId: $('#gistId').value.trim(),
      });
      $('#gistStatus').textContent = '取得中...';
      const { remote, cfg } = await pullFromGist(state.gistCfg);
      state.gistCfg = cfg;
      state.userData = mergeUserData(state.userData, remote);
      renderList();
      renderMemo();
      $('#gistStatus').textContent = `同期・結合完了！最終同期: ${new Date(cfg.lastSyncAt).toLocaleString('ja-JP')}`;
      toast('クラウドから取得・結合しました');
    } catch (e) {
      $('#gistStatus').textContent = `エラー: ${e.message}`;
      toast('取得エラーが発生しました');
    }
  });
  $('#gistClearBtn').addEventListener('click', () => {
    clearGistConfig();
    state.gistCfg = { token: '', gistId: '', lastSyncAt: '' };
    renderSync();
    toast('Gist設定を消去しました');
  });

  $('#codeExportBtn').addEventListener('click', async () => {
    const code = exportSyncCode(state.userData);
    $('#syncCodeBox').value = code;
    try { await navigator.clipboard.writeText(code); toast('同期コードをコピーしました'); }
    catch { toast('同期コードを生成しました（長押しコピー可）'); }
  });
  $('#codeImportBtn').addEventListener('click', () => {
    try {
      const remote = importSyncCode($('#syncCodeBox').value);
      state.userData = mergeUserData(state.userData, remote);
      renderList();
      renderMemo();
      toast('同期コードから復元・結合しました！');
    } catch (e) {
      toast(e.message);
    }
  });
  $('#jsonExportBtn').addEventListener('click', () => downloadUserJson(state.userData));
  $('#jsonImportInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const remote = JSON.parse(await file.text());
      state.userData = mergeUserData(state.userData, remote);
      renderList();
      renderMemo();
      toast('JSONから復元・結合しました！');
    } catch {
      toast('JSONの読み込みに失敗しました');
    }
    e.target.value = '';
  });

  // PWA install prompt & offline badge
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (state.view === 'sync') $('#installPwaBtn').style.display = 'inline-flex';
  });
  const updateOnline = () => $('#offlineBadge').classList.toggle('show', !navigator.onLine);
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();

  // Hash routing
  window.addEventListener('hashchange', applyHashRoute);
}

function applyHashRoute() {
  const h = location.hash.replace(/^#/, '');
  if (h.startsWith('jockey/')) {
    const code = h.slice(7);
    if (state.index.some((x) => x.code === code)) openJockey(code);
  } else if (['list', 'checker', 'compare', 'memo', 'sync'].includes(h)) {
    switchView(h, { pushHash: false });
  }
}

async function init() {
  initTheme();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  try {
    const [metaRes, idxRes] = await Promise.all([
      fetch('./data/meta.json'),
      fetch('./data/jockeys_index.json'),
    ]);
    state.meta = await metaRes.json();
    state.index = await idxRes.json();
  } catch (err) {
    $('#jockeyGrid').innerHTML = `<div class="card empty-msg">データ読み込みエラー: ${esc(err.message)}</div>`;
    return;
  }

  populateSelects();
  renderFeaturedAndMeta();
  renderList();
  wireEvents();
  applyHashRoute();
}

init();
