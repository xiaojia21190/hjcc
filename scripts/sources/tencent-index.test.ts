import { afterEach, describe, expect, test } from 'bun:test'
import type { MarketActiveCapPoint } from '../../shared/types'
import {
  fetchTencentIndexBars,
  fetchTencentLatestMarketActiveCapHistory,
  parseTencentKlineRows,
  parseTencentQuoteLine,
} from './tencent-index'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function klineRow(date: string, close: number, amountWan: number): unknown[] {
  return [date, '0', String(close), '0', '0', '0', {}, '0', String(amountWan), '0', '0']
}

function quoteLine(sym: string, close: number, amountWan: number, ts: string): string {
  const fields = new Array(50).fill('0')
  fields[1] = '名称'
  fields[2] = sym.slice(2)
  fields[3] = String(close)
  fields[30] = ts
  fields[37] = String(amountWan)
  return `v_${sym}="${fields.join('~')}";`
}

describe('腾讯指数日线备用源', () => {
  test('解析日线行：成交额从万元换算为元，跳过坏行', () => {
    const bars = parseTencentKlineRows([
      klineRow('2026-12-31', 4896.95, 12_761_171.964),
      klineRow('2026-12-30', 4822.88, 12_186_957.781),
      ['bad-date', '0', '4800', '0', '0', '0', {}, '0', '100', '0', '0'],
      ['2026-12-29', '0', '0', '0', '0', '0', {}, '0', '100', '0', '0'],
      'not-an-array',
    ])
    expect(bars).toHaveLength(2)
    expect(bars[0]).toEqual({
      date: '2026-12-31',
      close: 4896.95,
      amount: 12_761_171.964 * 1e4,
    })
  })

  test('解析 qt.gtimg.cn 快照行', () => {
    const line = quoteLine('sh000001', 3610.97, 60_412_150.92, '20261231161427')
    expect(parseTencentQuoteLine(line)).toEqual({
      date: '2026-12-31',
      close: 3610.97,
      amount: 60_412_150.92 * 1e4,
    })
    expect(parseTencentQuoteLine('v_sh000001="1~2~3"')).toBeNull()
    expect(
      parseTencentQuoteLine(quoteLine('sh000001', 3610.97, 0, '20261231161427')),
    ).toBeNull()
  })

  test('按结束日期向前翻页并去重、截断到起点', async () => {
    const pages: Record<string, unknown[][]> = {
      '': [
        klineRow('2026-12-31', 4896.95, 100),
        klineRow('2026-12-30', 4822.88, 100),
      ],
      '2026-12-29': [
        klineRow('2026-12-30', 4822.88, 100),
        klineRow('2026-12-02', 4800, 100),
        klineRow('2026-12-01', 4790, 100),
      ],
    }
    const seenEnds: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const end = url.match(/sh000985,day,,([^,]*),/)![1]!
      seenEnds.push(end)
      const rows = pages[end] ?? []
      return new Response(
        JSON.stringify({ code: 0, data: { sh000985: { day: rows } } }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const bars = await fetchTencentIndexBars('sh000985', {
      begin: '2026-12-01',
      pageBars: 2,
      maxPages: 4,
    })
    expect(seenEnds).toEqual(['', '2026-12-29'])
    expect(bars.map((bar) => bar.date)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-30',
      '2026-12-31',
    ])
  })

  test('最新快照追加到旧序列末尾', async () => {
    const previous: MarketActiveCapPoint[] = [
      '2026-12-24',
      '2026-12-25',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
    ].map((date, index) => ({
      date,
      activeCapYi: 20_000 + index,
      marketIndex: 4800 + index,
      marketAmountYi: 12_000 + index,
      referenceMaYi: 20_000 + index,
    }))
    const text = [
      quoteLine('sh000985', 4896.95, 12_761_171.964, '20261231161446'),
      quoteLine('sh000001', 3610.97, 60_412_150.92, '20261231161427'),
      quoteLine('sz399001', 10497.77, 70_526_046.54, '20261231161448'),
    ].join('\n')
    globalThis.fetch = (async () =>
      new Response(text, { status: 200 })) as unknown as typeof fetch

    const result = await fetchTencentLatestMarketActiveCapHistory(previous)
    expect(result).toHaveLength(previous.length + 1)
    expect(result.at(-1)?.date).toBe('2026-12-31')
    expect(result.at(-1)?.marketIndex).toBe(4896.95)
    expect(result.at(-1)?.marketAmountYi).toBeCloseTo(13_093.82, 2)
  })
})
