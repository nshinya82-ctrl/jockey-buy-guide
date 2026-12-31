# -*- coding: utf-8 -*-
"""生成済み JSON データの品質・整合性・公式数値一致検証スクリプト"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "docs" / "data"
JOCKEY_DIR = DATA_DIR / "jockeys"


def check_bad_values(obj: object, path: str = "") -> list[str]:
    errs: list[str] = []
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            errs.append(f"Invalid float {obj} at {path}")
    elif isinstance(obj, str):
        if "\ufffd" in obj:
            errs.append(f"Replacement char U+FFFD at {path}: {obj!r}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            errs.extend(check_bad_values(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            errs.extend(check_bad_values(v, f"{path}[{i}]"))
    return errs


def main() -> None:
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    index = json.loads((DATA_DIR / "jockeys_index.json").read_text(encoding="utf-8"))

    print(f"Period: {meta['period']} | Updated: {meta['updatedAt']}")
    print(f"Total races: {meta['totalRaces']} | entries: {meta['totalEntries']}")
    print(f"JRA active: {meta['jraActiveCount']} | foreign: {meta['foreignCount']} | total: {meta['totalJockeys']}")

    # 1. 件数一致
    assert meta["jraActiveCount"] == 124, f"Expected 124 active JRA jockeys, got {meta['jraActiveCount']}"
    assert len(index) == meta["totalJockeys"], "Index count mismatch"

    # 2. 全騎手ファイル存在 & NaN/文字化け検査
    bad_all: list[str] = []
    bad_all.extend(check_bad_values(meta, "meta"))
    bad_all.extend(check_bad_values(index, "index"))

    total_bytes = (DATA_DIR / "meta.json").stat().st_size + (DATA_DIR / "jockeys_index.json").stat().st_size
    for item in index:
        fp = JOCKEY_DIR / f"{item['code']}.json"
        assert fp.exists(), f"Missing jockey JSON: {fp}"
        total_bytes += fp.stat().st_size
        data = json.loads(fp.read_text(encoding="utf-8"))
        bad_all.extend(check_bad_values(data, f"jockey:{item['code']}"))

    if bad_all:
        print(f"FOUND {len(bad_all)} ERRORS:")
        for e in bad_all[:20]:
            print(" ", e)
        sys.exit(1)

    # 3. ルメール2026年公式成績 & 5年1番人気オッズ検証
    lem = json.loads((JOCKEY_DIR / "05339.json").read_text(encoding="utf-8"))
    y26a = lem["summary"]["y2026All"]
    print(f"Lemaire 2026All: {y26a['w']}-{y26a['q']-y26a['w']}-{y26a['p']-y26a['q']} / {y26a['n']} (win={y26a['winRate']}%)")
    assert (y26a["w"], y26a["q"] - y26a["w"], y26a["p"] - y26a["q"], y26a["n"]) == (176, 103, 84, 617), (
        f"Lemaire 2026 mismatch: {y26a}"
    )

    f1 = lem["summary"]["fav1_5y"]
    o13 = lem["fav1ByOdds"]["1.3-1.4"]
    o15 = lem["fav1ByOdds"]["1.5-1.6"]
    print(f"Lemaire 5y fav1: n={f1['n']} win={f1['winRate']}% plc={f1['plcRate']}% wROI={f1['winRoi']}% pROI={f1['plcRoi']}%")
    print(f"Lemaire 1.3-1.4: n={o13['n']} win={o13['winRate']}% wROI={o13['winRoi']}%")
    print(f"Lemaire 1.5-1.6: n={o15['n']} win={o15['winRate']}% wROI={o15['winRoi']}%")
    assert abs(f1["n"] - 1414) <= 2, f"Expected ~1414 fav1 rides, got {f1['n']}"
    assert o13["winRate"] >= 74.0 and o13["winRoi"] >= 100.0, f"Unexpected 1.3-1.4 stats: {o13}"
    assert o15["winRate"] <= 52.0, f"Unexpected 1.5-1.6 stats: {o15}"

    # 4. サイズ確認
    mb = total_bytes / (1024 * 1024)
    print(f"Total JSON size: {mb:.2f} MB ({len(index) + 2} files)")
    assert mb < 15.0, f"Data size too large: {mb:.2f} MB"

    # 5. DeepDive確認（美浦TOP10・栗東TOP10＋指名追加＋外国人全員＝計52名）
    assert "deepDive" in meta, "Missing meta.deepDive"
    miho_top10 = meta["deepDive"]["mihoTop10"]
    ritto_top10 = meta["deepDive"]["rittoTop10"]
    extra_codes = meta["deepDive"].get("extra", [])
    foreign_codes = meta["deepDive"].get("foreign", [])
    assert len(miho_top10) == 10 and len(ritto_top10) == 10, f"Expected 10/10, got {len(miho_top10)}/{len(ritto_top10)}"
    deep_all = set(miho_top10) | set(ritto_top10) | set(extra_codes) | set(foreign_codes)
    assert len(deep_all) == meta["deepDive"]["total"] == 52, f"Expected 52 unique deepDive jockeys, got {len(deep_all)}"

    idx_deep = [x["code"] for x in index if x.get("hasDeepDive")]
    assert set(idx_deep) == deep_all, "jockeys_index hasDeepDive mismatch"

    for dc in sorted(deep_all):
        dj = json.loads((JOCKEY_DIR / f"{dc}.json").read_text(encoding="utf-8"))
        assert "deepDive" in dj, f"Missing deepDive in {dc}.json"
        dd = dj["deepDive"]
        assert "None" not in dd.get("title", ""), f"Bad title with None in {dc}: {dd.get('title')}"
        assert 1 <= len(dd["venueSurfWaku"]) <= 6, f"Expected 1..6 venues for {dc}, got {len(dd['venueSurfWaku'])}"
        assert len(dd["breederTrainer"]) >= 1, f"Empty breederTrainer for {dc}"
        assert len(dd["quickSummary"]) >= 1, f"Empty quickSummary for {dc}"
        assert dd.get("oddsInsight"), f"Empty oddsInsight for {dc}"
        for g in ("重賞(G1)", "重賞(G2)", "重賞(G3)"):
            assert g in dd["gradedBreakdown"], f"Missing {g} in {dc}"

    print(f"DeepDive {len(deep_all)} jockeys OK! Foreign={len(foreign_codes)} (incl Lemaire & M.Demuro), Extra={extra_codes}")
    print("Lemaire fineOdds:", {k: (v["n"], v["winRate"], v["winRoi"]) for k, v in lem["deepDive"]["oddsFine"].items()})
    print("Lemaire NF x Trainers TOP5:", [(t["name"], t["n"], t["w"], t["winRate"], t["winRoi"]) for t in lem["deepDive"]["northernByTrainer"][:5]])
    print("ALL CHECKS PASSED!")


if __name__ == "__main__":
    main()
