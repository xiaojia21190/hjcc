<script setup lang="ts">
import { computed } from 'vue'
import type { DashboardData } from '../../shared/types'
import { estimateRangeYi } from '../utils/estimateDisplay'

const props = defineProps<{
  data: DashboardData
}>()

type QualityTone = 'ok' | 'partial' | 'warn'

function marketSourceLabel(source?: string): string {
  switch (source) {
    case 'tdx':
      return '通达信历史日线'
    case 'eastmoney-history':
      return '东财历史日线'
    case 'tencent-history':
      return '腾讯历史日线（备用源）'
    case 'tushare-history':
      return 'Tushare 历史日线'
    case 'latest-snapshot':
      return '东财最新快照'
    case 'tencent-snapshot':
      return '腾讯最新快照（备用源）'
    case 'cache':
      return '上次缓存'
    default:
      return '旧快照（来源未记录）'
  }
}

const items = computed(() => {
  const etfs = props.data.etfs
  const total = etfs.length
  const latestMarket = props.data.marketActiveCapHistory.at(-1)
  const latestEtfDate = etfs
    .map((etf) => etf.navHistory.at(-1)?.date)
    .filter((date): date is string => !!date)
    .sort()
    .at(-1)
  const latestSectorDate = props.data.sectorTrend?.dates.at(-1)
  const latestReferenceDate = [latestEtfDate, latestSectorDate]
    .filter((date): date is string => !!date)
    .sort()
    .at(-1)
  const marketDateLag =
    latestMarket != null &&
    latestReferenceDate != null &&
    latestMarket.date < latestReferenceDate
  const marketQuality = props.data.marketActiveCapQuality
  const quoteCount = etfs.filter(
    (etf) => etf.quote?.price != null && etf.quote.marketCap != null,
  ).length
  const dailyShareCovered = etfs.filter((etf) =>
    etf.scaleHistory.some((point) => point.frequency === 'daily'),
  ).length
  const dailyShareDates = etfs
    .map((etf) =>
      etf.scaleHistory.filter((point) => point.frequency === 'daily').at(-1)?.date,
    )
    .filter((date): date is string => !!date)
  const sortedShareDates = [...dailyShareDates].sort()
  const latestDailyShareDate = sortedShareDates.at(-1) ?? null
  const earliestDailyShareDate = sortedShareDates[0] ?? null
  // 个别 ETF（如深交所）官方份额发布滞后时，最新日期会掩盖差异，需如实暴露
  const shareDateLag =
    latestDailyShareDate != null &&
    earliestDailyShareDate != null &&
    earliestDailyShareDate !== latestDailyShareDate
  const laggingShareEtfs = etfs
    .map((etf) => ({
      code: etf.code,
      market: etf.market,
      last: etf.scaleHistory.filter((point) => point.frequency === 'daily').at(-1)?.date,
    }))
    .filter(
      (item) =>
        item.last != null &&
        latestDailyShareDate != null &&
        item.last < latestDailyShareDate,
    )
  const laggingShareCodes = laggingShareEtfs.map((item) => item.code)
  // 深市份额按 T+1 发布，只落后最新交易日几天属正常发布时滞，不是抓取缺口
  const shareLagIsSzseDelay =
    laggingShareEtfs.length > 0 &&
    laggingShareEtfs.every((item) => item.market === 'SZ') &&
    latestDailyShareDate != null &&
    earliestDailyShareDate != null &&
    (new Date(`${latestDailyShareDate}T00:00:00Z`).getTime() -
      new Date(`${earliestDailyShareDate}T00:00:00Z`).getTime()) /
      86_400_000 <=
      4
  const missingShareCodes = etfs
    .filter(
      (etf) => !etf.scaleHistory.some((point) => point.frequency === 'daily'),
    )
    .map((etf) => etf.code)
  // 份额整体滞后于市场交易日轴：交易所 T 日份额发布晚于收盘行情，
  // 抓取早于发布时机或当日未发布时，最新 daily 日期会落后于行情末尾日。
  const marketLastDate = latestMarket?.date ?? null
  const shareMarketLag =
    latestDailyShareDate != null &&
    marketLastDate != null &&
    latestDailyShareDate < marketLastDate
  const disclosed = etfs.filter((etf) => etf.latestHuijin != null).length
  const cached = etfs.filter((etf) => etf.source.holdersFromCache).length
  const noReportCodes = etfs
    .filter((etf) => etf.holderReports.length === 0)
    .map((etf) => etf.code)
  const noHuijinCodes = etfs
    .filter(
      (etf) => etf.holderReports.length > 0 && etf.latestHuijin == null,
    )
    .map((etf) => etf.code)
  const anchoredEtfs = etfs.filter((etf) =>
    etf.huijinEstimateHistory.some((p) => p.estimateMethod === 'anchored'),
  )
  const lowResEtfs = anchoredEtfs.filter((etf) => {
    const last = [...etf.huijinEstimateHistory]
      .reverse()
      .find((p) => p.estimateMethod === 'anchored')
    return estimateRangeYi(last)?.lowResolution
  })
  const lowResCodes = lowResEtfs.map((etf) => etf.code)
  // 机构持有比例硬上限已生效的 ETF 数（最近一个 anchored 点带 instCapYi）
  const cappedEtfs = anchoredEtfs.filter((etf) => {
    const last = [...etf.huijinEstimateHistory]
      .reverse()
      .find((p) => p.estimateMethod === 'anchored')
    return last?.instCapYi != null
  }).length
  const minNavDays = etfs.length
    ? Math.min(...etfs.map((etf) => etf.navHistory.length))
    : 0
  const sectorQuality = props.data.sectorTrendQuality
  const sectorCoverage = sectorQuality?.coverage ?? props.data.sectorTrend?.sectors.length ?? 0
  const sectorExpected = sectorQuality?.expected ?? 74
  const sectorStale = sectorQuality?.stale ?? false
  const holderAttempts = etfs.reduce(
    (sum, etf) => sum + (etf.source.holdersValidation?.latestAttempts ?? 0),
    0,
  )
  const holderDropped = etfs.reduce(
    (sum, etf) => sum + (etf.source.holdersValidation?.droppedInconsistent ?? 0),
    0,
  )
  const citic = props.data.citicPositionQuality
  const citicDays = new Set(
    (props.data.citicPositionHistory ?? []).map((p) => p.date),
  ).size

  return [
    {
      label: '0AMV 日线',
      status: !latestMarket
        ? '缺失'
        : marketQuality?.isPartial
          ? '临时快照'
          : marketDateLag
            ? '日期滞后'
            : '正常',
      detail: latestMarket
        ? [
            `${latestMarket.date} · ${props.data.marketActiveCapHistory.length} 个交易日`,
            marketSourceLabel(marketQuality?.source),
            marketDateLag ? `其他数据至 ${latestReferenceDate}` : null,
            marketQuality?.warning,
          ]
            .filter((part): part is string => !!part)
            .join(' · ')
        : '没有可用市场序列',
      tone: (!latestMarket
        ? 'warn'
        : marketQuality?.isPartial || marketDateLag
          ? 'partial'
          : 'ok') as QualityTone,
    },
    {
      label: 'ETF 行情',
      status: quoteCount === total ? '完整' : '部分可用',
      detail: `${quoteCount}/${total} 只具备价格与市值`,
      tone: (quoteCount === total ? 'ok' : 'partial') as QualityTone,
    },
    {
      label: 'ETF 日份额',
      status: !dailyShareCovered
        ? '部分可用'
        : shareMarketLag
          ? '日期滞后'
          : shareDateLag
            ? shareLagIsSzseDelay
              ? '深市待发布'
              : '部分滞后'
            : '完整',
      detail: [
        `${dailyShareCovered}/${total} 只`,
        `最新 ${latestDailyShareDate ?? '—'}`,
        shareMarketLag ? `行情已至 ${marketLastDate}` : null,
        laggingShareEtfs.length > 0
          ? shareLagIsSzseDelay
            ? `深市 T+1 待发布 ${laggingShareCodes.join('/')}（至 ${earliestDailyShareDate}）`
            : `滞后 ${laggingShareCodes.length} 只（${laggingShareCodes.join('/')}，最早 ${earliestDailyShareDate}）`
          : null,
        missingShareCodes.length > 0
          ? `无日份额 ${missingShareCodes.join('/')}`
          : null,
      ]
        .filter((part): part is string => !!part)
        .join(' · '),
      tone: (dailyShareCovered === total && !shareMarketLag && !shareDateLag
        ? 'ok'
        : 'partial') as QualityTone,
    },
    {
      label: '汇金披露',
      status: disclosed === total ? '完整' : '待补充',
      detail: [
        `${disclosed}/${total} 只`,
        noReportCodes.length > 0 ? `无报告 ${noReportCodes.join('/')}` : null,
        noHuijinCodes.length > 0 ? `报告无汇金 ${noHuijinCodes.join('/')}` : null,
        cached > 0 ? `沿用缓存 ${cached} 只` : null,
      ]
        .filter((part): part is string => !!part)
        .join(' · '),
      tone: (disclosed === total ? 'ok' : 'partial') as QualityTone,
    },
    {
      label: '持仓估算',
      status:
        anchoredEtfs.length === 0
          ? '未启用'
          : lowResEtfs.length > 0
            ? '部分低分辨'
            : '估算中',
      detail:
        anchoredEtfs.length === 0
          ? '无汇金披露锚点，不生成估算'
          : [
              `情景加权 ${anchoredEtfs.length}/${total} 只`,
              `机构上限约束 ${cappedEtfs}/${anchoredEtfs.length} 只`,
              lowResEtfs.length > 0
                ? `${lowResEtfs.length} 只区间过宽（${lowResCodes.join('/')}，≥30% 总份额）`
                : '点估计可用',
            ].join(' · '),
      tone: (anchoredEtfs.length === 0
        ? 'warn'
        : lowResEtfs.length > 0
          ? 'partial'
          : 'ok') as QualityTone,
    },
    {
      label: '份额抓取缺口',
      status: (() => {
        const gaps = etfs
          .map((etf) => etf.source.shareFetchGaps)
          .filter((g): g is NonNullable<typeof g> => g != null)
        if (gaps.length === 0) return '无'
        const sseFailed = gaps.reduce((s, g) => s + (g.sseFailedDates?.length ?? 0), 0)
        const szseFailed = gaps.reduce((s, g) => s + (g.szseFailedRanges?.length ?? 0), 0)
        const sseEmpty = gaps.reduce((s, g) => s + (g.sseEmptyDates?.length ?? 0), 0)
        const szseEmpty = gaps.reduce((s, g) => s + (g.szseEmptyDates?.length ?? 0), 0)
        return sseFailed + szseFailed > 0 ? '有缺口' : sseEmpty + szseEmpty > 0 ? '待发布' : '无'
      })(),
      detail: (() => {
        const gaps = etfs
          .map((etf) => etf.source.shareFetchGaps)
          .filter((g): g is NonNullable<typeof g> => g != null)
        if (gaps.length === 0) return '交易所份额接口无抓取失败'
        const sseFailed = gaps.reduce((s, g) => s + (g.sseFailedDates?.length ?? 0), 0)
        const szseFailed = gaps.reduce((s, g) => s + (g.szseFailedRanges?.length ?? 0), 0)
        const sseEmpty = gaps.reduce((s, g) => s + (g.sseEmptyDates?.length ?? 0), 0)
        const szseEmpty = gaps.reduce((s, g) => s + (g.szseEmptyDates?.length ?? 0), 0)
        const parts: string[] = []
        if (sseFailed > 0) parts.push(`上证失败 ${sseFailed} 日`)
        if (szseFailed > 0) parts.push(`深证失败 ${szseFailed} 区间`)
        if (sseEmpty > 0) parts.push(`上证未发布 ${sseEmpty} 日`)
        if (szseEmpty > 0) parts.push(`深证未发布 ${szseEmpty} 日`)
        return parts.join(' · ') || '无缺口'
      })(),
      tone: (() => {
        const gaps = etfs
          .map((etf) => etf.source.shareFetchGaps)
          .filter((g): g is NonNullable<typeof g> => g != null)
        if (gaps.length === 0) return 'ok' as QualityTone
        const sseFailed = gaps.reduce((s, g) => s + (g.sseFailedDates?.length ?? 0), 0)
        const szseFailed = gaps.reduce((s, g) => s + (g.szseFailedRanges?.length ?? 0), 0)
        return sseFailed + szseFailed > 0 ? ('warn' as QualityTone) : ('partial' as QualityTone)
      })(),
    },
    {
      label: '净值历史',
      status: minNavDays >= 480 ? '正常' : minNavDays >= 120 ? '偏短' : '不足',
      detail: `最短 ${minNavDays} 个交易日 · 风格主线分位需 ≥480 日`,
      tone: (minNavDays >= 480 ? 'ok' : minNavDays >= 120 ? 'partial' : 'warn') as QualityTone,
    },
    {
      label: '行业板块',
      status: sectorStale
        ? '沿用旧快照'
        : sectorCoverage >= 60
          ? '完整'
          : '覆盖不足',
      detail: [
        `${sectorCoverage}/${sectorExpected} 只`,
        sectorQuality?.fetchedAt ? `抓取 ${sectorQuality.fetchedAt.slice(0, 10)}` : null,
        sectorQuality?.warning,
      ]
        .filter((part): part is string => !!part)
        .join(' · '),
      tone: (sectorStale || sectorCoverage < 60 ? 'partial' : 'ok') as QualityTone,
    },
    {
      label: '持有人校验',
      status: holderDropped > 0 ? '有丢弃' : holderAttempts > total ? '重试后通过' : '通过',
      detail: `最新一期请求 ${holderAttempts} 次 · 丢弃不自洽 ${holderDropped} 份`,
      tone: (holderDropped > 0 ? 'partial' : 'ok') as QualityTone,
    },
    {
      label: '中信持仓',
      status:
        citic?.source === 'unavailable' || citicDays === 0
          ? '未接入'
          : citicDays < 120
            ? '历史偏短'
            : '正常',
      detail: [
        `${citicDays} 个交易日`,
        citic?.historyStart ? `${citic.historyStart} 起` : null,
        citic?.warning,
      ]
        .filter((part): part is string => !!part)
        .join(' · ') || '无数据',
      tone: (citic?.source === 'unavailable' || citicDays === 0
        ? 'warn'
        : citicDays < 120 || citic?.warning
          ? 'partial'
          : 'ok') as QualityTone,
    },
  ]
})
</script>

<template>
  <section class="card quality-panel" aria-labelledby="data-quality-title">
    <div class="quality-head">
      <div>
        <h2 id="data-quality-title">数据质量</h2>
        <p class="muted">区分实时行情、官方日份额、持仓披露与未知区间</p>
      </div>
      <span class="pill mono">快照 {{ data.updatedAt.slice(0, 10) }}</span>
    </div>
    <div class="quality-grid" role="list">
      <div v-for="item in items" :key="item.label" class="quality-item" role="listitem">
        <div class="quality-label">{{ item.label }}</div>
        <div class="quality-status" :data-tone="item.tone">
          <span class="quality-dot" aria-hidden="true"></span>
          <span>{{ item.status }}</span>
        </div>
        <div class="quality-detail muted">{{ item.detail }}</div>
      </div>
    </div>
  </section>
</template>
