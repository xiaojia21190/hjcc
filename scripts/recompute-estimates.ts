/**
 * 仅重算汇金估算序列（不联网）：模型参数调整后，用快照内已有的
 * scaleHistory / holderReports / navHistory / holderStructure 重算
 * huijinEstimateHistory，并同步三份 JSON 副本。
 */
import { readFileSync, writeFileSync } from 'fs'
import { buildHuijinEstimate } from './lib/estimate'
import { compactEstimateHistory } from './lib/payload'
import type { DashboardData } from '../shared/types'

const files = ['data/dashboard.json', 'public/dashboard.json', 'dist/dashboard.json']
const data = JSON.parse(readFileSync('data/dashboard.json', 'utf-8')) as DashboardData

for (const etf of data.etfs) {
  etf.huijinEstimateHistory = compactEstimateHistory(
    buildHuijinEstimate(
      etf.scaleHistory,
      etf.holderReports,
      etf.navHistory,
      etf.holderStructure,
    ),
  )
}

const out = JSON.stringify(data)
for (const f of files) {
  try {
    writeFileSync(f, out, 'utf-8')
  } catch (e) {
    console.warn('skip', f, e instanceof Error ? e.message : e)
  }
}
console.log('recomputed', data.etfs.length, 'etfs')
for (const etf of data.etfs) {
  const est = etf.huijinEstimateHistory.filter((p) => p.estimateMethod === 'anchored')
  const last = est.at(-1)
  if (last) {
    const prev = est.at(-6)
    console.log(
      etf.code,
      last.date,
      'pct',
      last.huijinPct,
      '(5日前',
      prev?.huijinPct,
      ')',
      'floor',
      last.huijinSharesFloor,
      'ceil',
      last.huijinSharesCeil,
      'instCap',
      last.instCapYi,
    )
  }
}
