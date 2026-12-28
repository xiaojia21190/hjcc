#!/usr/bin/env python3
"""申万二级行业指数日线备用源（akshare / 申万宏源官方指数）。

东财 push2/push2his 被限流时，板块列表和日线都拿不到，题材主线会整块降级。
本脚本用 akshare 的申万二级行业指数（124 只）作为备用横截面：
  python3 scripts/sources/sw_sector.py --days 600
输出 JSON：{ dates: [...], sectors: [{code,name,closes:[...]}], fetchedAt }
"""
import argparse
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

import akshare as ak


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--days", type=int, default=600)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--start", default="20240101")
    args = parser.parse_args()

    # 1) 申万二级行业列表（124 只）
    listing = ak.index_realtime_sw(symbol="二级行业")
    metas = [
        {"code": str(row["指数代码"]).strip(), "name": str(row["指数名称"]).strip()}
        for _, row in listing.iterrows()
    ]

    # 2) 逐只抓日线（并发）
    def fetch(meta):
        for attempt in range(2):
            try:
                df = ak.index_hist_sw(symbol=meta["code"], period="day")
                dates = df["日期"].astype(str).tolist()
                closes = [float(v) for v in df["收盘"].tolist()]
                return meta, dates, closes
            except Exception as exc:  # noqa: BLE001
                if attempt == 1:
                    print(f"skip {meta['code']} {meta['name']}: {exc}", file=sys.stderr)
                    return meta, [], []
                time.sleep(1.0)
        return meta, [], []

    raw = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(fetch, m) for m in metas]
        for fut in as_completed(futures):
            meta, dates, closes = fut.result()
            if not dates:
                continue
            series = {d: c for d, c in zip(dates, closes) if d >= "2024-01-01"}
            raw.append((meta, series))

    if not raw:
        print("no sector data", file=sys.stderr)
        return 1

    # 3) 对齐公共交易日（与 sector.ts alignSectors 同口径）：取所有板块都有数据的日期，保留最近 days 个
    all_dates = set(raw[0][1].keys())
    for _, series in raw[1:]:
        all_dates &= set(series.keys())
    dates = sorted(all_dates)[-args.days:]

    # 4) 剔除覆盖率不足的板块（缺失超过 5% 的交易日）
    min_len = int(len(dates) * 0.95)
    sectors = []
    for meta, series in raw:
        closes = [series.get(d) for d in dates]
        if any(c is None for c in closes) or len(closes) < min_len:
            continue
        sectors.append({"code": meta["code"], "name": meta["name"], "closes": closes})
    sectors.sort(key=lambda s: s["code"])

    out = {
        "source": "申万宏源申万二级行业指数（akshare index_hist_sw 备用源）",
        "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "dates": dates,
        "sectors": sectors,
    }
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
