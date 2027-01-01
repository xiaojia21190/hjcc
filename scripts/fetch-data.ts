/**
 * 数据抓取：新浪财经十大持有人 + 东方财富规模/净值/行情
 * 仅使用公开网页接口，结果落盘 data/dashboard.json
 */
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { CATEGORIES } from '../shared/categories'
import type {
  DashboardData,
  EtfQuote,
  EtfSnapshot,
  MarketActiveCapPoint,
  MarketActiveCapQuality,
  SectorTrendQuality,
  TurnoverPoint,
  CiticPositionPoint,
  CiticPositionQuality,
} from '../shared/types'
import {
  computeOfficialFetchDates,
  isTradingWeekday,
  mergeTradingDates,
} from '../shared/backfill-window'
import { buildHuijinEstimate } from './lib/estimate'
import {
  buildHuijinHistory,
  dedupeHolderReports,
  isHolderReportConsistent,
  mergeOfficialPoints,
  mergeScaleHistory,
} from './lib/merge'
import { formatCompletenessReport } from './lib/report'
import {
  NAV_FETCH_PAGES,
  serializeDashboard,
  slimEtfSnapshot,
} from './lib/payload'
import {
  fetchEtfUniverse,
  buildMarketActiveCapHistory,
  fetchHolderStructure,
  fetchMarketActiveCapHistory,
  fetchNavHistory,
  fetchScaleHistory,
  fetchTurnoverSnapshot,
  mergeQuoteWithPrevious,
  pickLargestPerCategory,
} from './sources/eastmoney'
import { sleep } from './sources/http'
import { mergeTurnoverHistory } from './lib/turnover'
import { fetchSectorTrend, EXPECTED_SECTOR_COUNT, MIN_SECTOR_COUNT } from './sources/sector'
import { fetchMarginHistory } from './sources/margin'
import { fetchCiticPositionHistory, fetchCiticPositionHistoryCffex, unavailableCiticQuality } from './sources/citic'
import { fetchAllHolderReports } from './sources/sina'
import { fetchSseDailyShares, type OfficialDailySharePoint } from './sources/sse'
import { fetchSzseDailyShares } from './sources/szse'
import { fetchLatestMarketActiveCapHistory } from './sources/market-latest'
import {
  fetchTencentLatestMarketActiveCapHistory,
  fetchTencentMarketActiveCapHistory,
} from './sources/tencent-index'

import { fetchTushareMarketSeries } from './sources/tushare'

// tdx 为可选降级源：node-tdx-market 未安装时静态 import 会拋 MODULE_NOT_FOUND，
// 导致整个 fetch 脚本启动即崩。改用条件动态加载，缺包时降级东财，不阻断主流程。
let tdxModule: typeof import('./sources/tdx') | null = null
try {
  tdxModule = await import('./sources/tdx')
} catch {
  console.log('tdx 模块不可用（node-tdx-market 未安装），0AMV 与换手率回填将降级东财')
}
/** 通达信服务器可达性：0AMV 主源失败后置 false，后续每只 ETF 的换手率回填不再重复等超时 */
let tdxAvailable = Boolean(tdxModule)

const ROOT = join(import.meta.dir, '..')
const DATA_DIR = join(ROOT, 'data')
const OUT_FILE = join(DATA_DIR, 'dashboard.json')

const OFFICIAL_SHARE_OVERLAP_TRADING_DAYS = 5

/** 日频份额回填起点 */
const SHARE_BACKFILL_START = '2024-01-01'

async function loadPreviousDashboard(): Promise<DashboardData | null> {
  const candidates = [
    OUT_FILE,
    join(ROOT, 'public', 'dashboard.json'),
    join(ROOT, 'dist', 'dashboard.json'),
  ]
  let best: DashboardData | null = null
  let bestReports = 0
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf-8')) as DashboardData
      const reports = parsed.etfs.reduce(
        (sum, etf) => sum + (etf.holderReports?.length ?? 0),
        0,
      )
      if (reports > bestReports) {
        best = parsed
        bestReports = reports
      }
    } catch {
      /* no previous snapshot at this path */
    }
  }
  return best
}

export function officialPointsFromSnapshot(
  snapshot?: EtfSnapshot,
): OfficialDailySharePoint[] {
  if (!snapshot) return []
  return snapshot.scaleHistory
    .filter(
      (point) =>
        point.frequency === 'daily' &&
        (point.shareSource === 'sse' || point.shareSource === 'szse'),
    )
    .map((point) => ({
      date: point.date,
      totalSharesYi: point.totalSharesYi,
      shareSource: point.shareSource as 'sse' | 'szse',
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

async function fetchOfficialShareHistories(
  picks: Array<{ quote: EtfQuote }>,
  previous: DashboardData | null,
  marketDates: string[],
): Promise<{
  histories: Map<string, OfficialDailySharePoint[]>
  gaps: Map<string, { sseFailedDates?: string[]; sseEmptyDates?: string[]; szseFailedRanges?: string[]; szseEmptyDates?: string[] }>
}> {
  const histories = new Map<string, OfficialDailySharePoint[]>()
  const gaps = new Map<string, { sseFailedDates?: string[]; sseEmptyDates?: string[]; szseFailedRanges?: string[]; szseEmptyDates?: string[] }>()
  const fetchDatesByCode = new Map<string, string[]>()

  // 最近汇金披露日（取所有 ETF 末尾披露日的最大值）
  const allReportDates = (previous?.etfs ?? [])
    .flatMap((etf) => etf.huijinHistory.map((h) => h.reportDate))
    .sort()
  const latestHuijinReportDate = allReportDates.at(-1) ?? null

  for (const { quote } of picks) {
    const prior = officialPointsFromSnapshot(
      previous?.etfs.find((etf) => etf.code === quote.code),
    )
    histories.set(quote.code, prior)
    fetchDatesByCode.set(
      quote.code,
      computeOfficialFetchDates({
        existing: prior.map((p) => ({
          date: p.date,
          totalSharesYi: p.totalSharesYi,
          shareSource: p.shareSource,
        })),
        marketDates,
        latestHuijinReportDate,
        overlap: OFFICIAL_SHARE_OVERLAP_TRADING_DAYS,
        backfillStart: SHARE_BACKFILL_START,
      }),
    )
  }

  // 合并上次缺口日期（优先补抓）：HTTP 失败日与“200 但当日空”的日期都要重试
  for (const { quote } of picks) {
    const prevGaps = previous?.etfs.find((e) => e.code === quote.code)?.source.shareFetchGaps
    if (quote.market === 'SH') {
      const retryDates = [
        ...(prevGaps?.sseFailedDates ?? []),
        ...(prevGaps?.sseEmptyDates ?? []),
      ].filter(isTradingWeekday)
      if (retryDates.length) {
        const dates = fetchDatesByCode.get(quote.code) ?? []
        const merged = [...new Set([...retryDates, ...dates])].sort()
        fetchDatesByCode.set(quote.code, merged)
      }
    } else if (quote.market === 'SZ' && prevGaps?.szseEmptyDates?.length) {
      const dates = fetchDatesByCode.get(quote.code) ?? []
      // 只重试“成立以来”的日期：上市前的日期永远无数据，不能当作未发布反复补抓
      const earliestKnown = histories.get(quote.code)?.[0]?.date
      const retryDates = prevGaps.szseEmptyDates.filter(
        (d) => isTradingWeekday(d) && (!earliestKnown || d >= earliestKnown),
      )
      const merged = [...new Set([...retryDates, ...dates])].sort()
      fetchDatesByCode.set(quote.code, merged)
    }
  }

  const shCodes = picks
    .map(({ quote }) => quote)
    .filter((quote) => quote.market === 'SH')
    .map((quote) => quote.code)
  const shDates = [
    ...new Set(shCodes.flatMap((code) => fetchDatesByCode.get(code) ?? [])),
  ].sort()
  if (shCodes.length && shDates.length) {
    const { points: fetched, failedDates, emptyDates } = await fetchSseDailyShares(shCodes, shDates)
    for (const code of shCodes) {
      histories.set(
        code,
        mergeOfficialPoints(histories.get(code) ?? [], fetched.get(code) ?? []),
      )
    }
    if (failedDates.length || emptyDates.length) {
      for (const code of shCodes)
        gaps.set(code, {
          ...(failedDates.length ? { sseFailedDates: failedDates } : {}),
          ...(emptyDates.length ? { sseEmptyDates: emptyDates } : {}),
        })
    }
    console.log(
      `上交所 ETF 日份额：${shCodes.length} 只，查询 ${shDates.length} 个交易日，失败 ${failedDates.length} 日，未发布 ${emptyDates.length} 日`,
    )
  }

  const szQuotes = picks
    .map(({ quote }) => quote)
    .filter((quote) => quote.market === 'SZ')
  let szseStreak = 0
  for (const [szIndex, quote] of szQuotes.entries()) {
    const dates = fetchDatesByCode.get(quote.code) ?? []
    if (!dates.length) continue
    // 深交所接口整体不可用时（连续两只 ETF 全部区间失败），跳过剩余深市 ETF 并记下缺口，
    // 避免「每只 × 每段」反复重试把一次抓取拖到几十分钟。
    if (szseStreak >= 2) {
      gaps.set(quote.code, {
        szseFailedRanges: [`${dates[0]}..${dates[dates.length - 1]}`],
      })
      console.warn(
        `深交所 ETF 份额接口疑似不可用，跳过 ${quote.code}（剩余 ${szQuotes.length - szIndex} 只深市 ETF）`,
      )
      continue
    }
    const { points: fetched, failedRanges, fetchedDates } = await fetchSzseDailyShares(
      quote.code,
      dates[0]!,
      dates[dates.length - 1]!,
    )
    szseStreak = fetched.length === 0 && failedRanges.length > 0 ? szseStreak + 1 : 0
    histories.set(
      quote.code,
      mergeOfficialPoints(histories.get(quote.code) ?? [], fetched),
    )

    // 补抓上次 SZSE 失败区间
    const prevGaps = previous?.etfs.find((e) => e.code === quote.code)?.source.shareFetchGaps
    if (prevGaps?.szseFailedRanges?.length) {
      for (const range of prevGaps.szseFailedRanges) {
        const [start, end] = range.split('..').map((s) => s?.replace(/ p\d+$/, ''))
        if (start && end) {
          const { points: gapPoints, fetchedDates: gapFetched } =
            await fetchSzseDailyShares(quote.code, start, end)
          histories.set(quote.code, mergeOfficialPoints(histories.get(quote.code) ?? [], gapPoints))
          for (const d of gapFetched) fetchedDates.add(d)
        }
      }
    }

    // 请求了但未返回的交易日 = 份额尚未发布（与 HTTP 失败的 failedRanges 区分）；
    // 落在失败区间内的日期属于抓取失败，不应计为「未发布」。
    const failedSpans = failedRanges.map((range) =>
      range.split(' ')[0]!.split('..'),
    )
    const inFailedRange = (date: string) =>
      failedSpans.some(([s, e]) => !!s && !!e && date >= s && date <= e)
    // 仅统计“有数据以来”的未发布日期：基金上市前（如 159352 于 2024-10-14 上市，
    // 回填窗口却从 2024-01-02 开始）本就没有份额，不能算作未发布缺口。
    const earliestKnown = histories.get(quote.code)?.[0]?.date
    const szseEmptyDates = dates.filter(
      (date) =>
        !fetchedDates.has(date) &&
        !inFailedRange(date) &&
        (!earliestKnown || date >= earliestKnown),
    )
    const gap: { szseFailedRanges?: string[]; szseEmptyDates?: string[] } = {}
    if (failedRanges.length) gap.szseFailedRanges = failedRanges
    if (szseEmptyDates.length) gap.szseEmptyDates = szseEmptyDates
    if (Object.keys(gap).length) gaps.set(quote.code, gap)
    console.log(
      `深交所 ETF 日份额：${quote.code} 共 ${histories.get(quote.code)?.length ?? 0} 条，失败 ${failedRanges.length} 段，未发布 ${szseEmptyDates.length} 日`,
    )
  }

  return { histories, gaps }
}

async function buildEtfSnapshot(
  category: (typeof CATEGORIES)[number],
  quote: EtfQuote,
  officialDailyShares: OfficialDailySharePoint[],
  previous?: EtfSnapshot,
  shareFetchGaps?: { sseFailedDates?: string[]; sseEmptyDates?: string[]; szseFailedRanges?: string[]; szseEmptyDates?: string[] },
  turnoverHistoryMerged?: TurnoverPoint[],
  rank = 0,
): Promise<EtfSnapshot> {
  const code = quote.code
  // rank 0 为该类规模最大（主监测）；同类补充监测用「类别·代码」区分序列名
  const displayName = rank === 0 ? category.name : `${category.name}·${code}`
  console.log(`\n→ ${displayName} ${code} ${quote.name}`)

  // 先拿定期份额、净值与持有人结构：定期总份额是校验持有人报告是否自洽（反推总份额 vs 官方）
  // 的依据；持有人结构的机构占比是汇金持仓的硬上限。
  // 新浪 tabsdcyr 实测同一日期标签会随机返回不同报告期快照，必须过滤。
  const [scaleHistoryFetched, navHistoryFetched, holderStructureFetched] =
    await Promise.all([
      fetchScaleHistory(code),
      fetchNavHistory(code, NAV_FETCH_PAGES),
      fetchHolderStructure(code).catch((e) => {
        console.warn(`  holderStructure ${code} 抓取失败:`, e)
        return []
      }),
    ])
  const periodicScaleHistory =
    scaleHistoryFetched.length > 0
      ? scaleHistoryFetched
      : (previous?.scaleHistory ?? []).filter(
          (point) => point.frequency !== 'daily',
        )
  const officialTotals = new Map<string, number>()
  for (const point of periodicScaleHistory) {
    if (point.totalSharesYi > 0 && !officialTotals.has(point.date)) {
      officialTotals.set(point.date, point.totalSharesYi)
    }
  }
  const { reports: holderReportsFetched, stats: holderStats } =
    await fetchAllHolderReports(code, 12, (report) => {
      const total = officialTotals.get(report.reportDate)
      return total != null && isHolderReportConsistent(report, total)
    })
  const holderStructure =
    holderStructureFetched.length > 0
      ? holderStructureFetched
      : previous?.holderStructure ?? []

  const holdersFromCache =
    holderReportsFetched.length === 0 && (previous?.holderReports.length ?? 0) > 0
  const rawHolderReports = holdersFromCache
    ? previous?.holderReports ?? []
    : holderReportsFetched
  const holderReports = dedupeHolderReports(rawHolderReports)
  const holdersHistoryDeduplicated =
    holderReports.length < rawHolderReports.length ||
    previous?.source.holdersHistoryDeduplicated === true
  const navHistory =
    navHistoryFetched.length > 0
      ? navHistoryFetched
      : previous?.navHistory ?? []
  const scaleHistory = mergeScaleHistory(
    periodicScaleHistory,
    officialDailyShares,
    navHistory,
  )

  console.log(
    `  holders=${holderReports.length}${holdersFromCache ? ' (cache)' : ''} scale=${scaleHistory.length} daily=${officialDailyShares.length} nav=${navHistory.length} structure=${holderStructure.length} validation=${JSON.stringify(holderStats)}`,
  )

  const disclosedHuijinHistory = buildHuijinHistory(holderReports, navHistory)
  const huijinEstimateHistory = buildHuijinEstimate(
    scaleHistory,
    holderReports,
    navHistory,
    holderStructure,
  )
  const huijinHistory = disclosedHuijinHistory
  const latestHuijin =
    disclosedHuijinHistory.length > 0
      ? disclosedHuijinHistory[disclosedHuijinHistory.length - 1]
      : null

  // tdx 换手率历史回填：用 tdx ETF 日 K 成交量 + 本函数已合并的 scaleHistory
  // 回算场内换手率，一次性回填 turnoverHistory，解决「只能接入日起积累」痛点。
  // tdx 不可用或无份额覆盖返回空，与现有快照积累逻辑完全兼容。
  // 优先级：tdx 回填覆盖旧积累与当日快照（统一 tdx 口径，避免新旧换手率口径混用）；
  // mergeTurnoverHistory 后者覆盖前者。tdx 不可达时 tdxBackfill 为空，
  // 退化为原 turnoverHistoryMerged，与改动前行为一致。
  const tdxBackfill = tdxModule && tdxAvailable
    ? await tdxModule.fetchTdxTurnoverBackfill(
        code,
        scaleHistory.map((p) => ({ date: p.date, totalSharesYi: p.totalSharesYi })),
      )
    : []
  const turnoverHistory = mergeTurnoverHistory(
    turnoverHistoryMerged ?? [],
    tdxBackfill,
  )

  return slimEtfSnapshot({
    category: category.id,
    categoryName: displayName,
    code,
    name: quote.name,
    market: quote.market,
    quote,
    isLargest: rank === 0,
    scaleHistory,
    navHistory,
    holderReports,
    holderStructure,
    huijinHistory,
    latestHuijin,
    huijinEstimateHistory,
    turnoverHistory,
    source: {
      holders:
        '新浪财经 FundPageInfoService.tabsdcyr（基金年报/半年报十大持有人），逐期用官方定期总份额反推校验',
      scale:
        '上交所/深交所 ETF 规模（每日总份额）+ 天天基金 FundArchivesDatas type=gmbd（定期净资产）',
      quote: '东方财富 push2 / push2delay clist 完整分页（按 ETF 总市值选取）',
      huijinEstimate:
        '情景口径：下界从最近披露汇金份额起逐日累加交易所总份额净变化（份额变动全归因汇金）；上界维持最近披露汇金占比不变，且不超过机构持有上限（最近报告期机构份额 + 报告期后净流入放大，天天基金 cyrjg）；展示值取情景加权（下界 2/3 + 上界 1/3）。两者是情景假设而非严格边界，估算不代表汇金实际持仓。',
      holdersFromCache,
      holdersHistoryDeduplicated,
      holdersValidation: holderStats,
      holdersFetchedAt: holdersFromCache
        ? previous?.source.fetchedAt
        : new Date().toISOString(),
      shareFetchGaps: shareFetchGaps
        ? shareFetchGaps
        : undefined,
      fetchedAt: new Date().toISOString(),
    },
  })
}

interface MarketActiveCapResolution {
  history: MarketActiveCapPoint[]
  quality: MarketActiveCapQuality
}

export async function resolveMarketActiveCapHistory(
  previous: DashboardData | null,
): Promise<MarketActiveCapResolution> {
  const warnings: string[] = []

  // 通达信(tdx) 主源：直连行情服务器，不受东财 HTTP 路径封禁影响，
  // 翻页可拉到 2013 年（~2800 点），且成交额与东财缓存 99.96% 匹配。
  // 连不上（CI 环境 / 公网受限）或 node-tdx-market 未安装时静默降级东财，不记入 warnings。
  if (tdxModule) {
    try {
      const history = await tdxModule.fetchTdxMarketActiveCapHistory()
      if (history.length === 0) {
        throw new Error('tdx 返回空的 0AMV 序列')
      }
      return {
        history,
        quality: {
          source: 'tdx',
          asOf: history.at(-1)?.date ?? null,
          isPartial: false,
          warning: null,
        },
      }
    } catch (error) {
      // tdx 不可达（CI / 网络受限）属预期，降级东财而非告警
      tdxAvailable = false
      console.log('tdx 0AMV 主源不可用，降级东财历史日线:', error instanceof Error ? error.message : error)
    }
  }

  try {
    const history = await fetchMarketActiveCapHistory()
    if (history.length === 0) {
      throw new Error('东方财富历史日线返回空的 0AMV 序列')
    }
    return {
      history,
      quality: {
        source: 'eastmoney-history',
        asOf: history.at(-1)?.date ?? null,
        isPartial: false,
        warning: null,
      },
    }
  } catch (error) {
    warnings.push('东方财富历史日线不可用')
    console.warn('中证全指 0AMV 日线抓取失败，进入备用链', error)
  }

  // 腾讯指数日线备用源：东财 push2/push2his 对 OrangePi 长期返回 TCP RST，
  // 腾讯同网络可达且收盘价/成交额与东财缓存逐日一致，作为第二历史源。
  try {
    const history = await fetchTencentMarketActiveCapHistory()
    if (history.length === 0) {
      throw new Error('腾讯历史日线返回空的 0AMV 序列')
    }
    return {
      history,
      quality: {
        source: 'tencent-history',
        asOf: history.at(-1)?.date ?? null,
        isPartial: false,
        warning: warnings.join('；') || null,
      },
    }
  } catch (error) {
    warnings.push('腾讯历史日线不可用')
    console.warn('腾讯指数 0AMV 日线抓取失败，继续备用链', error)
  }

  const tushareToken = process.env.TUSHARE_TOKEN?.trim()
  const tushareFallbackEnabled = process.env.TUSHARE_FALLBACK === '1'
  if (tushareToken && tushareFallbackEnabled) {
    try {
      console.log('尝试 Tushare index_daily 0AMV 备用数据源')
      const history = buildMarketActiveCapHistory(
        await fetchTushareMarketSeries(tushareToken),
      )
      if (history.length === 0) {
        throw new Error('Tushare 返回空的 0AMV 序列')
      }
      return {
        history,
        quality: {
          source: 'tushare-history',
          asOf: history.at(-1)?.date ?? null,
          isPartial: false,
          warning: warnings.join('；'),
        },
      }
    } catch (error) {
      warnings.push('Tushare 备用源不可用')
      console.warn('Tushare 0AMV 备用数据源失败，继续尝试最新指数快照', error)
    }
  }

  try {
    const history = await fetchLatestMarketActiveCapHistory(
      previous?.marketActiveCapHistory ?? [],
    )
    return {
      history,
      quality: {
        source: 'latest-snapshot',
        asOf: history.at(-1)?.date ?? null,
        isPartial: true,
        warning: warnings.join('；'),
      },
    }
  } catch (error) {
    warnings.push('最新指数快照不可用')
    console.warn('东财最新指数快照失败，尝试腾讯最新快照', error)
  }

  try {
    const history = await fetchTencentLatestMarketActiveCapHistory(
      previous?.marketActiveCapHistory ?? [],
    )
    return {
      history,
      quality: {
        source: 'tencent-snapshot',
        asOf: history.at(-1)?.date ?? null,
        isPartial: true,
        warning: warnings.join('；'),
      },
    }
  } catch (error) {
    warnings.push('腾讯最新快照不可用，沿用上次缓存')
    console.warn('腾讯最新快照也失败，将沿用上次快照', error)
  }

  const history = previous?.marketActiveCapHistory ?? []
  return {
    history,
    quality: {
      source: 'cache',
      asOf: history.at(-1)?.date ?? null,
      isPartial: false,
      warning: warnings.join('；'),
    },
  }
}

// 全局看门狗：12 分钟无进度则强制退出，防止数据源卡死导致进程永不结束。
// 每次 console.log/warn/error 都会重置计时器，只要脚本在输出日志就不会误杀。
const WATCHDOG_MS = 12 * 60 * 1000
let lastActivity = Date.now()
const origLog = console.log.bind(console)
const origWarn = console.warn.bind(console)
const origError = console.error.bind(console)
const touch = () => { lastActivity = Date.now() }
console.log = (...args: unknown[]) => { touch(); origLog(...args) }
console.warn = (...args: unknown[]) => { touch(); origWarn(...args) }
console.error = (...args: unknown[]) => { touch(); origError(...args) }
const watchdog = setInterval(() => {
  const idle = Date.now() - lastActivity
  if (idle > WATCHDOG_MS) {
    origError(`[watchdog] ${Math.round(idle / 1000)}s 无进度，强制退出（数据源可能卡死）`)
    process.exit(1)
  }
}, 30_000)

async function main() {
  const previous = await loadPreviousDashboard()
  if (previous) {
    console.log(`发现上次快照 ${previous.updatedAt}，接口无有效报告时将保留该数据`)
  }

  // 中信席位：python 子进程最先启动（并行），主流程继续抓其他数据源；
  // 组装快照前有界等待（CITIC_WAIT_MINUTES，默认 8 分钟），超时/失败沿用缓存。
  // python 侧每 60s 输出心跳日志，喂看门狗，避免静默长回填被 12min 看门狗误杀。
  let citicPositionHistory: CiticPositionPoint[] = previous?.citicPositionHistory ?? []
  let citicPositionQuality: CiticPositionQuality =
    previous?.citicPositionQuality ?? unavailableCiticQuality('未接入中信持仓数据源')
  const tushareToken = process.env.TUSHARE_TOKEN?.trim()
  const citicWaitMinutes = Math.min(Math.max(Number(process.env.CITIC_WAIT_MINUTES ?? 8), 1), 11)
  let citicError: unknown = null
  const citicPromise: Promise<CiticPositionPoint[]> = (
    tushareToken
      ? fetchCiticPositionHistory(tushareToken)
      : fetchCiticPositionHistoryCffex(previous?.citicPositionHistory ?? [], {
          timeoutMs: citicWaitMinutes * 60_000,
        })
  ).catch((error) => {
    citicError = error
    return []
  })

  console.log('抓取 ETF 全市场行情…')
  const [universeFetched, marketActiveCapResolution] = await Promise.all([
    fetchEtfUniverse(),
    resolveMarketActiveCapHistory(previous),
  ])
  const marketActiveCapFetched = marketActiveCapResolution.history
  const previousQuotes = new Map(previous?.etfs.map((etf) => [etf.code, etf.quote]) ?? [])
  const universe = universeFetched.map((quote) =>
    mergeQuoteWithPrevious(quote, previousQuotes.get(quote.code)),
  )
  const marketActiveCapHistory = marketActiveCapFetched
  console.log(`共 ${universe.length} 只 ETF`)
  console.log(`0AMV 市场日线 ${marketActiveCapHistory.length} 条`)

  console.log('抓取沪深两融市场合计…')
  let marginHistory = previous?.marginHistory ?? []
  try {
    const fetched = await fetchMarginHistory()
    marginHistory = fetched
    console.log(
      `两融历史 ${fetched.length} 日（${fetched[0]!.date} → ${fetched.at(-1)!.date}）`,
    )
  } catch (error) {
    console.warn('两融抓取失败，沿用上次快照', error)
  }

  // 中信席位：等待并行中的 python/Tushare 抓取（有界，超时由子进程定时器保证）
  console.log(
    tushareToken
      ? '等待中信期货持仓（Tushare）…'
      : `等待中信期货持仓（中金所官网/Python，并行中，预算 ${citicWaitMinutes} 分钟）…`,
  )
  try {
    const fetched = await citicPromise
    if (fetched.length > 0 || citicPositionHistory.length === 0) {
      citicPositionHistory = fetched
    }
    const citicDays = new Set(citicPositionHistory.map((p) => p.date)).size
    const historyStart = citicPositionHistory[0]?.date ?? null
    citicPositionQuality = {
      source: tushareToken ? 'tushare' : 'cffex',
      asOf: citicPositionHistory.at(-1)?.date ?? null,
      warning:
        citicDays > 0 && citicDays < 120
          ? `历史仅 ${citicDays} 个交易日（${historyStart} 起），长周期对比不可用`
          : null,
      historyStart,
    }
    console.log(`中信会员持仓 ${citicPositionHistory.length} 条，截止 ${citicPositionQuality.asOf}，起点 ${historyStart}`)
  } catch (error) {
    const warning = error instanceof Error ? error.message : String(error)
    citicPositionQuality = {
      source: citicPositionHistory.length > 0 ? 'cache' : 'unavailable',
      asOf: citicPositionHistory.at(-1)?.date ?? null,
      warning: `本次抓取失败：${warning}`,
      historyStart: citicPositionHistory[0]?.date ?? null,
    }
    console.warn('中信会员持仓抓取失败，沿用上次快照', error)
  }

  // 板块日线要打数十个 push2his 请求，与 0AMV 同域名。必须等 0AMV 完成后再串行
  // 发起，否则叠加的请求量会触发东财域名级限流，把 0AMV 一起拖失败。
  console.log('抓取行业板块日线…')
  const sectorTrendFetched = await fetchSectorTrend()
  // 抓取失败时沿用上次快照，避免题材主线判定因单次网络故障整体消失；
  // 抓到了但覆盖不足（如熔断后只入库十几只）同样沿用上次更完整的快照，
  // 否则 16 只板块算出的分化度/龙头会被当成 72 只口径的结论展示。
  let sectorTrend = sectorTrendFetched ?? previous?.sectorTrend ?? null
  let sectorStale = false
  if (
    sectorTrendFetched &&
    previous?.sectorTrend &&
    sectorTrendFetched.sectors.length < MIN_SECTOR_COUNT &&
    previous.sectorTrend.sectors.length > sectorTrendFetched.sectors.length
  ) {
    console.warn(
      `行业板块仅 ${sectorTrendFetched.sectors.length} 只（< ${MIN_SECTOR_COUNT}），沿用上次更完整的 ${previous.sectorTrend.sectors.length} 只快照`,
    )
    sectorTrend = previous.sectorTrend
    sectorStale = true
  } else if (!sectorTrendFetched && previous?.sectorTrend) {
    sectorStale = true
  }
  const sectorCoverage = sectorTrend?.sectors.length ?? 0
  const sectorTrendQuality: SectorTrendQuality = {
    fetchedAt: sectorTrend?.fetchedAt ?? null,
    coverage: sectorCoverage,
    expected: EXPECTED_SECTOR_COUNT,
    stale: sectorStale,
    warning: sectorStale
      ? `板块抓取失败或覆盖不足，沿用 ${sectorTrend?.fetchedAt?.slice(0, 10) ?? '上次'} 的 ${sectorCoverage}/${EXPECTED_SECTOR_COUNT} 只快照`
      : sectorCoverage < MIN_SECTOR_COUNT
        ? `板块仅入库 ${sectorCoverage}/${EXPECTED_SECTOR_COUNT} 只，题材主线结论不可与标定口径比较`
        : null,
  }
  console.log(
    `行业板块质量: coverage=${sectorCoverage}/${EXPECTED_SECTOR_COUNT} stale=${sectorStale}` +
      (sectorTrendQuality.warning ? ` warning=${sectorTrendQuality.warning}` : ''),
  )

  const picked = await pickLargestPerCategory(universe)
  for (const p of picked) {
    console.log(
      `  选中 ${p.rank === 0 ? '主监测' : `补充#${p.rank}`} ${p.category.name}: ${p.quote.code} ${p.quote.name} 市值=${((p.quote.marketCap ?? 0) / 1e8).toFixed(2)} 亿`,
    )
  }

  // 场内换手率快照：6 只一包，一次 ulist 请求；失败不阻塞主流程
  const turnoverAsOf = marketActiveCapHistory.at(-1)?.date ?? null
  const turnoverSnapshot = turnoverAsOf
    ? await fetchTurnoverSnapshot(
        picked.map((p) => p.quote.code),
        turnoverAsOf,
      )
    : new Map<
        string,
        { date: string; turnoverPct: number | null; amountYuan: number | null }
      >()
  console.log(
    `场内换手率快照 ${turnoverSnapshot.size}/${picked.length} 只（asOf=${turnoverAsOf ?? '无交易日'}）`,
  )
  for (const p of picked) {
    const t = turnoverSnapshot.get(p.quote.code)
    if (t) {
      p.quote.turnoverPct = t.turnoverPct
      p.quote.amountYuan = t.amountYuan
    }
  }

  console.log('抓取交易所 ETF 每日总份额…')
  const { histories: officialShareHistories, gaps: shareFetchGaps } =
    await fetchOfficialShareHistories(
      picked,
      previous,
      mergeTradingDates(
        marketActiveCapHistory.map((point) => point.date),
        previous?.etfs.flatMap((etf) => etf.navHistory.map((point) => point.date)) ?? [],
      ),
    )

  const etfs: EtfSnapshot[] = []
  for (const p of picked) {
    try {
      const snap = await buildEtfSnapshot(
        p.category,
        p.quote,
        officialShareHistories.get(p.quote.code) ?? [],
        previous?.etfs.find((e) => e.code === p.quote.code),
        shareFetchGaps.get(p.quote.code),
        mergeTurnoverHistory(
          previous?.etfs.find((e) => e.code === p.quote.code)?.turnoverHistory ?? [],
          turnoverSnapshot.has(p.quote.code)
            ? [turnoverSnapshot.get(p.quote.code)!]
            : [],
        ),
        p.rank,
      )
      etfs.push(snap)
      await sleep(300)
    } catch (e) {
      console.error(`失败 ${p.quote.code}`, e)
    }
  }

  let totalMv: number | null = 0
  let latestReport: string | null = null
  const mvByReport = new Map<string, { marketValue: number; etfCount: number }>()
  for (const e of etfs) {
    if (e.latestHuijin?.marketValue != null && totalMv != null) {
      totalMv += e.latestHuijin.marketValue
    }
    if (e.latestHuijin?.marketValue != null) {
      const bucket = mvByReport.get(e.latestHuijin.reportDate) ?? {
        marketValue: 0,
        etfCount: 0,
      }
      bucket.marketValue += e.latestHuijin.marketValue
      bucket.etfCount += 1
      mvByReport.set(e.latestHuijin.reportDate, bucket)
    }
    if (
      e.latestHuijin &&
      (!latestReport ||
        e.latestHuijin.reportDate > latestReport)
    ) {
      latestReport = e.latestHuijin.reportDate
    }
  }
  const byReportDate = [...mvByReport.entries()]
    .map(([reportDate, bucket]) => ({ reportDate, ...bucket }))
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate))

  const latestActiveCap = marketActiveCapHistory.at(-1)

  const dashboard: DashboardData = {
    updatedAt: new Date().toISOString(),
    categories: CATEGORIES,
    etfs,
    marketActiveCapHistory,
    marketActiveCapSource:
      '指南针 0AMV（活筹指数）公开近似公式：SMA(沪深两市成交额,10,1) × 中证全指收盘 / 前5日中证全指均值；价格代理为中证全指 000985，成交额为上证综指 000001 与深证成指 399001 日成交额之和。历史日线主源为东方财富（push2his），被限流时自动回退腾讯证券指数日线（newfqkline，收盘价与成交额和东财逐日一致）；最新交易日缺失时可用腾讯行情快照补齐。指南针原版算法未公开，本序列用于观察方向和趋势，不等同于 ETF 份额、基金净资产或官方 0AMV 绝对值。',
    marketActiveCapQuality: marketActiveCapResolution.quality,
    marginHistory,
    citicPositionHistory,
    citicPositionQuality,
    sectorTrend,
    sectorTrendQuality,
    summary: {
      totalHuijinMarketValue: totalMv,
      byReportDate,
      latestActiveCapYi: latestActiveCap?.activeCapYi ?? null,
      latestActiveCapDate: latestActiveCap?.date ?? null,
      etfCount: etfs.length,
      latestReportDate: latestReport,
    },
  }

  const payload = serializeDashboard(dashboard)
  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(OUT_FILE, payload, 'utf-8')
  await mkdir(join(ROOT, 'public'), { recursive: true })
  await writeFile(join(ROOT, 'public', 'dashboard.json'), payload, 'utf-8')
  console.log(`\n✓ 已写入 ${OUT_FILE}`)
  console.log(
    `  最近披露汇金合计估值: ${totalMv != null ? (totalMv / 1e8).toFixed(2) + ' 亿元' : 'N/A'}`,
  )
  console.log('')
  console.log(formatCompletenessReport(dashboard))
  clearInterval(watchdog)
  console.log = origLog
  console.warn = origWarn
  console.error = origError
}

main()
  .then(() => {
    // 主流程完成后显式退出：tdx 等数据源的 socket 会吊住事件循环，
    // 不退出的话 server 端 runFetch 永不 resolve，refresh 状态卡在 fetching
    process.exit(0)
  })
  .catch((e) => {
    clearInterval(watchdog)
    origError(e)
    process.exit(1)
  })
