/**
 * 0AMV 备用数据源：腾讯证券指数日线 / 最新快照。
 *
 * 东财 push2his / push2 会对单 IP 长时间返回 TCP RST（实测 OrangePi 连续多日
 * `000`），导致 0AMV 一直沿用旧缓存。腾讯 `newfqkline` 与 `qt.gtimg.cn`
 * 在同一网络下可达，且收盘价、成交额与东财缓存逐日一致（2026-08 ~ 2026-12 核对 0 差异）。
 *
 * 单位说明：腾讯日线第 9 列（下标 8）与快照第 38 列（下标 37）均为成交额「万元」，
 * 这里统一换算成「元」，与 `buildMarketActiveCapHistory` 的 `amount / 1e8` 口径一致。
 */
import type { MarketActiveCapPoint } from '../../shared/types'
import { buildMarketActiveCapHistory, type MarketBar } from './eastmoney'
import { appendLatestMarketActiveCapHistory } from './market-latest'
import { fetchJson, fetchText, sleep } from './http'

const KLINE_URL =
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get'
const QUOTE_URL = 'https://qt.gtimg.cn/q='
const KLINE_REFERER = 'https://gu.qq.com/'

/** 与东财主源保持同一起点，便于两源输出可直接替换。 */
const HISTORY_BEGIN = '2015-01-01'
/** 单页条数。实测 1600 正常、3200 返回异常结构，取 800 稳妥。 */
const PAGE_BARS = 800
const MAX_PAGES = 8

/** 顺序必须是 [价格代理 000985, 沪市成交额 000001, 深市成交额 399001]。 */
const SPECS = [
  { sym: 'sh000985', label: '中证全指' },
  { sym: 'sh000001', label: '上证指数' },
  { sym: 'sz399001', label: '深证成指' },
] as const

interface TencentKlineEntry {
  day?: unknown[][]
  qfqday?: unknown[][]
}

interface TencentKlineResponse {
  code?: number
  msg?: string
  data?: Record<string, TencentKlineEntry> | unknown[] | null
}

function prevDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

/** 解析腾讯 `newfqkline` 行：`[日期, 开, 收, 高, 低, 量, {}, 换手, 成交额(万元), ...]`。 */
export function parseTencentKlineRows(rows: unknown[]): MarketBar[] {
  const bars: MarketBar[] = []
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const date = String(row[0] ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const close = Number(row[2])
    const amountWan = Number(row[8])
    if (!Number.isFinite(close) || close <= 0) continue
    if (!Number.isFinite(amountWan) || amountWan <= 0) continue
    bars.push({ date, close, amount: amountWan * 1e4 })
  }
  return bars
}

/** 解析 `qt.gtimg.cn` 单行：`v_sh000985="1~名称~代码~现价~昨收~...~时间~...~成交额(万元)~..."`。 */
export function parseTencentQuoteLine(line: string): MarketBar | null {
  const match = line.match(/="([^"]*)"/)
  if (!match) return null
  const fields = match[1]!.split('~')
  if (fields.length < 38) return null
  const close = Number(fields[3])
  const timestamp = fields[30] ?? ''
  const amountWan = Number(fields[37])
  if (!Number.isFinite(close) || close <= 0) return null
  if (!Number.isFinite(amountWan) || amountWan <= 0) return null
  if (!/^\d{14}$/.test(timestamp)) return null
  const date = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`
  return { date, close, amount: amountWan * 1e4 }
}

/** 按结束日期向前翻页，抓取单只指数从 HISTORY_BEGIN 起的完整日线。 */
export async function fetchTencentIndexBars(
  sym: string,
  options: { begin?: string; pageBars?: number; maxPages?: number } = {},
): Promise<MarketBar[]> {
  const begin = options.begin ?? HISTORY_BEGIN
  const pageBars = options.pageBars ?? PAGE_BARS
  const maxPages = options.maxPages ?? MAX_PAGES
  const byDate = new Map<string, MarketBar>()
  let end = ''
  for (let page = 0; page < maxPages; page++) {
    const url = `${KLINE_URL}?param=${sym},day,,${end},${pageBars},qfq`
    const json = await fetchJson<TencentKlineResponse>(url, KLINE_REFERER)
    const data = json.data
    if (!data || Array.isArray(data)) {
      throw new Error(`腾讯指数日线 ${sym} 返回异常结构`)
    }
    const entry = data[sym]
    const rows = entry?.day ?? entry?.qfqday ?? []
    const bars = parseTencentKlineRows(rows)
    if (bars.length === 0) break
    let oldest = ''
    for (const bar of bars) {
      if (!byDate.has(bar.date)) byDate.set(bar.date, bar)
      if (!oldest || bar.date < oldest) oldest = bar.date
    }
    if (oldest <= begin) break
    const nextEnd = prevDate(oldest)
    if (nextEnd === end) break
    end = nextEnd
    await sleep(120)
  }
  return [...byDate.values()]
    .filter((bar) => bar.date >= begin)
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function fetchTencentMarketActiveCapHistory(): Promise<MarketActiveCapPoint[]> {
  const series: MarketBar[][] = []
  for (const spec of SPECS) {
    if (series.length > 0) await sleep(150)
    series.push(await fetchTencentIndexBars(spec.sym))
  }
  const history = buildMarketActiveCapHistory(series)
  if (history.length === 0) {
    throw new Error('腾讯三条指数日线没有公共交易日，0AMV 序列为空')
  }
  return history
}

export async function fetchTencentLatestMarketActiveCapHistory(
  previous: MarketActiveCapPoint[],
): Promise<MarketActiveCapPoint[]> {
  const text = await fetchText(
    `${QUOTE_URL}${SPECS.map((spec) => spec.sym).join(',')}`,
    KLINE_REFERER,
  )
  const lines = text
    .split(';')
    .map((line) => line.trim())
    .filter(Boolean)
  const bars: MarketBar[] = []
  for (const spec of SPECS) {
    const line = lines.find((item) => item.includes(`v_${spec.sym}=`))
    const bar = line ? parseTencentQuoteLine(line) : null
    if (!bar) throw new Error(`腾讯最新指数快照缺少 ${spec.sym}`)
    bars.push(bar)
  }
  return appendLatestMarketActiveCapHistory(previous, bars)
}
