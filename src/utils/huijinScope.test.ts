import { describe, expect, test } from 'bun:test'
import type { EtfSnapshot } from '../../shared/types'
import {
  disclosedRepresentatives,
  noDisclosureLabels,
  plottedHuijinEtfs,
} from './huijinScope'

function makeEtf(partial: {
  code: string
  category: string
  categoryName: string
  isLargest?: boolean
  disclosed?: boolean
  withEstimate?: boolean
}): EtfSnapshot {
  return {
    code: partial.code,
    category: partial.category,
    categoryName: partial.categoryName,
    isLargest: partial.isLargest ?? false,
    latestHuijin: partial.disclosed
      ? { reportDate: '2025-12-31', shares: 1e10, percent: 40, marketValue: 1e10, entities: [] }
      : null,
    huijinHistory: partial.disclosed
      ? [{ reportDate: '2025-12-31', shares: 1e10, percent: 40, marketValue: 1e10, entities: [] }]
      : [],
    huijinEstimateHistory: partial.withEstimate
      ? [{ date: '2026-01-05', estimateMethod: 'anchored' } as never]
      : [],
  } as unknown as EtfSnapshot
}

describe('汇金趋势图默认范围', () => {
  test('主监测无披露、补充监测有披露时，默认用补充监测（科创50 场景）', () => {
    const etfs = [
      makeEtf({ code: '588000', category: 'star50', categoryName: '科创50', isLargest: true }),
      makeEtf({
        code: '588080',
        category: 'star50',
        categoryName: '科创50·588080',
        disclosed: true,
        withEstimate: true,
      }),
    ]
    const reps = disclosedRepresentatives(etfs)
    expect(reps.map((e) => e.code)).toEqual(['588080'])
    expect(noDisclosureLabels(etfs)).toEqual([])
  })

  test('主监测有披露时优先主监测', () => {
    const etfs = [
      makeEtf({ code: '510050', category: 'sse50', categoryName: '上证50', isLargest: true, disclosed: true }),
      makeEtf({ code: '510100', category: 'sse50', categoryName: '上证50·510100', disclosed: true }),
    ]
    expect(disclosedRepresentatives(etfs).map((e) => e.code)).toEqual(['510050'])
  })

  test('整个类别都没有披露时排除并给出类别名（中证A500 场景）', () => {
    const etfs = [
      makeEtf({ code: '563360', category: 'csiA500', categoryName: '中证A500', isLargest: true }),
      makeEtf({ code: '159352', category: 'csiA500', categoryName: '中证A500·159352' }),
    ]
    expect(disclosedRepresentatives(etfs)).toEqual([])
    expect(noDisclosureLabels(etfs)).toEqual(['中证A500'])
  })

  test('plottedHuijinEtfs 过滤无披露点也无估算点的 ETF', () => {
    const etfs = [
      makeEtf({ code: '510050', category: 'sse50', categoryName: '上证50', disclosed: true }),
      makeEtf({ code: '588000', category: 'star50', categoryName: '科创50' }),
      makeEtf({ code: '588080', category: 'star50', categoryName: '科创50·588080', withEstimate: true }),
    ]
    expect(plottedHuijinEtfs(etfs).map((e) => e.code)).toEqual(['510050', '588080'])
  })
})
