/**
 * 把独立跑出来的中金所中信持仓历史（cffex_citic.py --start 20240101 --out xxx.json）
 * 合并进现有 dashboard 快照，重算净持仓与增减，并更新 citicPositionQuality。
 *   bun run scripts/merge-citic.ts /tmp/citic_full.json
 */
import { readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import type { DashboardData, CiticPositionPoint } from '../shared/types'
import { buildCiticPositionHistory, mergeCiticRows } from './sources/citic'

const ROOT = join(import.meta.dir, '..')
const FILES = [
  join(ROOT, 'data', 'dashboard.json'),
  join(ROOT, 'public', 'dashboard.json'),
  join(ROOT, 'dist', 'dashboard.json'),
]
const PRODUCTS = ['IF', 'IH', 'IC', 'IM'] as const
type Product = (typeof PRODUCTS)[number]

interface RawRow {
  date?: string
  product?: string
  longHold?: number
  shortHold?: number
  longTop5Pct?: number | null
  shortTop5Pct?: number | null
}

function toMerged(rows: CiticPositionPoint[]) {
  return rows.map((p) => ({
    date: p.date,
    product: p.product as Product,
    longHold: p.longHold,
    shortHold: p.shortHold,
    longTop5Pct: p.longTop5Pct ?? null,
    shortTop5Pct: p.shortTop5Pct ?? null,
  }))
}

async function main() {
  const input = process.argv[2] ?? '/tmp/citic_full.json'
  const data = JSON.parse(await readFile(join(ROOT, 'data', 'dashboard.json'), 'utf-8')) as DashboardData
  const raw = JSON.parse(await readFile(input, 'utf-8')) as RawRow[]
  const fresh = raw
    .filter(
      (r) =>
        typeof r.date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
        PRODUCTS.includes(r.product as Product) &&
        Number.isFinite(r.longHold) &&
        Number.isFinite(r.shortHold),
    )
    .map((r) => ({
      date: r.date!,
      product: r.product as Product,
      longHold: Number(r.longHold),
      shortHold: Number(r.shortHold),
      longTop5Pct:
        typeof r.longTop5Pct === 'number' && r.longTop5Pct >= 0 && r.longTop5Pct <= 100
          ? r.longTop5Pct
          : null,
      shortTop5Pct:
        typeof r.shortTop5Pct === 'number' && r.shortTop5Pct >= 0 && r.shortTop5Pct <= 100
          ? r.shortTop5Pct
          : null,
    }))
  if (fresh.length === 0) throw new Error(`输入 ${input} 中没有有效的中信持仓行`)

  const base = toMerged(data.citicPositionHistory ?? [])
  const merged = mergeCiticRows(base, fresh)
  const history = buildCiticPositionHistory(merged)
  const days = new Set(history.map((p) => p.date)).size
  const historyStart = history[0]?.date ?? null
  data.citicPositionHistory = history
  data.citicPositionQuality = {
    source: 'cffex',
    asOf: history.at(-1)?.date ?? null,
    warning:
      days > 0 && days < 120
        ? `历史仅 ${days} 个交易日（${historyStart} 起），长周期对比不可用`
        : null,
    historyStart,
  }
  const payload = JSON.stringify(data)
  for (const file of FILES) {
    if (!existsSync(file)) continue
    await writeFile(file, payload, 'utf-8')
  }
  console.log(
    `✓ 中信持仓合并完成：${days} 个交易日（${historyStart} → ${history.at(-1)?.date}），输入 ${fresh.length} 行 / 缓存 ${base.length} 行`,
  )
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
