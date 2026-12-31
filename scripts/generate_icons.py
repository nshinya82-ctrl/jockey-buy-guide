# -*- coding: utf-8 -*-
"""Python標準ライブラリのみで高精細PWAアイコン(PNG + SVG)を生成"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
ICONS_DIR = BASE_DIR / "docs" / "icons"


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _blend(dst: tuple[float, float, float, float], src: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    sa = src[3]
    da = dst[3]
    oa = sa + da * (1.0 - sa)
    if oa <= 0.0:
        return (0.0, 0.0, 0.0, 0.0)
    r = (src[0] * sa + dst[0] * da * (1.0 - sa)) / oa
    g = (src[1] * sa + dst[1] * da * (1.0 - sa)) / oa
    b = (src[2] * sa + dst[2] * da * (1.0 - sa)) / oa
    return (r, g, b, oa)


def _in_round_rect(x: float, y: float, x0: float, y0: float, x1: float, y1: float, r: float) -> float:
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    d = math.hypot(x - cx, y - cy)
    if x0 + r <= x <= x1 - r and y0 <= y <= y1:
        return 1.0
    if y0 + r <= y <= y1 - r and x0 <= x <= x1:
        return 1.0
    return max(0.0, min(1.0, r + 0.7 - d))


def _star_sdf(px: float, py: float, cx: float, cy: float, r_outer: float, r_inner: float) -> float:
    dx, dy = px - cx, py - cy
    ang = math.atan2(dy, dx) + math.pi / 2.0
    sector = math.pi / 5.0
    a = abs(((ang + sector) % (2.0 * sector)) - sector)
    dist = math.hypot(dx, dy)
    # 線分距離 approximation for crisp 5-point star
    p0x, p0y = r_outer, 0.0
    p1x, p1y = r_inner * math.cos(sector), r_inner * math.sin(sector)
    vx, vy = p1x - p0x, p1y - p0y
    qx, qy = dist * math.cos(a) - p0x, dist * math.sin(a) - p0y
    t = max(0.0, min(1.0, (qx * vx + qy * vy) / (vx * vx + vy * vy)))
    # 内側判定 (cross product)
    cross = (p1x - p0x) * (dist * math.sin(a) - p0y) - (p1y - p0y) * (dist * math.cos(a) - p0x)
    d = math.hypot(qx - vx * t, qy - vy * t)
    return -d if cross >= 0 else d


def generate_png(size: int, path: Path) -> None:
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter type 0
        ny = (y + 0.5) / size
        for x in range(size):
            nx = (x + 0.5) / size
            # 背景: ダークネイビー〜ターフグリーンの斜めグラデーション
            t = min(1.0, max(0.0, nx * 0.55 + ny * 0.75 - 0.15))
            r = 11.0 * (1.0 - t) + 12.0 * t
            g = 24.0 * (1.0 - t) + 74.0 * t
            b = 46.0 * (1.0 - t) + 54.0 * t
            col = (r, g, b, 1.0)

            # ターフの斜めストライプ（控えめ）
            stripe = math.sin((nx * 14.0 - ny * 8.0) * math.pi)
            if stripe > 0.25:
                col = _blend(col, (34.0, 197.0, 94.0, 0.06))

            # ゴールドの外枠リング
            rr_out = _in_round_rect(nx, ny, 0.08, 0.08, 0.92, 0.92, 0.18)
            rr_in = _in_round_rect(nx, ny, 0.108, 0.108, 0.892, 0.892, 0.155)
            ring_a = max(0.0, rr_out - rr_in)
            if ring_a > 0:
                gold = (245.0, 197.0, 66.0, ring_a * 0.92)
                col = _blend(col, gold)

            # ターフカーブ（コースのコーナー意匠）
            cd = abs(math.hypot(nx - 0.5, ny - 0.84) - 0.42)
            if cd < 0.018 and ny > 0.46 and 0.14 < nx < 0.86:
                a = max(0.0, min(1.0, (0.018 - cd) * size * 0.35))
                col = _blend(col, (52.0, 211.0, 153.0, a * 0.55))

            # 上昇グラフ3本（データ＆勝率イメージ）
            bars = [
                (0.24, 0.58, 0.34, 0.77, (52.0, 211.0, 153.0, 0.95)),
                (0.42, 0.46, 0.54, 0.77, (16.0, 185.0, 129.0, 0.98)),
                (0.62, 0.31, 0.74, 0.77, (245.0, 197.0, 66.0, 1.0)),
            ]
            for bx0, by0, bx1, by1, bc in bars:
                ba = _in_round_rect(nx, ny, bx0, by0, bx1, by1, 0.025)
                if ba > 0:
                    col = _blend(col, (bc[0], bc[1], bc[2], bc[3] * ba))

            # 右上ゴールドスター（SSランク騎手イメージ）
            sd = _star_sdf(nx, ny, 0.34, 0.32, 0.12, 0.052)
            if sd < 0.01:
                sa = max(0.0, min(1.0, 0.5 - sd * size * 0.5))
                col = _blend(col, (251.0, 191.0, 36.0, sa))

            raw.extend((
                int(max(0, min(255, round(col[0])))),
                int(max(0, min(255, round(col[1])))),
                int(max(0, min(255, round(col[2])))),
                255,
            ))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    png = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")
    path.write_bytes(png)


def generate_svg(path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b182e"/>
      <stop offset="100%" stop-color="#0c4a36"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#eab308"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="108" fill="url(#bg)"/>
  <rect x="42" y="42" width="428" height="428" rx="82" fill="none" stroke="url(#gold)" stroke-width="14"/>
  <path d="M90 365 Q256 260 422 365" fill="none" stroke="#34d399" stroke-width="10" stroke-linecap="round" opacity="0.5"/>
  <rect x="122" y="294" width="54" height="102" rx="12" fill="#34d399"/>
  <rect x="218" y="232" width="60" height="164" rx="12" fill="#10b981"/>
  <rect x="318" y="156" width="64" height="240" rx="12" fill="url(#gold)"/>
  <polygon points="174,104 190,148 236,148 199,175 213,219 174,193 135,219 149,175 112,148 158,148" fill="url(#gold)"/>
</svg>
"""
    path.write_text(svg, encoding="utf-8")


def main() -> None:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    generate_png(192, ICONS_DIR / "icon-192.png")
    generate_png(512, ICONS_DIR / "icon-512.png")
    generate_svg(ICONS_DIR / "icon.svg")
    print("Generated icon-192.png, icon-512.png, icon.svg")


if __name__ == "__main__":
    main()
