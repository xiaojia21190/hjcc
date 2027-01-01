import type { EtfSnapshot } from '../../shared/types'

/** 风格主线标定口径：原始 6 只宽基（不含 2026 年新增的中证A500）。 */
export const STYLE_MAINLINE_CATEGORIES = new Set([
  'sse50',
  'csi300',
  'csi500',
  'csi1000',
  'chinext',
  'star50',
])

/**
 * 风格主线输入：每类主监测一只 + 仅标定 6 类。
 * 阈值按原始 6 只宽基标定，把同类补充监测（上证50/沪深300 各两只）与 A500
 * 一起塞进横截面会让同指数重复排名、分化度失真。
 */
export function styleMainlineEtfs(etfs: EtfSnapshot[]): EtfSnapshot[] {
  return etfs.filter(
    (etf) => etf.isLargest && STYLE_MAINLINE_CATEGORIES.has(etf.category),
  )
}

/** 交叉验证篮子：每类主监测一只，避免同类两只 ETF 重复计权。 */
export function basketEtfs(etfs: EtfSnapshot[]): EtfSnapshot[] {
  return etfs.filter((etf) => etf.isLargest)
}
