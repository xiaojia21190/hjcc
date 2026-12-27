import { describe, expect, test } from 'bun:test'
import { parseHolderStructure } from './eastmoney'

describe('parseHolderStructure', () => {
  const sample =
    'var apidata={ content:"<table class=\'w782\'><thead><tr><th>日期</th></tr></thead><tbody>' +
    '<tr><td>2026-06-30</td><td class=\'tor\'>31.79%</td><td class=\'tor\'>60.99%</td><td class=\'tor\'>7.23%</td><td class=\'tor\'>63.92</td></tr>' +
    '<tr><td>2025-12-31</td><td>91.46%</td><td>7.60%</td><td>0.94%</td><td>566.65</td></tr>' +
    '</tbody></table>",arryear:[2026,2025],curyear:2026}'

  test('解析出按日期升序的机构/个人/内部占比与总份额', () => {
    const points = parseHolderStructure(sample)
    expect(points.length).toBe(2)
    expect(points[0]!.date).toBe('2025-12-31')
    expect(points[0]!.instPct).toBe(91.46)
    expect(points[0]!.totalSharesYi).toBe(566.65)
    expect(points[1]!.date).toBe('2026-06-30')
    expect(points[1]!.instPct).toBe(31.79)
    expect(points[1]!.individualPct).toBe(60.99)
    expect(points[1]!.internalPct).toBe(7.23)
    expect(points[1]!.totalSharesYi).toBe(63.92)
  })

  test('含转义换行的响应也能解析', () => {
    const escaped = sample.replace('</tr><tr>', '</tr>\\r\\n<tr>')
    expect(parseHolderStructure(escaped).length).toBe(2)
  })

  test('空响应或非表格返回空数组', () => {
    expect(parseHolderStructure('var apidata={ content:"",arryear:[] }')).toEqual([])
    expect(parseHolderStructure('')).toEqual([])
  })
})
