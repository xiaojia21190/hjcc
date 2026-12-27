import type {
  HolderReport,
  HuijinPosition,
  NavPoint,
  ScalePoint,
} from '../../shared/types'
import type { OfficialDailySharePoint } from '../sources/sse'

export function mergeOfficialPoints(
  previous: OfficialDailySharePoint[],
  fetched: OfficialDailySharePoint[],
): OfficialDailySharePoint[] {
  const byDate = new Map(previous.map((point) => [point.date, point]))
  for (const point of fetched) byDate.set(point.date, point)
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export function nearestNav(
  navs: NavPoint[],
  date: string,
): number | null {
  if (!navs.length) return null
  // 找 <= date 最近的
  let best: NavPoint | null = null
  for (const n of navs) {
    if (n.date <= date) best = n
    else break
  }
  if (best) return best.nav
  // 目标日期早于已抓到的最早净值时不能回退到最新净值，否则会产生数量级错误。
  return null
}

export function mergeScaleHistory(
  periodic: ScalePoint[],
  official: OfficialDailySharePoint[],
  navs: NavPoint[],
): ScalePoint[] {
  // 过滤掉份额缺失记 0 的坏行（历史缓存里可能残留）
  periodic = periodic.filter((point) => point.totalSharesYi > 0)
  if (!official.length) {
    return periodic
      .map((point) => ({
        ...point,
        frequency: point.frequency ?? 'periodic',
        shareSource: point.shareSource ?? 'eastmoney',
        netAssetEstimated: point.netAssetEstimated ?? false,
      }))
      .sort((a, b) => a.date.localeCompare(b.date))
  }

  const periodicByDate = new Map(periodic.map((point) => [point.date, point]))
  const daily: ScalePoint[] = []
  let prior: OfficialDailySharePoint | null = null
  for (const point of official) {
    const disclosed = periodicByDate.get(point.date)
    const nav = nearestNav(navs, point.date)
    const estimatedNetAsset =
      disclosed?.netAssetYi && disclosed.netAssetYi > 0
        ? disclosed.netAssetYi
        : nav != null
          ? Number((point.totalSharesYi * nav).toFixed(6))
          : 0
    const netSubscriptionYi = prior
      ? Number((point.totalSharesYi - prior.totalSharesYi).toFixed(6))
      : null
    daily.push({
      date: point.date,
      totalSharesYi: point.totalSharesYi,
      purchaseYi: disclosed?.purchaseYi ?? null,
      redeemYi: disclosed?.redeemYi ?? null,
      netSubscriptionYi,
      netAssetYi: estimatedNetAsset,
      netAssetChangePct: disclosed?.netAssetChangePct ?? null,
      frequency: 'daily',
      shareSource: point.shareSource,
      netAssetEstimated: !(disclosed?.netAssetYi && disclosed.netAssetYi > 0),
    })
    prior = point
  }

  const dailyDates = new Set(daily.map((point) => point.date))
  return [
    ...periodic.filter((point) => !dailyDates.has(point.date)),
    ...daily,
  ]
    .map((point) => ({
      ...point,
      frequency: point.frequency ?? 'periodic',
      shareSource: point.shareSource ?? 'eastmoney',
      netAssetEstimated: point.netAssetEstimated ?? false,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function buildHuijinHistory(
  reports: HolderReport[],
  navs: NavPoint[],
): HuijinPosition[] {
  return reports
    .filter((r) => r.huijinShares > 0)
    .map((r) => {
      const entities = r.holders
        .filter((h) => h.isHuijin)
        .map((h) => ({
          name: h.name,
          shares: h.shares,
          percent: h.percent,
        }))
      const nav = nearestNav(navs, r.reportDate)
      return {
        reportDate: r.reportDate,
        shares: r.huijinShares,
        percent: r.huijinPercent,
        marketValue: nav != null ? r.huijinShares * nav : null,
        entities,
      } satisfies HuijinPosition
    })
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate))
}

export function dedupeHolderReports(reports: HolderReport[]): HolderReport[] {
  const seen = new Set<string>()
  return reports.filter((report) => {
    // 指纹含报告期：两期真实数据恰好相同也不应互相覆盖
    const fingerprint = JSON.stringify([
      report.reportDate,
      report.holders.map((holder) => [holder.name, holder.shares, holder.percent]),
    ])
    if (seen.has(fingerprint)) return false
    seen.add(fingerprint)
    return true
  })
}

/** 持有人报告反推总份额相对官方定期总份额的允许偏差（1%）。 */
export const HOLDER_TOTAL_TOLERANCE = 0.01

/**
 * 用十大持有人中占比最大的一行反推基金总份额：shares / (percent / 100)。
 * 占比最大者四舍五入误差最小，适合做一致性校验。
 */
export function holderReportImpliedTotal(report: HolderReport): number | null {
  let best: { percent: number; implied: number } | null = null
  for (const holder of report.holders) {
    if (holder.percent > 0 && holder.shares > 0) {
      const implied = holder.shares / (holder.percent / 100)
      if (best == null || holder.percent > best.percent) {
        best = { percent: holder.percent, implied }
      }
    }
  }
  return best ? best.implied : null
}

/**
 * 校验报告是否与同报告期官方总份额（亿份）自洽。
 * 新浪 tabsdcyr 接口实测不稳定：同一日期标签下会随机返回不同报告期的快照
 * （如 510050 标 2025-12-31 却返回 2024 年报的占比），必须以官方总份额过滤，
 * 否则会把不同年份的汇金份额/占比混成同一期，甚至污染估算锚点。
 */
export function isHolderReportConsistent(
  report: HolderReport,
  officialTotalSharesYi: number,
): boolean {
  if (!(officialTotalSharesYi > 0)) return false
  const implied = holderReportImpliedTotal(report)
  if (implied == null) return false
  const official = officialTotalSharesYi * 1e8
  return Math.abs(implied / official - 1) <= HOLDER_TOTAL_TOLERANCE
}
