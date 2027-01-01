import { describe, expect, test } from 'bun:test'
import type { EtfSnapshot } from '../../shared/types'
import { basketEtfs, styleMainlineEtfs } from './mainlineScope'

function etf(partial: {
  code: string
  category: string
  isLargest?: boolean
}): EtfSnapshot {
  return {
    code: partial.code,
    category: partial.category,
    categoryName: partial.category,
    isLargest: partial.isLargest ?? false,
  } as unknown as EtfSnapshot
}

describe('主线/交叉验证的 ETF 范围', () => {
  const etfs = [
    etf({ code: '510050', category: 'sse50', isLargest: true }),
    etf({ code: '510100', category: 'sse50' }),
    etf({ code: '510300', category: 'csi300', isLargest: true }),
    etf({ code: '510310', category: 'csi300' }),
    etf({ code: '563360', category: 'csiA500', isLargest: true }),
    etf({ code: '159352', category: 'csiA500' }),
  ]

  test('风格主线只取标定的 6 类主监测，剔除同类补充与中证A500', () => {
    expect(styleMainlineEtfs(etfs).map((e) => e.code)).toEqual(['510050', '510300'])
  })

  test('交叉验证篮子取每类主监测一只', () => {
    expect(basketEtfs(etfs).map((e) => e.code)).toEqual(['510050', '510300', '563360'])
  })
})
