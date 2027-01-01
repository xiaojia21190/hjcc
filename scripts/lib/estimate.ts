/**
 * 汇金持仓估算 — 占比区间口径。
 * 下界：份额变动全归因汇金（逐日累加净份额变化）。
 * 上界：汇金占比不变（被动等比例稀释），但不超过「机构持有份额」硬上限
 *      （汇金系属于机构持有人，来自天天基金 cyrjg 持有人结构）。
 * 展示值：区间加权（偏向下界）。
 */
import type {
  EtfSnapshot,
  HolderReport,
  HolderStructurePoint,
  NavPoint,
  ScalePoint,
} from '../../shared/types'
import { computeTrendSignals } from '../../shared/estimate-signals'
import { nearestNav } from './merge'

type HuijinEstimate = EtfSnapshot['huijinEstimateHistory'][number]

/** 区间加权常量：偏向下界（对齐"大额变动主要是汇金"先验） */
export const FLOOR_WEIGHT = 2 / 3
export const CEIL_WEIGHT = 1 / 3

/** 取报告期 <= date 的最近一期机构持有比例（%）；无数据返回 null。 */
export function nearestInstPct(
  structure: HolderStructurePoint[] | undefined,
  date: string,
): number | null {
  if (!structure?.length) return null
  let best: HolderStructurePoint | null = null
  for (const p of structure) {
    if (p.date <= date) best = p
    else break
  }
  return best ? best.instPct : null
}

/**
 * 汇金持仓的机构持有上限（亿份）。
 *
 * 报告期 R 的机构持有份额 = totalSharesYi(R) × instPct(R)。R 之后机构持仓会随
 * 一级市场净申购/赎回变化：把上限固定为 `total(t) × instPct(R)` 等于假设机构占比
 * 恒定，一旦总份额大幅回升（如 2026Q4 各宽基份额翻倍），上限就会被锁死成一条水平线，
 * 且与“份额变动全归因汇金”的下界情景冲突。这里改为：
 *   cap(t) = min(total(t), 机构份额(R) + max(0, total(t) - total(R)))
 * 即报告期后总份额增加的部分最多全部被机构买入（上限随净流入同步放大），
 * 赎回时上限不缩小（机构可以持有更大比例）。
 */
export function nearestInstCapYi(
  structure: HolderStructurePoint[] | undefined,
  date: string,
  totalSharesYi: number,
): number | null {
  if (!structure?.length) return null
  let best: HolderStructurePoint | null = null
  for (const p of structure) {
    if (p.date <= date) best = p
    else break
  }
  if (!best) return null
  const instAtReport = (best.totalSharesYi * best.instPct) / 100
  const growth = Math.max(0, totalSharesYi - best.totalSharesYi)
  return Math.min(totalSharesYi, instAtReport + growth)
}

export function buildHuijinEstimate(
  scale: ScalePoint[],
  reports: HolderReport[],
  navs: NavPoint[],
  holderStructure?: HolderStructurePoint[],
): HuijinEstimate[] {
  const huijinReports = reports
    .filter((report) => report.huijinShares > 0)
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate))
  const disclosedByDate = new Map(
    huijinReports.map((report) => [report.reportDate, report]),
  )
  const latestAnchor =
    huijinReports.length > 0 ? huijinReports[huijinReports.length - 1] : null

  type EstimateWithNet = HuijinEstimate & { netSubscriptionYi: number | null }
  const raw: EstimateWithNet[] = []

  // floor 累加状态（亿份）；遇到披露日重置
  let floorYi: number | null = null

  for (const s of scale) {
    const report = disclosedByDate.get(s.date)
    const nav =
      nearestNav(navs, s.date) ??
      (s.totalSharesYi > 0 ? s.netAssetYi / s.totalSharesYi : null)

    if (report) {
      const huijinValueYi =
        nav != null ? (report.huijinShares * nav) / 1e8 : null
      raw.push({
        date: s.date,
        netAssetYi: s.netAssetYi,
        totalSharesYi: s.totalSharesYi,
        huijinShares: report.huijinShares,
        huijinValueYi:
          huijinValueYi != null ? Number(huijinValueYi.toFixed(4)) : null,
        huijinPct: report.huijinPercent,
        isEstimated: false,
        estimateMethod: 'disclosed' as const,
        netSubscriptionYi: s.netSubscriptionYi ?? null,
      })
      // 披露日重置 floor 为披露值
      floorYi = report.huijinShares / 1e8
      continue
    }

    if (
      latestAnchor &&
      s.date > latestAnchor.reportDate &&
      s.frequency === 'daily' &&
      s.totalSharesYi > 0
    ) {
      // 初始化 floor（首个 anchored 点之前若未经过披露日）
      if (floorYi == null) floorYi = latestAnchor.huijinShares / 1e8

      // 累加下界
      const netSub = s.netSubscriptionYi ?? 0
      floorYi = Math.max(0, Math.min(floorYi + netSub, s.totalSharesYi))

      // 上界：占比不变；但汇金属于机构持有人，不得超过机构持有上限
      // （报告期机构份额 + 报告期后净流入放大，见 nearestInstCapYi）
      const instCapYi = nearestInstCapYi(
        holderStructure,
        s.date,
        s.totalSharesYi,
      )
      let ceilYi = (s.totalSharesYi * latestAnchor.huijinPercent) / 100
      let floorOutYi = floorYi
      if (instCapYi != null) {
        // 汇金属于机构持有人：下界与上界都不得超过机构持有份额
        ceilYi = Math.min(ceilYi, instCapYi)
        floorOutYi = Math.min(floorOutYi, instCapYi)
      }

      // 展示值（用原始 floor/ceil 加权，结果自然落在 [min, max] 内）
      const weightedYi = floorOutYi * FLOOR_WEIGHT + ceilYi * CEIL_WEIGHT
      const huijinShares = Math.round(weightedYi * 1e8)
      const huijinValueYi =
        nav != null ? Number((weightedYi * nav).toFixed(4)) : null

      raw.push({
        date: s.date,
        netAssetYi: s.netAssetYi,
        totalSharesYi: s.totalSharesYi,
        huijinShares,
        huijinValueYi,
        huijinPct: Number(((weightedYi / s.totalSharesYi) * 100).toFixed(2)),
        // 净申购时 floor 可能超过 ceil，存储时确保区间有序
        huijinSharesFloor: Number(Math.min(floorOutYi, ceilYi).toFixed(6)),
        huijinSharesCeil: Number(Math.max(floorOutYi, ceilYi).toFixed(6)),
        instCapYi: instCapYi != null ? Number(instCapYi.toFixed(6)) : null,
        isEstimated: true,
        estimateMethod: 'anchored' as const,
        netSubscriptionYi: s.netSubscriptionYi ?? null,
      })
      continue
    }

    raw.push({
      date: s.date,
      netAssetYi: s.netAssetYi,
      totalSharesYi: s.totalSharesYi,
      huijinShares: null,
      huijinValueYi: null,
      huijinPct: null,
      isEstimated: false,
      estimateMethod: 'unavailable' as const,
      unavailableReason: !latestAnchor
        ? '暂无汇金持仓披露'
        : s.date <= latestAnchor.reportDate
          ? '最近披露日及之前，仅展示正式披露点'
          : '非日频份额数据点，不推算汇金持仓',
      netSubscriptionYi: s.netSubscriptionYi ?? null,
    })
  }

  // 趋势信号（基于总份额流向，所有日频规模点均可计算，与是否有汇金持仓锚点无关）
  const dailyIdx = raw
    .map((p, i) => (scale[i]?.frequency === 'daily' && p.totalSharesYi > 0 ? i : -1))
    .filter((i) => i >= 0)
  if (dailyIdx.length) {
    const signals = computeTrendSignals(
      dailyIdx.map((i) => ({
        date: raw[i]!.date,
        totalSharesYi: raw[i]!.totalSharesYi,
        netSubscriptionYi: raw[i]!.netSubscriptionYi ?? null,
      })),
    )
    dailyIdx.forEach((i, k) => {
      const sig = signals[k]!
      raw[i] = {
        ...raw[i]!,
        shareTrend: sig.shareTrend,
        consecutiveDays: sig.consecutiveDays,
        shareChangePct5d: sig.shareChangePct5d,
      }
    })
  }

  return raw.map(({ netSubscriptionYi: _omit, ...rest }) => rest)
}
