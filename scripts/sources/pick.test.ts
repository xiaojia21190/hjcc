import { describe, expect, test } from 'bun:test'
import type { EtfQuote } from '../../shared/types'
import { MONITOR_TOP_N, pickLargestPerCategory } from './eastmoney'

function quote(code: string, name: string, marketCap: number): EtfQuote {
  return {
    code,
    name,
    price: 1,
    changePct: 0,
    marketCap,
    floatCap: marketCap,
    market: code.startsWith('15') || code.startsWith('16') ? 'SZ' : 'SH',
  }
}

describe('pickLargestPerCategory 多只监测', () => {
  const universe: EtfQuote[] = [
    quote('510050', '上证50ETF华夏', 800e8),
    quote('510100', '上证50ETF易方达', 300e8),
    quote('510230', '金融ETF', 100e8),
    quote('510300', '沪深300ETF华泰柏瑞', 2700e8),
    quote('510310', '沪深300ETF易方达', 1600e8),
    quote('159919', '沪深300ETF嘉实', 900e8),
    quote('510330', '沪深300ETF华夏', 1000e8),
    quote('510500', '中证500ETF南方', 900e8),
    quote('512500', '中证500ETF华夏', 300e8),
    quote('512100', '中证1000ETF南方', 750e8),
    quote('159845', '中证1000ETF华夏', 200e8),
    quote('159915', '创业板ETF易方达', 1400e8),
    quote('159949', '创业板50ETF华安', 300e8),
    quote('588000', '科创50ETF华夏', 1400e8),
    quote('588080', '科创板50ETF易方达', 700e8),
    quote('563360', '中证A500ETF南方', 900e8),
    quote('159352', '中证A500ETF嘉实', 700e8),
    quote('512050', '中证A500ETF国泰', 500e8),
    // 其余候选给极小市值，避免 pickLargestPerCategory 因缺市值触发联网补规模
    quote('159925', '沪深300ETF南方', 10e8),
    quote('159922', '中证500ETF嘉实', 10e8),
    quote('510510', '中证500ETF广发', 10e8),
    quote('159633', '中证1000ETF易方达', 10e8),
    quote('560010', '中证1000ETF广发', 10e8),
    quote('159952', '创业板ETF广发', 10e8),
    quote('159977', '创业板ETF天弘', 10e8),
    quote('588050', '科创50ETF工银', 10e8),
    quote('588090', '科创50ETF华泰柏瑞', 10e8),
    quote('159338', '中证A500ETF国泰', 10e8),
    quote('560610', '中证A500ETF招商', 10e8),
    quote('563800', '中证A500ETF广发', 10e8),
    quote('560530', '中证A500ETF汇添富', 10e8),
  ]

  test('每类取前 MONITOR_TOP_N 只，按市值降序且 rank 正确', async () => {
    const picked = await pickLargestPerCategory(universe)
    expect(MONITOR_TOP_N).toBeGreaterThanOrEqual(1)
    // 7 个类别（含中证A500）× topN
    expect(picked.length).toBe(7 * MONITOR_TOP_N)
    const csi300 = picked.filter((p) => p.category.id === 'csi300')
    expect(csi300.map((p) => p.quote.code)).toEqual(
      ['510300', '510310', '510330', '159919'].slice(0, MONITOR_TOP_N),
    )
    expect(csi300[0]!.rank).toBe(0)
    const a500 = picked.filter((p) => p.category.id === 'csiA500')
    expect(a500[0]!.quote.code).toBe('563360')
    expect(a500[0]!.rank).toBe(0)
    // 同一类别只出现一次 rank=0
    for (const cat of ['sse50', 'csi300', 'csiA500']) {
      expect(picked.filter((p) => p.category.id === cat && p.rank === 0).length).toBe(1)
    }
  })
})
