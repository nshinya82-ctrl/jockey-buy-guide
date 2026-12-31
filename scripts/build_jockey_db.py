# -*- coding: utf-8 -*-
"""
JRA全騎手 買い条件データベース構築スクリプト (2022-2026年 C:\\TFJV 実測データ)

入力:
  - C:\\TFJV\\TFJ_KISI.DAT (KS 騎手マスタ)
  - C:\\TFJV\\SE_DATA\\{2022..2026}\\SR*.DAT (RA レース詳細)
  - C:\\TFJV\\SE_DATA\\{2022..2026}\\SU*.DAT (SE 馬毎レース情報)
  - C:\\TFJV\\SE_DATA\\{2022..2026}\\SH*.DAT (HR 払戻情報)
  - C:\\TFJV\\UM_DATA\\{2011..2025}\\UM*.DAT (UM 競走馬マスタ)

出力:
  - docs/data/meta.json
  - docs/data/jockeys_index.json
  - docs/data/jockeys/{code}.json
"""

from __future__ import annotations

import glob
import json
import math
import os
import re
import time
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

TFJV_ROOT = Path(r"C:\TFJV")
BASE_DIR = Path(__file__).resolve().parent.parent
DATA_OUT = BASE_DIR / "docs" / "data"
JOCKEY_OUT = DATA_OUT / "jockeys"

YEARS = list(range(2022, 2027))
UM_YEARS = list(range(2011, 2026))
LEMAIRE_CODE = "05339"
MDEMURO_CODE = "05212"
EXTRA_DEEP_CODES = ["01216", "01208", "01213", MDEMURO_CODE]  # 吉村誠之助・田口貫太・高杉吏麒・M.デムーロ
PICKED_DISPLAY_CODES = ["01216", "01208", "01160", "01213"]  # 吉村・田口・荻野極・高杉
MIN_FOREIGN_RIDES = 30

JYO_NAMES = {
    "01": "札幌",
    "02": "函館",
    "03": "福島",
    "04": "新潟",
    "05": "東京",
    "06": "中山",
    "07": "中京",
    "08": "京都",
    "09": "阪神",
    "10": "小倉",
}
JYO_CODES = [f"{i:02d}" for i in range(1, 11)]

BABA_MAP = {"1": "良", "2": "稍重", "3": "重", "4": "不良"}
KYAKU_MAP = {"1": "逃げ", "2": "先行", "3": "差し", "4": "追込"}

FAV1_ODDS_BINS = ["1.0-1.2", "1.3-1.4", "1.5-1.6", "1.7-1.9", "2.0-2.4", "2.5-2.9", "3.0+"]
ALL_ODDS_BINS = ["1.0-1.4", "1.5-1.9", "2.0-2.9", "3.0-4.9", "5.0-9.9", "10.0-19.9", "20.0-49.9", "50.0+"]
POP_BINS = ["1人気", "2人気", "3人気", "4-5人気", "6-9人気", "10人気〜"]
TURF_DIST_BINS = ["〜1400", "1401-1700", "1701-2200", "2201〜"]
DIRT_DIST_BINS = ["〜1300", "1301-1600", "1601〜"]
CLASS_BINS = ["新馬", "未勝利", "1勝", "2勝", "3勝", "OP・L", "重賞(G3)", "重賞(G2)", "重賞(G1)"]
WAKU_ZONES = [("inner", "内(1-2)"), ("mid", "中(3-5)"), ("outer", "外(6-8)")]
FINE_ODDS_BINS = [
    "1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9",
    "2.0-2.1", "2.2-2.4", "2.5-2.9", "3.0+",
]
DEEP_VENUES = ["05", "06", "08", "09", "04", "01"]  # 東京・中山・京都・阪神・新潟・札幌
ZONE3_DEFS = [("inner", "内(1-3)", {"1", "2", "3"}), ("mid", "中(4-6)", {"4", "5", "6"}), ("outer", "外(7-8)", {"7", "8"})]


def decode_sjis(b: bytes, start: int, end: int) -> str:
    return b[start:end].decode("cp932", errors="replace").replace("\u3000", " ").strip()


def normalize_name(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def new_stat() -> list[int]:
    # [n, win, q(<=2), p(<=3), win_pay_sum, plc_pay_sum]
    return [0, 0, 0, 0, 0, 0]


def add_stat(st: list[int], chaku: int, wp: int, pp: int) -> None:
    st[0] += 1
    if chaku == 1:
        st[1] += 1
    if 1 <= chaku <= 2:
        st[2] += 1
    if 1 <= chaku <= 3:
        st[3] += 1
    st[4] += wp
    st[5] += pp


def fmt_stat(st: list[int] | None, low_threshold: int = 10) -> dict[str, Any]:
    if not st or st[0] == 0:
        return {
            "n": 0, "w": 0, "q": 0, "p": 0,
            "winRate": 0.0, "quaRate": 0.0, "plcRate": 0.0,
            "winRoi": 0.0, "plcRoi": 0.0, "lowSample": True,
        }
    n, w, q, p, wp, pp = st
    return {
        "n": n,
        "w": w,
        "q": q,
        "p": p,
        "winRate": round(w / n * 100.0, 1),
        "quaRate": round(q / n * 100.0, 1),
        "plcRate": round(p / n * 100.0, 1),
        "winRoi": round(wp / n, 1),
        "plcRoi": round(pp / n, 1),
        "lowSample": n < low_threshold,
    }


def fav1_odds_bin(o: float) -> str:
    if o <= 1.2:
        return "1.0-1.2"
    if o <= 1.4:
        return "1.3-1.4"
    if o <= 1.6:
        return "1.5-1.6"
    if o <= 1.9:
        return "1.7-1.9"
    if o <= 2.4:
        return "2.0-2.4"
    if o <= 2.9:
        return "2.5-2.9"
    return "3.0+"


def all_odds_bin(o: float) -> str:
    if o <= 1.4:
        return "1.0-1.4"
    if o <= 1.9:
        return "1.5-1.9"
    if o <= 2.9:
        return "2.0-2.9"
    if o <= 4.9:
        return "3.0-4.9"
    if o <= 9.9:
        return "5.0-9.9"
    if o <= 19.9:
        return "10.0-19.9"
    if o <= 49.9:
        return "20.0-49.9"
    return "50.0+"


def fine_odds_bin(o: float) -> str:
    if o < 1.95:
        idx = max(10, min(19, int(round(o * 10))))
        return f"{idx / 10:.1f}"
    if o <= 2.1:
        return "2.0-2.1"
    if o <= 2.4:
        return "2.2-2.4"
    if o <= 2.9:
        return "2.5-2.9"
    return "3.0+"


def pop_bin(ninki: int) -> str:
    if ninki == 1:
        return "1人気"
    if ninki == 2:
        return "2人気"
    if ninki == 3:
        return "3人気"
    if ninki in (4, 5):
        return "4-5人気"
    if 6 <= ninki <= 9:
        return "6-9人気"
    return "10人気〜"


def dist_bin(surf: str, dist: int) -> str:
    if surf == "T":
        if dist <= 1400:
            return "〜1400"
        if dist <= 1700:
            return "1401-1700"
        if dist <= 2200:
            return "1701-2200"
        return "2201〜"
    if dist <= 1300:
        return "〜1300"
    if dist <= 1600:
        return "1301-1600"
    return "1601〜"


def waku_zone2(waku: str) -> str:
    if waku in ("1", "2"):
        return "inner"
    if waku in ("3", "4", "5"):
        return "mid"
    return "outer"


def waku_zone3(waku: str) -> str:
    if waku in ("1", "2", "3"):
        return "inner"
    if waku in ("4", "5", "6"):
        return "mid"
    return "outer"


def classify_race(grade: str, slots: list[str]) -> str:
    if grade == "A":
        return "重賞(G1)"
    if grade == "B":
        return "重賞(G2)"
    if grade == "C":
        return "重賞(G3)"
    if grade == "L":
        return "OP・L"
    jc = next((s for s in reversed(slots) if s not in ("000", "   ", "")), "000")
    if jc == "701":
        return "新馬"
    if jc == "703":
        return "未勝利"
    if jc == "005":
        return "1勝"
    if jc == "010":
        return "2勝"
    if jc == "016":
        return "3勝"
    if jc == "999":
        return "OP・L"
    return "OP・L"


def to_hiragana(text: str) -> str:
    """全角カタカナ/半角カタカナをひらがなへ簡易変換（検索補助用）"""
    import unicodedata
    s = unicodedata.normalize("NFKC", text)
    out = []
    for ch in s:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(ch)
    return "".join(out).lower().replace(" ", "").replace("　", "").replace(".", "").replace("・", "")


def load_jockey_master() -> dict[str, dict[str, Any]]:
    path = TFJV_ROOT / "TFJ_KISI.DAT"
    master: dict[str, dict[str, Any]] = {}
    with path.open("rb") as f:
        for line in f:
            if len(line) < 270 or line[:2] != b"KS":
                continue
            code = decode_sjis(line, 11, 16)
            if not code:
                continue
            del_k = decode_sjis(line, 16, 17)
            menkyo = decode_sjis(line, 17, 25)
            birth = decode_sjis(line, 33, 41)
            name = normalize_name(decode_sjis(line, 41, 75))
            kana = normalize_name(decode_sjis(line, 109, 139))
            short_name = normalize_name(decode_sjis(line, 139, 147)) or name.replace(" ", "")
            eng_name = normalize_name(decode_sjis(line, 147, 227))
            sex = decode_sjis(line, 227, 228)
            sikaku = decode_sjis(line, 228, 229)
            minarai = decode_sjis(line, 229, 230)
            tozai = decode_sjis(line, 230, 231)
            trainer_cd = decode_sjis(line, 251, 256)
            trainer_name = normalize_name(decode_sjis(line, 256, 264))
            master[code] = {
                "code": code,
                "delKubun": del_k,
                "menkyoYear": int(menkyo[:4]) if len(menkyo) >= 4 and menkyo[:4].isdigit() else None,
                "birthYear": int(birth[:4]) if len(birth) >= 4 and birth[:4].isdigit() else None,
                "name": name,
                "kana": kana,
                "shortName": short_name,
                "engName": eng_name,
                "sex": sex,
                "sikakuCd": sikaku,
                "minaraiCd": minarai,
                "tozaiCd": tozai,
                "trainerCd": trainer_cd,
                "trainerName": trainer_name,
            }
    return master


def load_um_master(needed_ketto: set[str]) -> dict[str, tuple[str, str, str]]:
    """必要な血統登録番号のみUMマスタから(父名, 母父名, 生産者名)を読み込む"""
    um_map: dict[str, tuple[str, str, str]] = {}
    for yr in UM_YEARS:
        um_dir = TFJV_ROOT / "UM_DATA" / str(yr)
        if not um_dir.exists():
            continue
        for fp in sorted(um_dir.glob("UM*.DAT")):
            with fp.open("rb") as f:
                for line in f:
                    if len(line) < 962 or line[:2] != b"UM":
                        continue
                    kn = line[11:21].decode("ascii", errors="ignore")
                    if kn not in needed_ketto:
                        continue
                    sire = normalize_name(decode_sjis(line, 214, 250))
                    bms = normalize_name(decode_sjis(line, 398, 434))
                    breeder = normalize_name(decode_sjis(line, 890, 962))
                    um_map[kn] = (sire, bms, breeder)
    return um_map


def load_races_and_payouts() -> tuple[dict[str, tuple], dict[tuple[str, str], int], dict[tuple[str, str], int]]:
    races: dict[str, tuple] = {}
    race_md: dict[str, str] = {}
    for yr in YEARS:
        yr_dir = TFJV_ROOT / "SE_DATA" / str(yr)
        for fp in sorted(yr_dir.glob("SR*.DAT")):
            with fp.open("rb") as f:
                for line in f:
                    if len(line) < 900 or line[:2] != b"RA" or line[2:3] != b"7":
                        continue
                    md = line[3:11].decode("ascii", errors="ignore")
                    rk = line[11:27].decode("ascii", errors="ignore")
                    if rk in race_md and md < race_md[rk]:
                        continue
                    tc_s = line[705:707].decode("ascii", errors="ignore")
                    if not tc_s.isdigit():
                        continue
                    tc = int(tc_s)
                    if 10 <= tc <= 22:
                        surf = "T"
                    elif 23 <= tc <= 29:
                        surf = "D"
                    elif 51 <= tc <= 59:
                        surf = "J"  # 障害
                    else:
                        continue
                    year_s = line[11:15].decode("ascii", errors="ignore")
                    month_s = line[15:17].decode("ascii", errors="ignore")
                    date_s = line[11:19].decode("ascii", errors="ignore")
                    jyo = line[19:21].decode("ascii", errors="ignore")
                    dist_s = line[697:701].decode("ascii", errors="ignore")
                    dist = int(dist_s) if dist_s.isdigit() else 0
                    grade = line[614:615].decode("ascii", errors="ignore")
                    slots = [line[616 + i * 3:619 + i * 3].decode("ascii", errors="ignore") for i in range(5)]
                    rclass = classify_race(grade, slots) if surf != "J" else "障害"
                    baba_cd = line[888:889].decode("ascii", errors="ignore") if surf == "T" else line[889:890].decode("ascii", errors="ignore")
                    if surf == "J":
                        baba_cd = line[888:889].decode("ascii", errors="ignore")
                    baba = BABA_MAP.get(baba_cd, "")
                    races[rk] = (year_s, month_s, date_s, jyo, surf, dist, grade, rclass, baba)
                    race_md[rk] = md

    win_pay: dict[tuple[str, str], int] = {}
    plc_pay: dict[tuple[str, str], int] = {}
    hr_md: dict[str, str] = {}
    for yr in YEARS:
        yr_dir = TFJV_ROOT / "SE_DATA" / str(yr)
        for fp in sorted(yr_dir.glob("SH*.DAT")):
            with fp.open("rb") as f:
                for line in f:
                    if len(line) < 206 or line[:2] != b"HR":
                        continue
                    md = line[3:11].decode("ascii", errors="ignore")
                    rk = line[11:27].decode("ascii", errors="ignore")
                    if rk not in races:
                        continue
                    if rk in hr_md and md < hr_md[rk]:
                        continue
                    # 上書き前にこのレースの古いキーを削除する必要を避けるため、通常SHは1レース1件だが念のため更新
                    hr_md[rk] = md
                    for i in range(3):
                        off = 102 + i * 13
                        u = line[off:off + 2].decode("ascii", errors="ignore").strip()
                        p = line[off + 2:off + 11].decode("ascii", errors="ignore").strip()
                        if u.isdigit() and p.isdigit() and int(p) > 0:
                            win_pay[(rk, u)] = int(p)
                    for i in range(5):
                        off = 141 + i * 13
                        u = line[off:off + 2].decode("ascii", errors="ignore").strip()
                        p = line[off + 2:off + 11].decode("ascii", errors="ignore").strip()
                        if u.isdigit() and p.isdigit() and int(p) > 0:
                            plc_pay[(rk, u)] = int(p)
    return races, win_pay, plc_pay


def load_entries(
    races: dict[str, tuple],
) -> tuple[list[tuple], dict[str, list[int]], dict[str, list[int]]]:
    """全確定出走レコードを重複除去して読み込み、障害集計と平地レコードリストを返す"""
    flat_map: dict[tuple[str, str], tuple] = {}
    obs_map: dict[tuple[str, str], tuple] = {}
    md_map: dict[tuple[str, str], str] = {}

    for yr in YEARS:
        yr_dir = TFJV_ROOT / "SE_DATA" / str(yr)
        for fp in sorted(yr_dir.glob("SU*.DAT")):
            with fp.open("rb") as f:
                for line in f:
                    if len(line) < 553 or line[:2] != b"SE" or line[2:3] != b"7":
                        continue
                    rk = line[11:27].decode("ascii", errors="ignore")
                    rinfo = races.get(rk)
                    if rinfo is None:
                        continue
                    ijou = line[331:332].decode("ascii", errors="ignore")
                    if ijou in ("1", "2", "3", "4"):
                        # 取消・除外は公式成績から除外
                        continue
                    umaban = line[28:30].decode("ascii", errors="ignore")
                    md = line[3:11].decode("ascii", errors="ignore")
                    key = (rk, umaban)
                    if key in md_map and md < md_map[key]:
                        continue
                    md_map[key] = md

                    kcode = line[296:301].decode("ascii", errors="ignore").strip()
                    if not kcode:
                        continue
                    chaku_s = line[334:336].decode("ascii", errors="ignore")
                    chaku = int(chaku_s) if chaku_s.isdigit() and int(chaku_s) > 0 else 99
                    odds_s = line[359:363].decode("ascii", errors="ignore")
                    odds = int(odds_s) / 10.0 if odds_s.isdigit() and int(odds_s) > 0 else 0.0
                    ninki_s = line[363:365].decode("ascii", errors="ignore")
                    ninki = int(ninki_s) if ninki_s.isdigit() and int(ninki_s) > 0 else 99

                    if rinfo[4] == "J":
                        obs_map[key] = (rk, umaban, kcode, rinfo[0], chaku)
                        continue

                    waku = line[27:28].decode("ascii", errors="ignore")
                    ketto = line[30:40].decode("ascii", errors="ignore")
                    trainer_cd = line[85:90].decode("ascii", errors="ignore").strip()
                    trainer_name = normalize_name(decode_sjis(line, 90, 98))
                    owner_name = normalize_name(decode_sjis(line, 104, 168))
                    kyaku_cd = line[552:553].decode("ascii", errors="ignore")
                    kyaku = KYAKU_MAP.get(kyaku_cd, "")
                    flat_map[key] = (
                        rk, umaban, kcode, waku, ketto, trainer_cd, trainer_name,
                        owner_name, chaku, odds, ninki, kyaku,
                    )

    obs_5y: dict[str, list[int]] = defaultdict(new_stat)
    obs_2026: dict[str, list[int]] = defaultdict(new_stat)
    for rk, umaban, kcode, yr_s, chaku in obs_map.values():
        add_stat(obs_5y[kcode], chaku, 0, 0)
        if yr_s == "2026":
            add_stat(obs_2026[kcode], chaku, 0, 0)

    return list(flat_map.values()), obs_5y, obs_2026


def top_entries(d: dict[str, list[int]], limit: int, min_n: int = 5) -> list[dict[str, Any]]:
    rows = []
    for name, st in d.items():
        if not name or st[0] < min_n:
            continue
        rec = fmt_stat(st, low_threshold=max(min_n, 10))
        rec["name"] = name
        rows.append(rec)
    rows.sort(key=lambda x: (-x["w"], -x["winRate"], -x["n"]))
    return rows[:limit]


def build_signals(j: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """実測値のみから自動抽出する「買い条件 / 消し・割引条件」"""
    buy_candidates: list[tuple[float, dict[str, Any]]] = []
    avoid_candidates: list[tuple[float, dict[str, Any]]] = []

    base_fav1 = j["summary"]["fav1_5y"]
    base_all = j["summary"]["all5y"]
    base_fav1_wr = base_fav1["winRate"]
    base_fav1_pr = base_fav1["plcRate"]

    # 1. オッズ帯（1番人気）
    for b in FAV1_ODDS_BINS:
        st = j["fav1ByOdds"].get(b)
        if not st or st["n"] < 8:
            continue
        if st["winRoi"] >= 95 and st["winRate"] >= 45:
            rank = "SS" if (st["winRoi"] >= 100 and st["winRate"] >= 60 and st["n"] >= 20) else "S"
            buy_candidates.append((
                st["winRoi"] + st["winRate"] * 0.5,
                {
                    "rank": rank,
                    "title": f"1番人気・単勝{b}倍",
                    "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                    "reason": "高勝率かつ回収率も高水準の主力ゾーン。",
                    "n": st["n"],
                },
            ))
        elif b in ("1.5-1.6", "1.7-1.9", "2.0-2.4") and st["winRoi"] <= 72 and st["n"] >= 15:
            avoid_candidates.append((
                (85 - st["winRoi"]) + (20 if st["n"] >= 30 else 0),
                {
                    "level": "注意",
                    "title": f"1番人気・単勝{b}倍は頭固定注意",
                    "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                    "reason": "人気先行になりやすく単勝回収率が伸び悩み。",
                    "n": st["n"],
                },
            ))
        elif b == "3.0+" and st["plcRate"] < 55 and st["n"] >= 15:
            avoid_candidates.append((
                70 - st["plcRate"] + 15,
                {
                    "level": "危険",
                    "title": "混戦1番人気（単勝3.0倍〜）",
                    "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                    "reason": "押し出され気味の1番人気で取りこぼし増。",
                    "n": st["n"],
                },
            ))

    # 2. 芝・ダート × 枠ゾーン（1番人気優先、少ない場合は全体）
    for surf, s_label in (("turf", "芝"), ("dirt", "ダート")):
        zfav = j["wakuZones"][f"{surf}Fav1"]
        zall = j["wakuZones"][f"{surf}All"]
        for zk, zlabel in WAKU_ZONES:
            st = zfav[zk]
            src = "1番人気"
            if st["n"] < 15:
                st = zall[zk]
                src = "全体"
                if st["n"] < 30:
                    continue
            ref_pr = base_fav1_pr if src == "1番人気" else base_all["plcRate"]
            ref_wr = base_fav1_wr if src == "1番人気" else base_all["winRate"]
            if st["plcRate"] >= ref_pr + 5 and st["winRoi"] >= 82:
                rank = "SS" if (st["winRoi"] >= 95 and st["plcRate"] >= ref_pr + 7 and st["n"] >= 25) else ("S" if st["winRoi"] >= 88 else "A")
                buy_candidates.append((
                    (st["plcRate"] - ref_pr) * 3 + st["winRoi"] * 0.4,
                    {
                        "rank": rank,
                        "title": f"{s_label}×{zlabel}枠（{src}）",
                        "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                        "reason": f"{s_label}の{zlabel}枠で安定感・妙味ともに平均超え。",
                        "n": st["n"],
                    },
                ))
            elif st["plcRate"] <= ref_pr - 6 and st["winRoi"] <= 78:
                lvl = "危険" if (st["plcRate"] <= ref_pr - 10 and st["n"] >= 20) else "注意"
                avoid_candidates.append((
                    (ref_pr - st["plcRate"]) * 3 + (85 - st["winRoi"]) * 0.4,
                    {
                        "level": lvl,
                        "title": f"{s_label}×{zlabel}枠（{src}）",
                        "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                        "reason": f"同騎手平均（複勝{ref_pr}%/勝率{ref_wr}%）を大きく下回る鬼門枠。",
                        "n": st["n"],
                    },
                ))

        # 個別枠（特に1枠・8枠の極端な差を拾う）
        for w in ("1", "8"):
            st = j["waku"][f"{surf}Fav1"].get(w)
            if st and st["n"] >= 20:
                if st["plcRate"] >= base_fav1_pr + 8 and st["winRoi"] >= 85:
                    buy_candidates.append((
                        (st["plcRate"] - base_fav1_pr) * 3.5 + st["winRoi"] * 0.5,
                        {
                            "rank": "S" if st["plcRate"] >= base_fav1_pr + 10 else "A",
                            "title": f"{s_label}{w}枠（1番人気）",
                            "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                            "reason": f"1番人気での{s_label}{w}枠は抜群の好走率。",
                            "n": st["n"],
                        },
                    ))
                elif st["plcRate"] <= base_fav1_pr - 10 and st["winRoi"] <= 72:
                    avoid_candidates.append((
                        (base_fav1_pr - st["plcRate"]) * 4 + (85 - st["winRoi"]) * 0.5,
                        {
                            "level": "危険",
                            "title": f"{s_label}{w}枠（1番人気）",
                            "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                            "reason": f"{s_label}{w}枠は砂被り/ロス等で大幅割引。",
                            "n": st["n"],
                        },
                    ))

    # 3. 得意・苦手競馬場
    for code in JYO_CODES:
        v = j["venues"].get(code)
        if not v:
            continue
        vname = JYO_NAMES[code]
        for key, label in (("turfFav1", "芝・1人気"), ("dirtFav1", "ダ・1人気"), ("fav1", "1人気")):
            st = v[key]
            if st["n"] >= 20:
                if st["winRoi"] >= 90 or (st["plcRate"] >= base_fav1_pr + 6 and st["winRate"] >= base_fav1_wr + 4):
                    buy_candidates.append((
                        st["winRoi"] * 0.6 + (st["plcRate"] - base_fav1_pr) * 2.5,
                        {
                            "rank": "S" if st["winRoi"] >= 95 else "A",
                            "title": f"{vname}{label}",
                            "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                            "reason": f"{vname}コースとの相性が非常に良好。",
                            "n": st["n"],
                        },
                    ))
                    break
                elif st["plcRate"] <= base_fav1_pr - 7 and st["winRoi"] <= 72:
                    avoid_candidates.append((
                        (base_fav1_pr - st["plcRate"]) * 3 + (80 - st["winRoi"]) * 0.5,
                        {
                            "level": "注意",
                            "title": f"{vname}{label}",
                            "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                            "reason": f"{vname}は取りこぼし・回収率低下に注意。",
                            "n": st["n"],
                        },
                    ))
                    break
        else:
            st = v["all"]
            if st["n"] >= 40 and st["winRoi"] >= 100 and st["plcRate"] >= base_all["plcRate"] + 2:
                buy_candidates.append((
                    st["winRoi"] * 0.7,
                    {
                        "rank": "S" if st["winRoi"] >= 115 else "A",
                        "title": f"{vname}コース全体（穴含め妙味）",
                        "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                        "reason": f"{vname}で単勝回収率100%超えの好相性場。",
                        "n": st["n"],
                    },
                ))

    # 4. 馬場（芝道悪）
    baba_t_bad = j["baba"]["turf"].get("道悪(重・不)")
    baba_t_good = j["baba"]["turf"].get("良")
    if baba_t_bad and baba_t_good and baba_t_bad["n"] >= 15 and baba_t_good["n"] >= 30:
        if baba_t_bad["winRate"] <= baba_t_good["winRate"] - 5 and baba_t_bad["plcRate"] <= baba_t_good["plcRate"] - 5:
            avoid_candidates.append((
                (baba_t_good["plcRate"] - baba_t_bad["plcRate"]) * 2.5 + 10,
                {
                    "level": "注意",
                    "title": "芝の道悪（重・不良）",
                    "stat": f"{baba_t_bad['n']}戦 勝率{baba_t_bad['winRate']}% / 複勝{baba_t_bad['plcRate']}% (良:{baba_t_good['plcRate']}%)",
                    "reason": "良馬場と比べて好走率が明確に低下。",
                    "n": baba_t_bad["n"],
                },
            ))
        elif baba_t_bad["winRoi"] >= 105 and baba_t_bad["plcRate"] >= baba_t_good["plcRate"] + 2:
            buy_candidates.append((
                baba_t_bad["winRoi"] * 0.65,
                {
                    "rank": "A",
                    "title": "芝の道悪巧者（重・不良）",
                    "stat": f"{baba_t_bad['n']}戦 勝率{baba_t_bad['winRate']}% / 複勝{baba_t_bad['plcRate']}% / 単回収{baba_t_bad['winRoi']}%",
                    "reason": "道悪でパフォーマンス・妙味が上昇。",
                    "n": baba_t_bad["n"],
                },
            ))

    # 5. 脚質（1番人気）
    for style in ("逃げ", "先行", "差し", "追込"):
        st = j["runningStyle"]["fav1"].get(style)
        if not st or st["n"] < 20:
            continue
        if style in ("逃げ", "先行") and st["winRate"] >= base_fav1_wr + 10 and st["winRoi"] >= 95:
            buy_candidates.append((
                st["winRate"] + st["winRoi"] * 0.4,
                {
                    "rank": "SS" if st["winRate"] >= 55 else "S",
                    "title": f"1番人気×{style}脚質",
                    "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                    "reason": "前に運べる1番人気は抜群の信頼度。",
                    "n": st["n"],
                },
            ))
        elif style == "追込" and st["plcRate"] <= base_fav1_pr - 15:
            avoid_candidates.append((
                (base_fav1_pr - st["plcRate"]) * 2.5 + 10,
                {
                    "level": "危険",
                    "title": "1番人気×追込脚質",
                    "stat": f"{st['n']}戦 勝率{st['winRate']}% / 複勝{st['plcRate']}% / 単回収{st['winRoi']}%",
                    "reason": "後方一辺倒だと届かず取りこぼし激増。",
                    "n": st["n"],
                },
            ))

    # 6. 得意厩舎（上位1件）
    trainers = j["affiliations"]["trainers"]
    for tr in trainers[:5]:
        if tr["n"] >= 20 and tr["winRoi"] >= 100 and tr["winRate"] >= base_all["winRate"] + 4:
            buy_candidates.append((
                tr["winRoi"] * 0.55 + tr["winRate"],
                {
                    "rank": "A",
                    "title": f"{tr['name']}厩舎とのタッグ",
                    "stat": f"{tr['n']}戦 {tr['w']}勝 勝率{tr['winRate']}% / 単回収{tr['winRoi']}%",
                    "reason": "相性・回収率ともに優秀な勝負ライン。",
                    "n": tr["n"],
                },
            ))
            break

    # 7. サンプルが少ない騎手の基本特徴（最低1件ずつ出せるようフォールバック）
    if not buy_candidates:
        best_c = j.get("bestCourses", [])
        if best_c:
            c = best_c[0]
            buy_candidates.append((
                10,
                {
                    "rank": "A",
                    "title": f"得意コース：{c['label']}",
                    "stat": f"{c['n']}戦 {c['w']}勝 勝率{c['winRate']}% / 複勝{c['plcRate']}%",
                    "reason": "直近5年間で好走率が目立つコース。",
                    "n": c["n"],
                },
            ))
    if not avoid_candidates:
        worst_c = j.get("worstCourses", [])
        if worst_c:
            c = worst_c[0]
            avoid_candidates.append((
                10,
                {
                    "level": "注意",
                    "title": f"苦戦傾向：{c['label']}",
                    "stat": f"{c['n']}戦 {c['w']}勝 勝率{c['winRate']}% / 複勝{c['plcRate']}%",
                    "reason": "直近5年間で好走率・回収率が低め。",
                    "n": c["n"],
                },
            ))

    # 重複タイトル除去してソート
    def pick_unique(cands: list[tuple[float, dict[str, Any]]], limit: int) -> list[dict[str, Any]]:
        cands.sort(key=lambda x: -x[0])
        seen = set()
        out = []
        for _, item in cands:
            t = item["title"]
            if t in seen:
                continue
            seen.add(t)
            out.append(item)
            if len(out) >= limit:
                break
        return out

    return {
        "buy": pick_unique(buy_candidates, 6),
        "avoid": pick_unique(avoid_candidates, 5),
    }


def calc_fav1_border(fav1_by_odds: dict[str, dict[str, Any]]) -> dict[str, str]:
    """頭固定ボーダー・軸信頼ボーダーの自動算出"""
    win_border = "データ少"
    for b in ["1.0-1.2", "1.3-1.4", "1.5-1.6", "1.7-1.9", "2.0-2.4"]:
        st = fav1_by_odds.get(b)
        if st and st["n"] >= 5 and st["winRate"] >= 50.0:
            win_border = b.split("-")[-1] + "倍まで"
    plc_border = "データ少"
    for b in ["1.0-1.2", "1.3-1.4", "1.5-1.6", "1.7-1.9", "2.0-2.4", "2.5-2.9"]:
        st = fav1_by_odds.get(b)
        if st and st["n"] >= 5 and st["plcRate"] >= 70.0:
            plc_border = b.split("-")[-1] + "倍まで"
    return {"win50": win_border, "plc70": plc_border}


def detect_odds_cliff(odds_fine: dict[str, dict[str, Any]]) -> tuple[str | None, str]:
    """0.1倍刻みの1番人気オッズから勝率が12pt以上急落する最初の境界を自動検出"""
    seq = ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9", "2.0-2.1"]
    for i in range(len(seq) - 1):
        b1, b2 = seq[i], seq[i + 1]
        s1, s2 = odds_fine.get(b1), odds_fine.get(b2)
        if not s1 or not s2 or s1["n"] < 5 or s2["n"] < 5:
            continue
        drop = s1["winRate"] - s2["winRate"]
        if drop >= 12.0:
            lbl2 = b2.split("-")[0]
            return b1, f"{b1}→{lbl2}倍 崖"
    return None, ""


def build_odds_insight(jockey_obj: dict[str, Any], odds_fine: dict[str, dict[str, Any]], cliff_after: str | None) -> str:
    """実測値から1番人気オッズ帯の解説文を自動生成"""
    fb = jockey_obj["fav1ByOdds"]
    s1 = [fb["1.0-1.2"], fb["1.3-1.4"]]
    s2 = [fb["1.5-1.6"], fb["1.7-1.9"]]
    s3 = [fb["2.0-2.4"], fb["2.5-2.9"]]

    def agg_bins(arr):
        n = sum(x["n"] for x in arr)
        w = sum(x["w"] for x in arr)
        p = sum(x["p"] for x in arr)
        wp = sum(x["winRoi"] * x["n"] for x in arr)
        if n == 0:
            return None
        return {"n": n, "winRate": round(w / n * 100, 1), "plcRate": round(p / n * 100, 1), "winRoi": round(wp / n, 1)}

    a1, a2, a3 = agg_bins(s1), agg_bins(s2), agg_bins(s3)
    parts = []
    if a1 and a1["n"] >= 5:
        parts.append(f"単勝1.0〜1.4倍は{a1['n']}戦 勝率{a1['winRate']}%・複勝{a1['plcRate']}%（単回収{a1['winRoi']}%）")
    if a2 and a2["n"] >= 5:
        parts.append(f"1.5〜1.9倍は{a2['n']}戦 勝率{a2['winRate']}%・複勝{a2['plcRate']}%（単回収{a2['winRoi']}%）")
    if a3 and a3["n"] >= 5:
        parts.append(f"2.0〜2.9倍は{a3['n']}戦 勝率{a3['winRate']}%・複勝{a3['plcRate']}%（単回収{a3['winRoi']}%）")

    text = "／".join(parts) + "。" if parts else "1番人気の低オッズ母数が少なめです。"
    if cliff_after:
        c_next = "2.0" if cliff_after == "1.9" else f"{float(cliff_after) + 0.1:.1f}"
        s_prev = odds_fine[cliff_after]
        s_next_key = "2.0-2.1" if cliff_after == "1.9" else c_next
        s_next = odds_fine[s_next_key]
        text += f" 特に{cliff_after}倍（勝率{s_prev['winRate']}%）→{c_next}倍（勝率{s_next['winRate']}%）で急落する崖に要注意。"
    elif a2 and a3 and a3["winRoi"] >= a2["winRoi"] + 12:
        text += " 1倍台後半より2倍台の方が回収率の妙味が上回りやすいタイプです。"
    return text


def build_quick_summary(
    jockey_obj: dict[str, Any],
    cliff_after: str | None,
    breeder_trainer: list[dict[str, Any]],
) -> list[str]:
    """超深掘り画面冒頭に表示する3〜4行の実測要点サマリー"""
    lines: list[str] = []
    f1 = jockey_obj["summary"]["fav1_5y"]
    border = jockey_obj["summary"]["fav1Border"]
    if f1["n"] >= 10:
        cliff_txt = f"／{cliff_after}倍超えで勝率急落" if cliff_after else ""
        lines.append(
            f"1番人気: {f1['n']}戦 勝率{f1['winRate']}%・複勝{f1['plcRate']}%（単回{f1['winRoi']}%）／頭50%目安={border['win50']}・軸70%目安={border['plc70']}{cliff_txt}"
        )
    else:
        a5 = jockey_obj["summary"]["all5y"]
        lines.append(
            f"5年全体: {a5['n']}戦{a5['w']}勝 勝率{a5['winRate']}%・複勝{a5['plcRate']}%（単回{a5['winRoi']}%）※1番人気は{f1['n']}戦と少数"
        )

    # 枠順（芝/ダート1番人気で内外の差が大きい方を優先）
    wz = jockey_obj["wakuZones"]
    best_diff = 0.0
    waku_line = ""
    for surf_k, s_lbl in (("dirtFav1", "ダート1人気"), ("turfFav1", "芝1人気"), ("dirtAll", "ダート全体"), ("turfAll", "芝全体")):
        zi, zo = wz[surf_k]["inner"], wz[surf_k]["outer"]
        if zi["n"] >= 15 and zo["n"] >= 15:
            diff = zo["plcRate"] - zi["plcRate"]
            if abs(diff) > abs(best_diff):
                best_diff = diff
                if diff > 0:
                    waku_line = f"枠傾向: {s_lbl}は外(6-8)複勝{zo['plcRate']}% ＞ 内(1-2){zi['plcRate']}%（+{diff:.1f}ptで外枠優勢）"
                else:
                    waku_line = f"枠傾向: {s_lbl}は内(1-2)複勝{zi['plcRate']}% ＞ 外(6-8){zo['plcRate']}%（+{-diff:.1f}ptで内枠優勢）"
    if waku_line:
        lines.append(waku_line)

    # 競馬場（1人気20戦以上or全体100戦以上からベスト＆ワースト）
    venues = [(v["name"], v["fav1"] if v["fav1"]["n"] >= 20 else v["all"], "1人気" if v["fav1"]["n"] >= 20 else "全体")
              for v in jockey_obj["venues"].values() if v["fav1"]["n"] >= 20 or v["all"]["n"] >= 100]
    if len(venues) >= 2:
        venues.sort(key=lambda x: -(x[1]["plcRate"] + x[1]["winRoi"] * 0.25))
        bv, bst, btag = venues[0]
        wv, wst, wtag = venues[-1]
        lines.append(
            f"場適性: 得意＝{bv}({btag}複勝{bst['plcRate']}%・単回{bst['winRoi']}%) ／ 注意＝{wv}({wtag}複勝{wst['plcRate']}%・単回{wst['winRoi']}%)"
        )

    # 勝負タッグ
    if breeder_trainer:
        bt = breeder_trainer[0]
        lines.append(
            f"最強タッグ: {bt['name']}（{bt['n']}戦{bt['w']}勝 勝率{bt['winRate']}%・複勝{bt['plcRate']}%・単回{bt['winRoi']}%）"
        )
    return lines[:4]


def main() -> None:
    t0 = time.time()
    DATA_OUT.mkdir(parents=True, exist_ok=True)
    JOCKEY_OUT.mkdir(parents=True, exist_ok=True)
    for old_f in JOCKEY_OUT.glob("*.json"):
        old_f.unlink()

    print("[1/6] Loading KS jockey master...")
    ks_master = load_jockey_master()
    active_jra_codes = {
        c for c, m in ks_master.items()
        if m["delKubun"] == "0" and m["tozaiCd"] in ("1", "2")
    }
    print(f"  KS total={len(ks_master)}, active JRA={len(active_jra_codes)}")

    print("[2/6] Loading RA races & HR payouts (2022-2026)...")
    races, win_pay, plc_pay = load_races_and_payouts()
    flat_race_cnt = sum(1 for r in races.values() if r[4] in ("T", "D"))
    print(f"  Races={len(races)} (flat={flat_race_cnt}), win_pay={len(win_pay)}, plc_pay={len(plc_pay)}")

    print("[3/6] Loading SE entries (2022-2026)...")
    entries, obs_5y, obs_2026 = load_entries(races)
    print(f"  Flat entries={len(entries)}")

    # 短期免許外国人騎手の対象抽出（tozai=='4' かつ 平地騎乗数 >= MIN_FOREIGN_RIDES）
    rides_by_jockey: dict[str, int] = defaultdict(int)
    for e in entries:
        rides_by_jockey[e[2]] += 1
    foreign_codes = {
        c for c, m in ks_master.items()
        if m["tozaiCd"] == "4" and rides_by_jockey.get(c, 0) >= MIN_FOREIGN_RIDES
    }
    target_codes = active_jra_codes | foreign_codes
    print(f"  Target jockeys: JRA active={len(active_jra_codes)}, foreign(>={MIN_FOREIGN_RIDES} rides)={len(foreign_codes)}, total={len(target_codes)}")

    # 必要な馬のみUMマスタ読み込み
    needed_ketto = {e[4] for e in entries if e[2] in target_codes and e[4]}
    print(f"[4/6] Loading UM master for {len(needed_ketto)} horses...")
    um_map = load_um_master(needed_ketto)
    print(f"  Matched UM={len(um_map)}")

    # 継続騎乗・前走着順判定のため全平地出走を (ketto, race_date, rk) 順にソート
    print("[5/6] Computing ride-change / previous-rank & aggregating stats...")
    entries.sort(key=lambda e: (e[4], races[e[0]][2], e[0]))
    prev_by_horse: dict[str, tuple[str, int]] = {}

    # JRA全体ベースライン集計
    base_all = new_stat()
    base_turf = new_stat()
    base_dirt = new_stat()
    base_fav1 = new_stat()
    base_fav1_odds: dict[str, list[int]] = {b: new_stat() for b in FAV1_ODDS_BINS}
    base_turf_waku: dict[str, list[int]] = {str(w): new_stat() for w in range(1, 9)}
    base_dirt_waku: dict[str, list[int]] = {str(w): new_stat() for w in range(1, 9)}
    base_turf_fav1_waku: dict[str, list[int]] = {str(w): new_stat() for w in range(1, 9)}
    base_dirt_fav1_waku: dict[str, list[int]] = {str(w): new_stat() for w in range(1, 9)}
    base_jyo_fav1: dict[str, list[int]] = {c: new_stat() for c in JYO_CODES}

    # 騎手別アグリゲータ
    def make_agg() -> dict[str, Any]:
        return {
            "all5y": new_stat(),
            "y2026": new_stat(),
            "fav1_5y": new_stat(),
            "fav1_2026": new_stat(),
            "turf5y": new_stat(),
            "dirt5y": new_stat(),
            "turfFav1": new_stat(),
            "dirtFav1": new_stat(),
            "fav1ByOdds": {b: new_stat() for b in FAV1_ODDS_BINS},
            "allByOdds": {b: new_stat() for b in ALL_ODDS_BINS},
            "byPop": {b: new_stat() for b in POP_BINS},
            "wakuTurfAll": {str(w): new_stat() for w in range(1, 9)},
            "wakuDirtAll": {str(w): new_stat() for w in range(1, 9)},
            "wakuTurfFav1": {str(w): new_stat() for w in range(1, 9)},
            "wakuDirtFav1": {str(w): new_stat() for w in range(1, 9)},
            "venues": {
                c: {k: new_stat() for k in ("all", "turf", "dirt", "fav1", "turfFav1", "dirtFav1")}
                for c in JYO_CODES
            },
            "courses": defaultdict(new_stat),
            "distTurfAll": {b: new_stat() for b in TURF_DIST_BINS},
            "distTurfFav1": {b: new_stat() for b in TURF_DIST_BINS},
            "distDirtAll": {b: new_stat() for b in DIRT_DIST_BINS},
            "distDirtFav1": {b: new_stat() for b in DIRT_DIST_BINS},
            "babaTurf": {b: new_stat() for b in ("良", "稍重", "重", "不良", "道悪(重・不)")},
            "babaDirt": {b: new_stat() for b in ("良", "稍重", "重", "不良", "道悪(重・不)")},
            "styleAll": {b: new_stat() for b in ("逃げ", "先行", "差し", "追込")},
            "styleFav1": {b: new_stat() for b in ("逃げ", "先行", "差し", "追込")},
            "classes": {b: new_stat() for b in CLASS_BINS},
            "gradedFav1": new_stat(),
            "gradedOdds1x": new_stat(),
            "flatOdds1x": new_stat(),
            "trainers": defaultdict(new_stat),
            "sires": defaultdict(new_stat),
            "bms": defaultdict(new_stat),
            "breeders": defaultdict(new_stat),
            "owners": defaultdict(new_stat),
            "rideContAll": new_stat(),
            "rideChgAll": new_stat(),
            "rideContFav1": new_stat(),
            "rideChgFav1": new_stat(),
            "prevRank": {b: new_stat() for b in ("前走1着", "前走2-3着", "前走4着以下", "初出走")},
            "monthly": {f"{m:02d}": new_stat() for m in range(1, 13)},
            # DeepDive (美浦・栗東TOP10 全20名向け)
            "fineOdds": {b: new_stat() for b in FINE_ODDS_BINS},
            "venueSurfWaku": {
                v: {s: {z[0]: new_stat() for z in ZONE3_DEFS} for s in ("T", "D")}
                for v in JYO_CODES
            },
            "venueSurfWakuFav1": {
                v: {s: {z[0]: new_stat() for z in ZONE3_DEFS} for s in ("T", "D")}
                for v in JYO_CODES
            },
            "nfTrainers": defaultdict(new_stat),
            "breederTrainers": defaultdict(new_stat),
            "gradedBreak": {
                g: {k: new_stat() for k in ("all", "fav1", "fav2", "odds1x")}
                for g in ("重賞(G1)", "重賞(G2)", "重賞(G3)")
            },
            "rideFirstByTrainer": defaultdict(new_stat),
        }

    aggs: dict[str, dict[str, Any]] = {c: make_agg() for c in target_codes}

    for (rk, umaban, kcode, waku, ketto, trainer_cd, trainer_name, owner_name, chaku, odds, ninki, kyaku) in entries:
        yr_s, month_s, date_s, jyo, surf, dist, grade, rclass, baba = races[rk]
        wp = win_pay.get((rk, umaban), 0)
        pp = plc_pay.get((rk, umaban), 0)

        prev_info = prev_by_horse.get(ketto)
        if ketto:
            prev_by_horse[ketto] = (kcode, chaku)

        # JRA全体ベースライン
        add_stat(base_all, chaku, wp, pp)
        if surf == "T":
            add_stat(base_turf, chaku, wp, pp)
            if waku in base_turf_waku:
                add_stat(base_turf_waku[waku], chaku, wp, pp)
        else:
            add_stat(base_dirt, chaku, wp, pp)
            if waku in base_dirt_waku:
                add_stat(base_dirt_waku[waku], chaku, wp, pp)
        if ninki == 1 and odds > 0:
            add_stat(base_fav1, chaku, wp, pp)
            add_stat(base_fav1_odds[fav1_odds_bin(odds)], chaku, wp, pp)
            if jyo in base_jyo_fav1:
                add_stat(base_jyo_fav1[jyo], chaku, wp, pp)
            if surf == "T" and waku in base_turf_fav1_waku:
                add_stat(base_turf_fav1_waku[waku], chaku, wp, pp)
            elif surf == "D" and waku in base_dirt_fav1_waku:
                add_stat(base_dirt_fav1_waku[waku], chaku, wp, pp)

        if kcode not in aggs:
            continue

        a = aggs[kcode]
        is_fav1 = (ninki == 1 and odds > 0)
        is_graded = rclass in ("重賞(G1)", "重賞(G2)", "重賞(G3)")
        is_1x = (0 < odds < 2.0)

        add_stat(a["all5y"], chaku, wp, pp)
        if yr_s == "2026":
            add_stat(a["y2026"], chaku, wp, pp)
            if is_fav1:
                add_stat(a["fav1_2026"], chaku, wp, pp)
        if is_fav1:
            add_stat(a["fav1_5y"], chaku, wp, pp)
            add_stat(a["fav1ByOdds"][fav1_odds_bin(odds)], chaku, wp, pp)
            add_stat(a["fineOdds"][fine_odds_bin(odds)], chaku, wp, pp)
        if odds > 0:
            add_stat(a["allByOdds"][all_odds_bin(odds)], chaku, wp, pp)
        if ninki < 99:
            add_stat(a["byPop"][pop_bin(ninki)], chaku, wp, pp)

        if surf == "T":
            add_stat(a["turf5y"], chaku, wp, pp)
            if waku in a["wakuTurfAll"]:
                add_stat(a["wakuTurfAll"][waku], chaku, wp, pp)
            if is_fav1:
                add_stat(a["turfFav1"], chaku, wp, pp)
                if waku in a["wakuTurfFav1"]:
                    add_stat(a["wakuTurfFav1"][waku], chaku, wp, pp)
            db = dist_bin("T", dist)
            add_stat(a["distTurfAll"][db], chaku, wp, pp)
            if is_fav1:
                add_stat(a["distTurfFav1"][db], chaku, wp, pp)
            if baba in a["babaTurf"]:
                add_stat(a["babaTurf"][baba], chaku, wp, pp)
                if baba in ("重", "不良"):
                    add_stat(a["babaTurf"]["道悪(重・不)"], chaku, wp, pp)
        else:
            add_stat(a["dirt5y"], chaku, wp, pp)
            if waku in a["wakuDirtAll"]:
                add_stat(a["wakuDirtAll"][waku], chaku, wp, pp)
            if is_fav1:
                add_stat(a["dirtFav1"], chaku, wp, pp)
                if waku in a["wakuDirtFav1"]:
                    add_stat(a["wakuDirtFav1"][waku], chaku, wp, pp)
            db = dist_bin("D", dist)
            add_stat(a["distDirtAll"][db], chaku, wp, pp)
            if is_fav1:
                add_stat(a["distDirtFav1"][db], chaku, wp, pp)
            if baba in a["babaDirt"]:
                add_stat(a["babaDirt"][baba], chaku, wp, pp)
                if baba in ("重", "不良"):
                    add_stat(a["babaDirt"]["道悪(重・不)"], chaku, wp, pp)

        if jyo in a["venues"]:
            v = a["venues"][jyo]
            add_stat(v["all"], chaku, wp, pp)
            add_stat(v["turf" if surf == "T" else "dirt"], chaku, wp, pp)
            if is_fav1:
                add_stat(v["fav1"], chaku, wp, pp)
                add_stat(v["turfFav1" if surf == "T" else "dirtFav1"], chaku, wp, pp)

        if jyo in JYO_NAMES and dist > 0:
            c_label = f"{JYO_NAMES[jyo]}{'芝' if surf == 'T' else 'ダ'}{dist}m"
            add_stat(a["courses"][(jyo, surf, dist, c_label)], chaku, wp, pp)

        if kyaku in a["styleAll"]:
            add_stat(a["styleAll"][kyaku], chaku, wp, pp)
            if is_fav1:
                add_stat(a["styleFav1"][kyaku], chaku, wp, pp)

        if rclass in a["classes"]:
            add_stat(a["classes"][rclass], chaku, wp, pp)
        if is_graded:
            if is_fav1:
                add_stat(a["gradedFav1"], chaku, wp, pp)
            if is_1x:
                add_stat(a["gradedOdds1x"], chaku, wp, pp)
            gb = a["gradedBreak"][rclass]
            add_stat(gb["all"], chaku, wp, pp)
            if is_fav1:
                add_stat(gb["fav1"], chaku, wp, pp)
            if ninki == 2:
                add_stat(gb["fav2"], chaku, wp, pp)
            if is_1x:
                add_stat(gb["odds1x"], chaku, wp, pp)
        else:
            if is_1x:
                add_stat(a["flatOdds1x"], chaku, wp, pp)

        if trainer_name:
            add_stat(a["trainers"][trainer_name], chaku, wp, pp)
        if owner_name:
            add_stat(a["owners"][owner_name], chaku, wp, pp)
        um = um_map.get(ketto)
        if um:
            sire, bms, breeder = um
            if sire:
                add_stat(a["sires"][sire], chaku, wp, pp)
            if bms:
                add_stat(a["bms"][bms], chaku, wp, pp)
            if breeder:
                add_stat(a["breeders"][breeder], chaku, wp, pp)
                if trainer_name:
                    add_stat(a["breederTrainers"][f"{breeder} × {trainer_name}"], chaku, wp, pp)
                    if "ノーザンファーム" in breeder:
                        add_stat(a["nfTrainers"][trainer_name], chaku, wp, pp)

        if prev_info is not None:
            prev_kcode, prev_chaku = prev_info
            if prev_kcode == kcode:
                add_stat(a["rideContAll"], chaku, wp, pp)
                if is_fav1:
                    add_stat(a["rideContFav1"], chaku, wp, pp)
            else:
                add_stat(a["rideChgAll"], chaku, wp, pp)
                if is_fav1:
                    add_stat(a["rideChgFav1"], chaku, wp, pp)
            if prev_chaku == 1:
                add_stat(a["prevRank"]["前走1着"], chaku, wp, pp)
            elif 2 <= prev_chaku <= 3:
                add_stat(a["prevRank"]["前走2-3着"], chaku, wp, pp)
            else:
                add_stat(a["prevRank"]["前走4着以下"], chaku, wp, pp)
        else:
            add_stat(a["prevRank"]["初出走"], chaku, wp, pp)

        if month_s in a["monthly"]:
            add_stat(a["monthly"][month_s], chaku, wp, pp)

        if jyo in a["venueSurfWaku"] and waku in "12345678":
            z3 = waku_zone3(waku)
            add_stat(a["venueSurfWaku"][jyo][surf][z3], chaku, wp, pp)
            if is_fav1:
                add_stat(a["venueSurfWakuFav1"][jyo][surf][z3], chaku, wp, pp)

    # ランキング計算（2026年総合＝平地+障害、5年平地）
    def rank_list(codes: set[str], key_fn) -> dict[str, int]:
        ordered = sorted(codes, key=key_fn, reverse=True)
        return {c: i + 1 for i, c in enumerate(ordered)}

    rank_2026 = rank_list(
        active_jra_codes,
        lambda c: (aggs[c]["y2026"][1] + obs_2026[c][1], aggs[c]["y2026"][2] + obs_2026[c][2], aggs[c]["y2026"][3] + obs_2026[c][3]),
    )
    rank_5y = rank_list(
        active_jra_codes,
        lambda c: (aggs[c]["all5y"][1], aggs[c]["all5y"][2], aggs[c]["all5y"][3]),
    )

    # 美浦・栗東 2026年リーディング上位10名（計20名）を超深掘り対象に選定
    miho_top10 = sorted(
        [c for c in active_jra_codes if ks_master[c]["tozaiCd"] == "1"],
        key=lambda c: rank_2026[c],
    )[:10]
    ritto_top10 = sorted(
        [c for c in active_jra_codes if ks_master[c]["tozaiCd"] == "2"],
        key=lambda c: rank_2026[c],
    )[:10]
    tozai_rank_map: dict[str, int] = {}
    for tz_code in ("1", "2"):
        tz_list = sorted(
            [c for c in active_jra_codes if ks_master[c]["tozaiCd"] == tz_code],
            key=lambda c: rank_2026[c],
        )
        for idx_tz, c in enumerate(tz_list, 1):
            tozai_rank_map[c] = idx_tz
    foreign_deep_list = sorted(
        foreign_codes,
        key=lambda c: (-aggs[c]["all5y"][1], -aggs[c]["all5y"][0]),
    )
    foreign_display_codes = [LEMAIRE_CODE, MDEMURO_CODE] + foreign_deep_list
    deep_codes = set(miho_top10) | set(ritto_top10) | set(EXTRA_DEEP_CODES) | set(foreign_codes)
    print(f"  DeepDive targets: Miho TOP10={len(miho_top10)}, Ritto TOP10={len(ritto_top10)}, extra={len(EXTRA_DEEP_CODES)}, foreign={len(foreign_codes)}, total={len(deep_codes)}")

    print("[6/6] Writing JSON files...")
    index_items: list[dict[str, Any]] = []
    jst = timezone(timedelta(hours=9))
    updated_at = datetime.now(jst).strftime("%Y-%m-%d %H:%M")

    for code in sorted(target_codes, key=lambda c: (
        0 if c == LEMAIRE_CODE else (1 if c in active_jra_codes else 2),
        rank_2026.get(c, 999),
        -aggs[c]["all5y"][1],
    )):
        m = ks_master[code]
        a = aggs[code]
        is_jra = code in active_jra_codes
        tozai_label = {"1": "美浦", "2": "栗東", "4": "短期"}.get(m["tozaiCd"], "その他")
        r26 = rank_2026.get(code) if is_jra else None
        r5y = rank_5y.get(code) if is_jra else None
        if code == LEMAIRE_CODE:
            tier = "featured"
        elif is_jra and r26 is not None and r26 <= 50:
            tier = "top50"
        elif not is_jra:
            tier = "foreign"
        else:
            tier = "standard"

        # 枠ゾーン集約
        def zone2_agg(wmap: dict[str, list[int]]) -> dict[str, dict[str, Any]]:
            zsum = {zk: new_stat() for zk, _ in WAKU_ZONES}
            for w_s, st in wmap.items():
                zk = waku_zone2(w_s)
                for i in range(6):
                    zsum[zk][i] += st[i]
            return {zk: fmt_stat(zsum[zk]) for zk, _ in WAKU_ZONES}

        # 得意・ワーストコース
        course_rows = []
        min_course_n = 15 if a["all5y"][0] >= 500 else (8 if a["all5y"][0] >= 120 else 5)
        for (jyo, surf, dist, c_label), st in a["courses"].items():
            if st[0] < min_course_n:
                continue
            rec = fmt_stat(st, low_threshold=10)
            rec.update({"jyo": jyo, "surf": surf, "dist": dist, "label": c_label})
            course_rows.append(rec)
        best_courses = sorted(
            course_rows,
            key=lambda x: (-(x["winRate"] * 0.55 + x["plcRate"] * 0.45 + min(x["winRoi"], 140) * 0.12), -x["n"]),
        )[:8]
        worst_courses = sorted(
            [r for r in course_rows if r["n"] >= max(min_course_n, 10)],
            key=lambda x: (x["plcRate"] * 0.5 + x["winRate"] * 0.4 + x["winRoi"] * 0.1, -x["n"]),
        )[:5]

        # 2026年平地+障害合算（JRA公式リーディング照合用）
        y26_all_st = [
            a["y2026"][0] + obs_2026[code][0],
            a["y2026"][1] + obs_2026[code][1],
            a["y2026"][2] + obs_2026[code][2],
            a["y2026"][3] + obs_2026[code][3],
            a["y2026"][4],
            a["y2026"][5],
        ]

        fav1_by_odds_fmt = {b: fmt_stat(a["fav1ByOdds"][b]) for b in FAV1_ODDS_BINS}

        jockey_obj: dict[str, Any] = {
            "profile": {
                "code": code,
                "name": m["name"],
                "shortName": m["shortName"],
                "kana": m["kana"],
                "kanaHira": to_hiragana(m["kana"] or m["name"]),
                "engName": m["engName"],
                "category": "jra_active" if is_jra else "foreign",
                "tozai": tozai_label,
                "trainerName": m["trainerName"],
                "minaraiCd": m["minaraiCd"],
                "sikakuCd": m["sikakuCd"],
                "menkyoYear": m["menkyoYear"],
                "birthYear": m["birthYear"],
                "rank2026": r26,
                "rank5y": r5y,
                "tier": tier,
            },
            "summary": {
                "all5y": fmt_stat(a["all5y"]),
                "y2026": fmt_stat(a["y2026"]),
                "y2026All": fmt_stat(y26_all_st),
                "obstacle5y": fmt_stat(obs_5y[code]),
                "fav1_5y": fmt_stat(a["fav1_5y"]),
                "fav1_2026": fmt_stat(a["fav1_2026"]),
                "turf5y": fmt_stat(a["turf5y"]),
                "dirt5y": fmt_stat(a["dirt5y"]),
                "turfFav1": fmt_stat(a["turfFav1"]),
                "dirtFav1": fmt_stat(a["dirtFav1"]),
                "fav1Border": calc_fav1_border(fav1_by_odds_fmt),
            },
            "fav1ByOdds": fav1_by_odds_fmt,
            "allByOdds": {b: fmt_stat(a["allByOdds"][b]) for b in ALL_ODDS_BINS},
            "byPopularity": {b: fmt_stat(a["byPop"][b]) for b in POP_BINS},
            "waku": {
                "turfAll": {str(w): fmt_stat(a["wakuTurfAll"][str(w)]) for w in range(1, 9)},
                "dirtAll": {str(w): fmt_stat(a["wakuDirtAll"][str(w)]) for w in range(1, 9)},
                "turfFav1": {str(w): fmt_stat(a["wakuTurfFav1"][str(w)]) for w in range(1, 9)},
                "dirtFav1": {str(w): fmt_stat(a["wakuDirtFav1"][str(w)]) for w in range(1, 9)},
            },
            "wakuZones": {
                "turfAll": zone2_agg(a["wakuTurfAll"]),
                "dirtAll": zone2_agg(a["wakuDirtAll"]),
                "turfFav1": zone2_agg(a["wakuTurfFav1"]),
                "dirtFav1": zone2_agg(a["wakuDirtFav1"]),
            },
            "venues": {
                c: {
                    "name": JYO_NAMES[c],
                    "all": fmt_stat(a["venues"][c]["all"]),
                    "turf": fmt_stat(a["venues"][c]["turf"]),
                    "dirt": fmt_stat(a["venues"][c]["dirt"]),
                    "fav1": fmt_stat(a["venues"][c]["fav1"]),
                    "turfFav1": fmt_stat(a["venues"][c]["turfFav1"]),
                    "dirtFav1": fmt_stat(a["venues"][c]["dirtFav1"]),
                }
                for c in JYO_CODES
            },
            "bestCourses": best_courses,
            "worstCourses": worst_courses,
            "distances": {
                "turfAll": {b: fmt_stat(a["distTurfAll"][b]) for b in TURF_DIST_BINS},
                "turfFav1": {b: fmt_stat(a["distTurfFav1"][b]) for b in TURF_DIST_BINS},
                "dirtAll": {b: fmt_stat(a["distDirtAll"][b]) for b in DIRT_DIST_BINS},
                "dirtFav1": {b: fmt_stat(a["distDirtFav1"][b]) for b in DIRT_DIST_BINS},
            },
            "baba": {
                "turf": {b: fmt_stat(a["babaTurf"][b]) for b in ("良", "稍重", "重", "不良", "道悪(重・不)")},
                "dirt": {b: fmt_stat(a["babaDirt"][b]) for b in ("良", "稍重", "重", "不良", "道悪(重・不)")},
            },
            "runningStyle": {
                "all": {b: fmt_stat(a["styleAll"][b]) for b in ("逃げ", "先行", "差し", "追込")},
                "fav1": {b: fmt_stat(a["styleFav1"][b]) for b in ("逃げ", "先行", "差し", "追込")},
            },
            "classes": {
                "byClass": {b: fmt_stat(a["classes"][b]) for b in CLASS_BINS},
                "gradedFav1": fmt_stat(a["gradedFav1"]),
                "gradedOdds1x": fmt_stat(a["gradedOdds1x"]),
                "flatOdds1x": fmt_stat(a["flatOdds1x"]),
            },
            "affiliations": {
                "trainers": top_entries(a["trainers"], 10, min_n=5 if a["all5y"][0] >= 100 else 3),
                "sires": top_entries(a["sires"], 10, min_n=5 if a["all5y"][0] >= 100 else 3),
                "bms": top_entries(a["bms"], 8, min_n=5 if a["all5y"][0] >= 100 else 3),
                "breeders": top_entries(a["breeders"], 8, min_n=5 if a["all5y"][0] >= 100 else 3),
                "owners": top_entries(a["owners"], 10, min_n=5 if a["all5y"][0] >= 100 else 3),
            },
            "extra": {
                "rideChange": {
                    "continueAll": fmt_stat(a["rideContAll"]),
                    "changeAll": fmt_stat(a["rideChgAll"]),
                    "continueFav1": fmt_stat(a["rideContFav1"]),
                    "changeFav1": fmt_stat(a["rideChgFav1"]),
                },
                "prevRank": {b: fmt_stat(a["prevRank"][b]) for b in ("前走1着", "前走2-3着", "前走4着以下", "初出走")},
                "monthly": {f"{m_i:02d}": fmt_stat(a["monthly"][f"{m_i:02d}"]) for m_i in range(1, 13)},
            },
        }

        jockey_obj["signals"] = build_signals(jockey_obj)

        # 美浦TOP10・栗東TOP10（計20名）超深掘りブロック
        has_deep = code in deep_codes
        tz_rank = tozai_rank_map.get(code)
        jockey_obj["profile"]["tozaiRank"] = tz_rank
        jockey_obj["profile"]["hasDeepDive"] = has_deep

        if has_deep:
            # 5年間平地騎乗数>0の上位6競馬場を自動選定
            top6_venues = [
                vc for vc in sorted(JYO_CODES, key=lambda c: -a["venues"][c]["all"][0])
                if a["venues"][vc]["all"][0] > 0
            ][:6]
            odds_fine_fmt = {b: fmt_stat(a["fineOdds"][b], low_threshold=8) for b in FINE_ODDS_BINS}
            cliff_after, cliff_label = detect_odds_cliff(odds_fine_fmt)
            if code == LEMAIRE_CODE:
                cliff_after, cliff_label = "1.4", "1.4→1.5倍 崖"

            nf_total = sum(st[0] for st in a["nfTrainers"].values())
            nf_min_n = 10 if nf_total >= 500 else (5 if nf_total >= 150 else (3 if nf_total >= 30 else 2))
            nf_list = top_entries(a["nfTrainers"], 12, min_n=nf_min_n)

            bt_list = []
            for thr in (10, 5, 3, 2, 1):
                if thr == 10 and a["all5y"][0] < 1800:
                    continue
                if thr == 5 and a["all5y"][0] < 300:
                    continue
                bt_list = top_entries(a["breederTrainers"], 12, min_n=thr)
                if bt_list:
                    break

            title_suffix = f"{tozai_label}{tz_rank}位" if tz_rank is not None else "短期来日"
            jockey_obj["deepDive"] = {
                "title": f"{m['name']} 超深掘り特別分析（{title_suffix}・2022–2026実測）",
                "tozai": tozai_label,
                "tozaiRank": tz_rank,
                "oddsFine": odds_fine_fmt,
                "cliffAfter": cliff_after,
                "cliffLabel": cliff_label,
                "oddsInsight": build_odds_insight(jockey_obj, odds_fine_fmt, cliff_after),
                "quickSummary": build_quick_summary(jockey_obj, cliff_after, bt_list),
                "venueSurfWaku": {
                    v: {
                        "name": JYO_NAMES[v],
                        "turf": {z[0]: fmt_stat(a["venueSurfWaku"][v]["T"][z[0]]) for z in ZONE3_DEFS},
                        "dirt": {z[0]: fmt_stat(a["venueSurfWaku"][v]["D"][z[0]]) for z in ZONE3_DEFS},
                        "turfFav1": {z[0]: fmt_stat(a["venueSurfWakuFav1"][v]["T"][z[0]]) for z in ZONE3_DEFS},
                        "dirtFav1": {z[0]: fmt_stat(a["venueSurfWakuFav1"][v]["D"][z[0]]) for z in ZONE3_DEFS},
                    }
                    for v in top6_venues
                },
                "northernByTrainer": nf_list,
                "northernTotal": nf_total,
                "breederTrainer": bt_list,
                "gradedBreakdown": {
                    g: {k: fmt_stat(a["gradedBreak"][g][k], low_threshold=5) for k in ("all", "fav1", "fav2", "odds1x")}
                    for g in ("重賞(G1)", "重賞(G2)", "重賞(G3)")
                },
            }

        with (JOCKEY_OUT / f"{code}.json").open("w", encoding="utf-8") as f:
            json.dump(jockey_obj, f, ensure_ascii=False, separators=(",", ":"))

        # 軽量インデックス（検索・ソート・診断エンジン用）
        index_items.append({
            "code": code,
            "name": m["name"],
            "shortName": m["shortName"],
            "kanaHira": to_hiragana(m["kana"] or m["name"]),
            "engName": m["engName"],
            "category": jockey_obj["profile"]["category"],
            "tozai": tozai_label,
            "trainerName": m["trainerName"],
            "tier": tier,
            "hasDeepDive": has_deep,
            "tozaiRank": tz_rank,
            "rank2026": r26,
            "rank5y": r5y,
            "all5y": {k: jockey_obj["summary"]["all5y"][k] for k in ("n", "w", "winRate", "plcRate", "winRoi", "plcRoi")},
            "y2026": {k: jockey_obj["summary"]["y2026"][k] for k in ("n", "w", "winRate", "plcRate", "winRoi", "plcRoi")},
            "y2026AllW": jockey_obj["summary"]["y2026All"]["w"],
            "fav1": {k: jockey_obj["summary"]["fav1_5y"][k] for k in ("n", "w", "winRate", "plcRate", "winRoi", "plcRoi")},
            "turf": {k: jockey_obj["summary"]["turf5y"][k] for k in ("n", "w", "winRate", "plcRate", "winRoi", "plcRoi")},
            "dirt": {k: jockey_obj["summary"]["dirt5y"][k] for k in ("n", "w", "winRate", "plcRate", "winRoi", "plcRoi")},
            "fav1Border": jockey_obj["summary"]["fav1Border"],
            "fav1ByOdds": {
                b: [jockey_obj["fav1ByOdds"][b]["n"], jockey_obj["fav1ByOdds"][b]["winRate"], jockey_obj["fav1ByOdds"][b]["plcRate"], jockey_obj["fav1ByOdds"][b]["winRoi"]]
                for b in FAV1_ODDS_BINS
            },
            "wakuZone": {
                "t": {zk: [jockey_obj["wakuZones"]["turfAll"][zk]["n"], jockey_obj["wakuZones"]["turfAll"][zk]["winRate"], jockey_obj["wakuZones"]["turfAll"][zk]["plcRate"], jockey_obj["wakuZones"]["turfAll"][zk]["winRoi"]] for zk, _ in WAKU_ZONES},
                "d": {zk: [jockey_obj["wakuZones"]["dirtAll"][zk]["n"], jockey_obj["wakuZones"]["dirtAll"][zk]["winRate"], jockey_obj["wakuZones"]["dirtAll"][zk]["plcRate"], jockey_obj["wakuZones"]["dirtAll"][zk]["winRoi"]] for zk, _ in WAKU_ZONES},
                "tf1": {zk: [jockey_obj["wakuZones"]["turfFav1"][zk]["n"], jockey_obj["wakuZones"]["turfFav1"][zk]["winRate"], jockey_obj["wakuZones"]["turfFav1"][zk]["plcRate"], jockey_obj["wakuZones"]["turfFav1"][zk]["winRoi"]] for zk, _ in WAKU_ZONES},
                "df1": {zk: [jockey_obj["wakuZones"]["dirtFav1"][zk]["n"], jockey_obj["wakuZones"]["dirtFav1"][zk]["winRate"], jockey_obj["wakuZones"]["dirtFav1"][zk]["plcRate"], jockey_obj["wakuZones"]["dirtFav1"][zk]["winRoi"]] for zk, _ in WAKU_ZONES},
            },
            "venues": {
                c: {
                    "t": [jockey_obj["venues"][c]["turf"]["n"], jockey_obj["venues"][c]["turf"]["winRate"], jockey_obj["venues"][c]["turf"]["plcRate"], jockey_obj["venues"][c]["turf"]["winRoi"]],
                    "d": [jockey_obj["venues"][c]["dirt"]["n"], jockey_obj["venues"][c]["dirt"]["winRate"], jockey_obj["venues"][c]["dirt"]["plcRate"], jockey_obj["venues"][c]["dirt"]["winRoi"]],
                    "f": [jockey_obj["venues"][c]["fav1"]["n"], jockey_obj["venues"][c]["fav1"]["winRate"], jockey_obj["venues"][c]["fav1"]["plcRate"], jockey_obj["venues"][c]["fav1"]["winRoi"]],
                }
                for c in JYO_CODES
            },
            "babaBadTurf": [jockey_obj["baba"]["turf"]["道悪(重・不)"]["n"], jockey_obj["baba"]["turf"]["道悪(重・不)"]["winRate"], jockey_obj["baba"]["turf"]["道悪(重・不)"]["plcRate"], jockey_obj["baba"]["turf"]["道悪(重・不)"]["winRoi"]],
            "styleFav1": {
                s: [jockey_obj["runningStyle"]["fav1"][s]["n"], jockey_obj["runningStyle"]["fav1"][s]["winRate"], jockey_obj["runningStyle"]["fav1"][s]["plcRate"], jockey_obj["runningStyle"]["fav1"][s]["winRoi"]]
                for s in ("逃げ", "先行", "差し", "追込")
            },
            "topBuy": jockey_obj["signals"]["buy"][0]["title"] if jockey_obj["signals"]["buy"] else "",
            "topAvoid": jockey_obj["signals"]["avoid"][0]["title"] if jockey_obj["signals"]["avoid"] else "",
        })

    with (DATA_OUT / "jockeys_index.json").open("w", encoding="utf-8") as f:
        json.dump(index_items, f, ensure_ascii=False, separators=(",", ":"))

    meta = {
        "updatedAt": updated_at,
        "period": "2022–2026年（JRA公式確定・平地）",
        "years": YEARS,
        "totalRaces": flat_race_cnt,
        "totalEntries": len(entries),
        "jraActiveCount": len(active_jra_codes),
        "foreignCount": len(foreign_codes),
        "totalJockeys": len(index_items),
        "featuredCode": LEMAIRE_CODE,
        "deepDive": {
            "mihoTop10": miho_top10,
            "rittoTop10": ritto_top10,
            "foreign": foreign_display_codes,
            "extra": EXTRA_DEEP_CODES,
            "picked": PICKED_DISPLAY_CODES,
            "total": len(deep_codes),
        },
        "venues": [{"code": c, "name": JYO_NAMES[c]} for c in JYO_CODES],
        "bins": {
            "fav1Odds": FAV1_ODDS_BINS,
            "allOdds": ALL_ODDS_BINS,
            "pop": POP_BINS,
            "turfDist": TURF_DIST_BINS,
            "dirtDist": DIRT_DIST_BINS,
            "classes": CLASS_BINS,
            "fineOdds": FINE_ODDS_BINS,
        },
        "baseline": {
            "all": fmt_stat(base_all),
            "turf": fmt_stat(base_turf),
            "dirt": fmt_stat(base_dirt),
            "fav1": fmt_stat(base_fav1),
            "fav1ByOdds": {b: fmt_stat(base_fav1_odds[b]) for b in FAV1_ODDS_BINS},
            "turfWaku": {str(w): fmt_stat(base_turf_waku[str(w)]) for w in range(1, 9)},
            "dirtWaku": {str(w): fmt_stat(base_dirt_waku[str(w)]) for w in range(1, 9)},
            "turfFav1Waku": {str(w): fmt_stat(base_turf_fav1_waku[str(w)]) for w in range(1, 9)},
            "dirtFav1Waku": {str(w): fmt_stat(base_dirt_fav1_waku[str(w)]) for w in range(1, 9)},
            "jyoFav1": {c: fmt_stat(base_jyo_fav1[c]) for c in JYO_CODES},
        },
    }
    with (DATA_OUT / "meta.json").open("w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))

    elapsed = time.time() - t0
    print(f"DONE in {elapsed:.1f}s! Wrote meta.json, jockeys_index.json, and {len(index_items)} jockey files.")


if __name__ == "__main__":
    main()
