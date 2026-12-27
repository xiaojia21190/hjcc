import { describe, expect, test } from 'bun:test'
import type { HolderReport } from '../../shared/types'
import {
  holderReportImpliedTotal,
  isHolderReportConsistent,
} from './merge'

function report(holders: { name: string; shares: number; percent: number }[]): HolderReport {
  const huijin = holders.filter((h) => h.name.includes('中央汇金'))
  return {
    reportDate: '2025-12-31',
    holders: holders.map((h) => ({
      ...h,
      isHuijin: h.name.includes('中央汇金'),
    })),
    huijinShares: huijin.reduce((s, h) => s + h.shares, 0),
    huijinPercent: huijin.reduce((s, h) => s + h.percent, 0),
  }
}

describe('holderReportImpliedTotal', () => {
  test('用占比最大的一行反推总份额', () => {
    // 2025-12-31 510050 真实快照：汇金投资 287.915 亿份占 50.81%，隐含总份额 566.64 亿份
    const r = report([
      { name: '中央汇金投资有限责任公司', shares: 28_791_500_000, percent: 50.81 },
      { name: '中央汇金资产管理有限责任公司', shares: 19_967_500_000, percent: 35.24 },
    ])
    expect(holderReportImpliedTotal(r)! / 1e8).toBeCloseTo(566.65, 1)
  })

  test('占比为 0 的行不参与反推', () => {
    const r = report([{ name: '某持有人', shares: 100, percent: 0 }])
    expect(holderReportImpliedTotal(r)).toBeNull()
  })
})

describe('isHolderReportConsistent', () => {
  test('官方总份额 566.65 亿份时接受 2025 年报快照', () => {
    const r = report([
      { name: '中央汇金投资有限责任公司', shares: 28_791_500_000, percent: 50.81 },
      { name: '中央汇金资产管理有限责任公司', shares: 19_967_500_000, percent: 35.24 },
    ])
    expect(isHolderReportConsistent(r, 566.65)).toBe(true)
  })

  test('新浪随机返回的 2024 年报快照（52.03%）被拒绝', () => {
    // 同一日期标签下新浪会随机返回 2024-12-31 年报的占比：隐含总份额 553.36 亿份，
    // 与 2025-12-31 官方总份额 566.65 亿份相差 2.3%，必须过滤
    const r = report([
      { name: '中央汇金投资有限责任公司', shares: 28_791_500_000, percent: 52.03 },
      { name: '中央汇金资产管理有限责任公司', shares: 11_784_800_000, percent: 21.3 },
    ])
    expect(isHolderReportConsistent(r, 566.65)).toBe(false)
    // 但若日期标签是 2024-12-31（官方 553.33 亿份），同一份快照应被接受
    expect(isHolderReportConsistent({ ...r, reportDate: '2024-12-31' }, 553.33)).toBe(true)
  })

  test('官方总份额缺失或非正时一律拒绝', () => {
    const r = report([{ name: '中央汇金投资有限责任公司', shares: 100, percent: 50 }])
    expect(isHolderReportConsistent(r, 0)).toBe(false)
    expect(isHolderReportConsistent(r, Number.NaN)).toBe(false)
  })
})
