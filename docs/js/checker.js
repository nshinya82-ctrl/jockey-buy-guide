/**
 * レース条件から騎手の「買い度スコア(0-100 / SS〜危険D)」と根拠リストを算出する診断エンジン
 * jockeys_index.json の軽量サマリーだけで全152名を瞬時に評価できる。
 */

function wakuToZone(waku) {
  const w = Number(waku);
  if (w <= 2) return 'inner';
  if (w <= 5) return 'mid';
  return 'outer';
}

function zoneLabel(z) {
  return z === 'inner' ? '内(1-2)' : z === 'mid' ? '中(3-5)' : '外(6-8)';
}

function rankFromScore(score) {
  if (score >= 82) return { rank: 'SS', cls: 'rank-ss', label: '鉄板買い' };
  if (score >= 70) return { rank: 'S', cls: 'rank-s', label: '強力買い' };
  if (score >= 58) return { rank: 'A', cls: 'rank-a', label: '買い優勢' };
  if (score >= 46) return { rank: 'B', cls: 'rank-b', label: '平均〜やや買い' };
  if (score >= 34) return { rank: 'C', cls: 'rank-c', label: '様子見・紐' };
  return { rank: 'D', cls: 'rank-d', label: '危険・割引' };
}

/**
 * @param {object} item jockeys_index.json の1騎手レコード
 * @param {object} cond { venue, surf('T'|'D'), waku(''|'1'..'8'), fav1(bool), oddsBin(''|'1.0-1.2'...), baba('good'|'bad'), style(''|'逃げ'...) }
 */
export function evaluateJockey(item, cond) {
  let score = 50;
  const reasons = [];
  const isTurf = cond.surf === 'T';
  const surfLabel = isTurf ? '芝' : 'ダート';

  // 1. ベース実力（1番人気 or 全体）
  const base = cond.fav1 ? item.fav1 : (isTurf ? item.turf : item.dirt);
  if (base.n >= 20) {
    const wrRef = cond.fav1 ? 33.0 : 9.0;
    const prRef = cond.fav1 ? 64.0 : 24.0;
    const delta = Math.max(-14, Math.min(18, (base.winRate - wrRef) * 0.7 + (base.plcRate - prRef) * 0.25));
    score += delta;
    const sign = delta >= 0 ? '+' : '';
    reasons.push({
      delta: Math.round(delta),
      text: `${cond.fav1 ? '1番人気' : surfLabel}ベース実績: ${base.n}戦 勝率${base.winRate}% / 複勝${base.plcRate}% (${sign}${Math.round(delta)})`,
    });
  } else {
    reasons.push({ delta: 0, text: `ベース母数が少なめ (${base.n}戦)` });
  }

  // 2. 競馬場 × 芝/ダート
  if (cond.venue && item.venues && item.venues[cond.venue]) {
    const v = item.venues[cond.venue];
    const [vn, vwr, vpr, vroi] = isTurf ? v.t : v.d;
    const [fn, fwr, fpr, froi] = v.f;
    const useArr = (cond.fav1 && fn >= 15) ? [fn, fwr, fpr, froi, '1番人気'] : [vn, vwr, vpr, vroi, '全体'];
    const [n, wr, pr, roi, tag] = useArr;
    if (n >= 12) {
      const refWr = tag === '1番人気' ? item.fav1.winRate : (isTurf ? item.turf.winRate : item.dirt.winRate);
      const refPr = tag === '1番人気' ? item.fav1.plcRate : (isTurf ? item.turf.plcRate : item.dirt.plcRate);
      let d = (wr - refWr) * 0.55 + (pr - refPr) * 0.35 + (roi - 80) * 0.14;
      d = Math.max(-18, Math.min(18, d));
      score += d;
      reasons.push({
        delta: Math.round(d),
        text: `当場${surfLabel}(${tag}): ${n}戦 勝率${wr}% / 複勝${pr}% / 単回収${roi}%`,
      });
    } else {
      reasons.push({ delta: 0, text: `当場${surfLabel}は騎乗少なめ (${n}戦)` });
    }
  }

  // 3. 枠ゾーン × 芝/ダート
  if (cond.waku) {
    const z = wakuToZone(cond.waku);
    const key = cond.fav1 ? (isTurf ? 'tf1' : 'df1') : (isTurf ? 't' : 'd');
    let arr = item.wakuZone?.[key]?.[z];
    let tag = cond.fav1 ? '1人気' : '全体';
    if (!arr || arr[0] < 12) {
      arr = item.wakuZone?.[isTurf ? 't' : 'd']?.[z];
      tag = '全体';
    }
    if (arr && arr[0] >= 12) {
      const [n, wr, pr, roi] = arr;
      const refPr = tag === '1人気' ? item.fav1.plcRate : (isTurf ? item.turf.plcRate : item.dirt.plcRate);
      let d = (pr - refPr) * 0.65 + (roi - 80) * 0.15;
      d = Math.max(-18, Math.min(16, d));
      score += d;
      reasons.push({
        delta: Math.round(d),
        text: `${surfLabel}${zoneLabel(z)}枠(${tag}): ${n}戦 勝率${wr}% / 複勝${pr}% / 単回収${roi}%`,
      });
    }
  }

  // 4. 1番人気オッズ帯
  if (cond.fav1 && cond.oddsBin && item.fav1ByOdds?.[cond.oddsBin]) {
    const [n, wr, pr, roi] = item.fav1ByOdds[cond.oddsBin];
    if (n >= 5) {
      let d = (wr - 35) * 0.35 + (roi - 80) * 0.32;
      if (roi >= 100 && wr >= 60) d += 6;
      d = Math.max(-18, Math.min(22, d));
      score += d;
      reasons.push({
        delta: Math.round(d),
        text: `1人気×${cond.oddsBin}倍: ${n}戦 勝率${wr}% / 複勝${pr}% / 単回収${roi}%`,
      });
    }
  }

  // 5. 馬場（芝道悪）
  if (isTurf && cond.baba === 'bad' && item.babaBadTurf) {
    const [n, wr, pr, roi] = item.babaBadTurf;
    if (n >= 10) {
      const d = Math.max(-12, Math.min(14, (pr - item.turf.plcRate) * 0.6 + (roi - 80) * 0.16));
      score += d;
      reasons.push({
        delta: Math.round(d),
        text: `芝の道悪(重・不良): ${n}戦 勝率${wr}% / 複勝${pr}% / 単回収${roi}%`,
      });
    }
  }

  // 6. 脚質（1番人気時）
  if (cond.fav1 && cond.style && item.styleFav1?.[cond.style]) {
    const [n, wr, pr, roi] = item.styleFav1[cond.style];
    if (n >= 8) {
      const d = Math.max(-18, Math.min(16, (pr - item.fav1.plcRate) * 0.55 + (roi - 80) * 0.15));
      score += d;
      reasons.push({
        delta: Math.round(d),
        text: `1人気×${cond.style}: ${n}戦 勝率${wr}% / 複勝${pr}% / 単回収${roi}%`,
      });
    }
  }

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));
  const rankInfo = rankFromScore(finalScore);
  return {
    item,
    score: finalScore,
    ...rankInfo,
    reasons: reasons.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)),
  };
}

export function rankJockeysForCondition(indexItems, cond, { minRides = 100, category = 'all', limit = 20 } = {}) {
  return indexItems
    .filter((it) => {
      if (category !== 'all' && it.category !== category) return false;
      if (it.all5y.n < minRides) return false;
      if (cond.venue && it.venues?.[cond.venue]) {
        const vn = cond.surf === 'T' ? it.venues[cond.venue].t[0] : it.venues[cond.venue].d[0];
        if (vn < 10) return false;
      }
      return true;
    })
    .map((it) => evaluateJockey(it, cond))
    .sort((a, b) => b.score - a.score || b.item.all5y.winRate - a.item.all5y.winRate)
    .slice(0, limit);
}
