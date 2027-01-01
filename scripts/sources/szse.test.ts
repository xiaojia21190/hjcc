import { describe, expect, test } from 'bun:test'
import { splitDateRanges } from './szse'
import { isTradingWeekday, mergeTradingDates } from '../../shared/backfill-window'

function dayDiff(a: string, b: string): number {
  return Math.round(
    (new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) /
      86_400_000,
  )
}

describe('深交所日份额分段', () => {
  test('按自然月切分，每段跨度不超过 31 天', () => {
    const ranges = splitDateRanges('2024-01-02', '2026-12-31')
    expect(ranges[0]).toEqual(['2024-01-02', '2024-01-31'])
    expect(ranges[1]).toEqual(['2024-02-01', '2024-02-29'])
    expect(ranges.at(-1)).toEqual(['2026-12-01', '2026-12-31'])
    expect(ranges.length).toBe(36)
    for (const [start, end] of ranges) {
      expect(dayDiff(start, end)).toBeLessThanOrEqual(30)
    }
    // 首尾相接、无缺口
    for (let i = 1; i < ranges.length; i++) {
      expect(dayDiff(ranges[i - 1]![1], ranges[i]![0])).toBe(1)
    }
  })

  test('单日区间与跨月边界', () => {
    expect(splitDateRanges('2026-12-31', '2026-12-31')).toEqual([
      ['2026-12-31', '2026-12-31'],
    ])
    expect(splitDateRanges('2026-01-30', '2026-02-02')).toEqual([
      ['2026-01-30', '2026-01-31'],
      ['2026-02-01', '2026-02-02'],
    ])
  })
})

describe('交易日日期清洗', () => {
  test('剔除周末日期（如 2024-06-30 周日）', () => {
    expect(isTradingWeekday('2024-06-30')).toBe(false)
    expect(isTradingWeekday('2026-12-31')).toBe(true)
    expect(
      mergeTradingDates(
        ['2024-06-28', '2024-06-30', '2024-07-01'],
        ['2024-06-30'],
      ),
    ).toEqual(['2024-06-28', '2024-07-01'])
  })
})
