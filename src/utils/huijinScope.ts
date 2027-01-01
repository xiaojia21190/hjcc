import type { EtfSnapshot } from '../../shared/types'

function groupByCategory(etfs: EtfSnapshot[]): Map<string, EtfSnapshot[]> {
  const groups = new Map<string, EtfSnapshot[]>()
  for (const etf of etfs) {
    const list = groups.get(etf.category) ?? []
    list.push(etf)
    groups.set(etf.category, list)
  }
  return groups
}

/**
 * 每个类别选一只代表：优先主监测；若主监测十大持有人里没有汇金、而同类补充监测有，
 * 则用有披露的那只（如科创50：588000 无汇金，588080 有 41.95%，默认应显示 588080）。
 * 整个类别都没有汇金披露的不进入默认视图，避免图例有名无曲线。
 */
export function disclosedRepresentatives(etfs: EtfSnapshot[]): EtfSnapshot[] {
  const picked: EtfSnapshot[] = []
  for (const group of groupByCategory(etfs).values()) {
    const disclosed = group.filter((etf) => etf.latestHuijin != null)
    if (disclosed.length === 0) continue
    picked.push(disclosed.find((etf) => etf.isLargest) ?? disclosed[0]!)
  }
  return picked
}

/** 整个类别都没有任何汇金披露的类别名（取主监测的 categoryName）。 */
export function noDisclosureLabels(etfs: EtfSnapshot[]): string[] {
  const labels: string[] = []
  for (const group of groupByCategory(etfs).values()) {
    if (group.some((etf) => etf.latestHuijin != null)) continue
    const main = group.find((etf) => etf.isLargest) ?? group[0]
    if (main) labels.push(main.categoryName)
  }
  return labels
}

/** 至少有一个披露点或估算点的 ETF；用于图表系列与图例，避免“有名无曲线”。 */
export function plottedHuijinEtfs(etfs: EtfSnapshot[]): EtfSnapshot[] {
  return etfs.filter(
    (etf) =>
      etf.huijinHistory.length > 0 ||
      etf.huijinEstimateHistory.some((point) => point.estimateMethod === 'anchored'),
  )
}
