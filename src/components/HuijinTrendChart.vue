<script setup lang="ts">
import { computed } from 'vue'
import type { EtfSnapshot, HuijinPosition, HuijinEstimatePoint } from '../../shared/types'
import BaseChart from './BaseChart.vue'
import type { EChartsCoreOption } from 'echarts/core'
import {
  estimateRangeYi,
  formatEstimateSharesRange,
} from '../utils/estimateDisplay'

const props = withDefaults(
  defineProps<{
    etfs: EtfSnapshot[]
    metric?: 'percent' | 'shares' | 'value'
  }>(),
  { metric: 'percent' },
)

const axisStyle = {
  axisLine: { lineStyle: { color: 'rgba(148,163,184,0.25)' } },
  axisLabel: { color: '#93a4b8', fontSize: 11 },
  splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
}

const hasVerifiedPoint = computed(() =>
  props.etfs.some((etf) => etf.huijinHistory.length > 0),
)

/** 末日估算区间过宽的只数，用于图注降权提示。 */
const lowResCount = computed(() =>
  props.etfs.filter((etf) => {
    const last = [...etf.huijinEstimateHistory]
      .reverse()
      .find((p) => p.estimateMethod === 'anchored')
    return estimateRangeYi(last)?.lowResolution
  }).length,
)

interface SeriesItem {
  value: [string, number]
  estimated?: boolean
  shareTrend?: 'inflow' | 'outflow' | 'flat'
  consecutiveDays?: number
  shareChangePct5d?: number | null
  rangeLabel?: string | null
  lowResolution?: boolean
}

function disclosedValue(h: HuijinPosition): number | null {
  if (props.metric === 'percent') return h.percent
  if (props.metric === 'shares') return h.shares / 1e8
  return h.marketValue != null ? h.marketValue / 1e8 : null
}

function anchoredValue(p: HuijinEstimatePoint): number | null {
  if (props.metric === 'percent') return p.huijinPct
  if (props.metric === 'shares')
    return p.huijinShares != null ? p.huijinShares / 1e8 : null
  return p.huijinValueYi
}

const option = computed<EChartsCoreOption>(() => {
  // 14 只 ETF 同时展示时需 14 种可区分颜色，避免 6 色循环造成同色多线
  const palette = [
    '#3d9cf0', '#5eead4', '#f0b429', '#c084fc', '#f07178', '#7fd99a',
    '#f472b6', '#38bdf8', '#a3e635', '#fb923c', '#e879f9', '#2dd4bf',
    '#facc15', '#94a3b8',
  ]
  const series: Record<string, unknown>[] = []
  // 只给有披露点或估算点的 ETF 建系列与图例，避免图例出现“有名无曲线”的类别
  const plotted = props.etfs.filter(
    (e) =>
      e.huijinHistory.length > 0 ||
      e.huijinEstimateHistory.some((p) => p.estimateMethod === 'anchored'),
  )

  plotted.forEach((e, i) => {
    const color = palette[i % palette.length]
    // 正式披露点（散点，不连线）：趋势图只锚定最新一期披露，
    // 更早的历史披露在详情面板展示，避免稀疏历史点撑出空白时间轴。
    const lastH = e.huijinHistory[e.huijinHistory.length - 1]
    const lastV = lastH ? disclosedValue(lastH) : null
    series.push({
      name: e.categoryName,
      type: 'scatter',
      symbolSize: 10,
      itemStyle: { color },
      data: lastV != null ? [{ value: [lastH!.reportDate, lastV] }] : [],
    })
    // 估算折线（虚线），从最近披露点桥接；区间信息放在 tooltip，不再绘制面积带
    const anchored = e.huijinEstimateHistory.filter(
      (p) => p.estimateMethod === 'anchored',
    )
    if (anchored.length === 0) return
    const bridge: SeriesItem[] = []
    const last = e.huijinHistory[e.huijinHistory.length - 1]
    if (last) {
      const v = disclosedValue(last)
      if (v != null) bridge.push({ value: [last.reportDate, v] })
    }
    const estData = anchored
      .map((p) => {
        const v = anchoredValue(p)
        if (v == null) return null
        const range = estimateRangeYi(p)
        return {
          value: [p.date, v],
          estimated: true,
          shareTrend: p.shareTrend,
          consecutiveDays: p.consecutiveDays,
          shareChangePct5d: p.shareChangePct5d ?? null,
          rangeLabel: range ? formatEstimateSharesRange(range) : null,
          lowResolution: range?.lowResolution ?? false,
        } satisfies SeriesItem
      })
      .filter(Boolean) as SeriesItem[]

    series.push({
      name: e.categoryName,
      type: 'line',
      showSymbol: false,
      lineStyle: { width: 1.8, type: 'dashed' },
      itemStyle: { color },
      data: [...bridge, ...estData],
      z: 3,
    })
  })

  const yName =
    props.metric === 'percent'
      ? '占比 %'
      : props.metric === 'shares'
        ? '份额（亿份）'
        : '估值（亿元）'
  const unit =
    props.metric === 'percent' ? '%' : props.metric === 'shares' ? ' 亿份' : ' 亿元'

  return {
    backgroundColor: 'transparent',
    color: palette,
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(18,24,32,0.95)',
      borderColor: 'rgba(148,163,184,0.2)',
      textStyle: { color: '#e8eef7', fontSize: 12 },
      formatter: (params: unknown) => {
        const list = params as {
          seriesName: string
          marker: string
          value: [string, number] | null
          data: SeriesItem | null
        }[]
        if (!Array.isArray(list) || list.length === 0) return ''
        const date = String(list[0].value?.[0] ?? '').slice(0, 10)
        const seen = new Set<string>()
        let html = `<div style="font-weight:600;margin-bottom:4px">${date}</div>`
        for (const p of list) {
          const raw = Array.isArray(p.value) ? p.value[1] : null
          if (raw == null || seen.has(p.seriesName)) continue
          seen.add(p.seriesName)
          let suffix = ''
          if (p.data?.estimated) {
            const d = p.data
            const parts: string[] = ['占比区间估算']
            if (d.rangeLabel) parts.push(d.rangeLabel)
            if (d.lowResolution) parts.push('低分辨')
            if (d.shareTrend && d.shareTrend !== 'flat' && d.consecutiveDays) {
              const dir = d.shareTrend === 'inflow' ? '总份额净流入' : '总份额净流出'
              parts.push(`连续${d.consecutiveDays}日${dir}`)
            }
            if (d.shareChangePct5d != null) {
              parts.push(`总份额5日${d.shareChangePct5d > 0 ? '+' : ''}${d.shareChangePct5d}%`)
            }
            suffix = ' · ' + parts.join(' / ')
          }
          html += `<div>${p.marker}${p.seriesName}: ${Number(raw).toFixed(2)}${unit}${suffix}</div>`
        }
        return html
      },
    },
    legend: {
      top: 0,
      type: 'scroll',
      data: plotted.map((e) => e.categoryName),
      textStyle: { color: '#93a4b8', fontSize: 12 },
    },
    // 带宽辅助系列不进图例
    grid: { left: 52, right: 24, top: 56, bottom: 36 },
    xAxis: {
      type: 'time',
      ...axisStyle,
    },
    yAxis: {
      type: 'value',
      name: yName,
      nameTextStyle: { color: '#6b7c90', fontSize: 11 },
      ...axisStyle,
    },
    series,
  }
})
</script>

<template>
  <p v-if="hasVerifiedPoint" class="chart-note">
    实点为基金年报/半年报「十大持有人」最新披露；虚线为占比区间估算加权点（下界 2/3 + 上界 1/3，非中值；tooltip 含 floor~ceil 区间与低分辨标记），不代表实际持仓。点击图例可隐藏/单独查看某只。
    <template v-if="lowResCount > 0">
      当前有 <strong>{{ lowResCount }}</strong> 只末日区间宽度 ≥ 总份额 30%，带宽很宽时点估计不可依赖。
    </template>
  </p>
  <p v-else class="chart-note">
    当前没有可验证的汇金持仓披露，暂不绘制持仓趋势。
  </p>
  <BaseChart :option="option" height="360px" />
</template>
