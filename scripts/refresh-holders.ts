/**
 * 轻量「只补汇金披露」任务：新浪 tabsdcyr 限流时，抓取经常缺部分 ETF 的十大持有人。
 * 本脚本只重试「还没有汇金披露」的 ETF，拿到通过官方总份额校验的报告后合并回快照，
 * 并重算汇金披露历史 / 估算序列 / summary，不重抓行情、份额、净值等重数据。
 * 由 systemd timer 每小时（工作日）触发一次；无更新时静默退出 0。
 */
import { readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import type { DashboardData, EtfSnapshot, HolderReport } from '../shared/types'
import { fetchAllHolderReports } from './sources/sina'
import {
  buildHuijinHistory,
  dedupeHolderReports,
  isHolderReportConsistent,
} from './lib/merge'
import { buildHuijinEstimate } from './lib/estimate'
import { compactEstimateHistory } from './lib/payload'

const ROOT = join(import.meta.dir, '..')
const FILES = [
  join(ROOT, 'data', 'dashboard.json'),
  join(ROOT, 'public', 'dashboard.json'),
  join(ROOT, 'dist', 'dashboard.json'),
]

async function loadData(): Promise<{ data: DashboardData; raw: string }> {
  for (const file of FILES) {
    if (!existsSync(file)) continue
    const raw = await readFile(file, 'utf-8')
    return { data: JSON.parse(raw) as DashboardData, raw }
  }
  throw new Error('未找到 dashboard.json，请先运行一次 bun run fetch')
}

function officialTotalsOf(etf: EtfSnapshot): Map<string, number> {
  const map = new Map<string, number>()
  for (const point of etf.scaleHistory) {
    if (point.frequency === 'daily') continue
    if (point.totalSharesYi > 0 && !map.has(point.date)) {
      map.set(point.date, point.totalSharesYi)
    }
  }
  return map
}

function recomputeEtf(etf: EtfSnapshot, fetched: HolderReport[]): EtfSnapshot {
  const byDate = new Map<string, HolderReport>()
  for (const report of etf.holderReports) byDate.set(report.reportDate, report)
  for (const report of fetched) byDate.set(report.reportDate, report)
  const holderReports = dedupeHolderReports(
    [...byDate.values()].sort((a, b) => b.reportDate.localeCompare(a.reportDate)),
  )
  const huijinHistory = buildHuijinHistory(holderReports, etf.navHistory)
  const latestHuijin = huijinHistory.length > 0 ? huijinHistory[huijinHistory.length - 1]! : null
  const huijinEstimateHistory = compactEstimateHistory(
    buildHuijinEstimate(etf.scaleHistory, holderReports, etf.navHistory, etf.holderStructure ?? []),
  )
  return {
    ...etf,
    holderReports,
    huijinHistory,
    latestHuijin,
    huijinEstimateHistory,
  }
}

function recomputeSummary(data: DashboardData): void {
  let totalMv: number | null = 0
  let latestReport: string | null = null
  const byReport = new Map<string, { marketValue: number; etfCount: number }>()
  for (const etf of data.etfs) {
    const mv = etf.latestHuijin?.marketValue
    if (mv != null && totalMv != null) totalMv += mv
    if (mv != null && etf.latestHuijin) {
      const bucket = byReport.get(etf.latestHuijin.reportDate) ?? { marketValue: 0, etfCount: 0 }
      bucket.marketValue += mv
      bucket.etfCount += 1
      byReport.set(etf.latestHuijin.reportDate, bucket)
    }
    if (etf.latestHuijin && (!latestReport || etf.latestHuijin.reportDate > latestReport)) {
      latestReport = etf.latestHuijin.reportDate
    }
  }
  data.summary = {
    ...data.summary,
    totalHuijinMarketValue: totalMv,
    byReportDate: [...byReport.entries()]
      .map(([reportDate, bucket]) => ({ reportDate, ...bucket }))
      .sort((a, b) => a.reportDate.localeCompare(b.reportDate)),
    etfCount: data.etfs.length,
    latestReportDate: latestReport,
  }
}

async function main() {
  const { data } = await loadData()
  const targets = data.etfs.filter((etf) => etf.latestHuijin == null)
  if (targets.length === 0) {
    console.log('所有 ETF 均已有汇金披露，无需补抓')
    return
  }
  console.log(`待补披露 ETF ${targets.length} 只: ${targets.map((e) => e.code).join(', ')}`)

  let updated = 0
  for (const etf of targets) {
    const officialTotals = officialTotalsOf(etf)
    try {
      const { reports, stats } = await fetchAllHolderReports(etf.code, 12, (report) => {
        const total = officialTotals.get(report.reportDate)
        return total != null && isHolderReportConsistent(report, total)
      })
      if (reports.length === 0) {
        console.log(`  ${etf.code} ${etf.name}: 仍未拿到有效披露（尝试 ${stats.latestAttempts} 次，丢弃 ${stats.droppedInconsistent} 份）`)
        continue
      }
      const next = recomputeEtf(etf, reports)
      if (next.latestHuijin == null) {
        console.log(`  ${etf.code} ${etf.name}: 拿到报告期 ${reports.map((r) => r.reportDate).join(',')}，但无汇金持有人`)
        continue
      }
      const index = data.etfs.findIndex((e) => e.code === etf.code)
      data.etfs[index] = {
        ...next,
        source: {
          ...next.source,
          holdersFromCache: false,
          holdersFetchedAt: new Date().toISOString(),
          holdersValidation: stats,
        },
      }
      updated += 1
      console.log(
        `  ✓ ${etf.code} ${etf.name}: 补齐披露 ${next.latestHuijin.reportDate} 汇金 ${next.latestHuijin.percent}%（${(next.latestHuijin.shares / 1e8).toFixed(2)} 亿份，估值 ${((next.latestHuijin.marketValue ?? 0) / 1e8).toFixed(1)} 亿）`,
      )
    } catch (error) {
      console.warn(`  ${etf.code} 补披露失败:`, error instanceof Error ? error.message : error)
    }
  }

  if (updated === 0) {
    console.log('本轮无新增披露，快照保持不变')
    return
  }
  data.updatedAt = new Date().toISOString()
  recomputeSummary(data)
  const payload = JSON.stringify(data)
  for (const file of FILES) {
    if (!existsSync(file)) continue
    await writeFile(file, payload, 'utf-8')
  }
  console.log(`✓ 已合并 ${updated} 只 ETF 的汇金披露，合计估值 ${((data.summary.totalHuijinMarketValue ?? 0) / 1e8).toFixed(2)} 亿元`)
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
