// ---------- 十大持有人（新浪）----------
import { isHuijinHolder } from '../../shared/categories'
import type { HolderReport, HolderRow } from '../../shared/types'
import { fetchJson, sleep } from './http'

interface SinaHolder {
  cyrmc: string
  cyfe: string
  zfeb: string
}
interface SinaDate {
  PUBLISHDATE: string
}

export async function fetchHolderDates(code: string): Promise<string[]> {
  const url = `https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FundPageInfoService.tabsdcyr?symbol=${code}`
  const json = await fetchJson<{
    result?: { data?: { dates?: SinaDate[]; info?: SinaHolder[] } | null }
  }>(url)
  const dates = json.result?.data?.dates ?? []
  return dates.map((d) => d.PUBLISHDATE).filter(Boolean)
}

export async function fetchHoldersOnDate(
  code: string,
  date: string,
): Promise<HolderRow[]> {
  const url = `https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FundPageInfoService.tabsdcyr?symbol=${code}&date=${date}`
  const json = await fetchJson<{
    result?: { data?: { info?: SinaHolder[] } | null }
  }>(url)
  const info = json.result?.data?.info ?? []
  return info.map((row) => {
    const name = row.cyrmc ?? ''
    const shares = Number(String(row.cyfe).replace(/,/g, '')) || 0
    const percent = Number(String(row.zfeb).replace(/%/g, '')) || 0
    return {
      name,
      shares,
      percent,
      isHuijin: isHuijinHolder(name),
    }
  })
}

export interface HolderFetchStats {
  /** 最新一期实际请求次数（含被校验拒绝的重试） */
  latestAttempts: number
  /** 因与官方总份额不自洽被丢弃的份数（含历史日期） */
  droppedInconsistent: number
}

export async function fetchAllHolderReports(
  code: string,
  maxReports = 12,
  /**
   * 可选校验器：报告是否与官方定期总份额自洽。
   * 新浪 tabsdcyr 实测对同一 symbol 会随机返回不同报告期的快照（且 date 参数被忽略），
   * 因此「最新一期」需要多次请求直到拿到自洽版本，不自洽的历史期一律丢弃。
   */
  isAcceptable?: (report: HolderReport) => boolean,
): Promise<{ reports: HolderReport[]; stats: HolderFetchStats }> {
  const stats: HolderFetchStats = { latestAttempts: 0, droppedInconsistent: 0 }
  const url = `https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FundPageInfoService.tabsdcyr?symbol=${code}`
  const toReport = (reportDate: string, holders: HolderRow[]): HolderReport => {
    const hj = holders.filter((h) => h.isHuijin)
    return {
      reportDate,
      holders,
      huijinShares: hj.reduce((s, h) => s + h.shares, 0),
      huijinPercent: Number(hj.reduce((s, h) => s + h.percent, 0).toFixed(4)),
    }
  }

  // 最新一期：最多重试 LATEST_ATTEMPTS 次，拿到通过校验的版本即停
  const LATEST_ATTEMPTS = 5
  let data: { dates?: SinaDate[]; info?: SinaHolder[] } | null = null
  let latestReport: HolderReport | null = null
  let latestAccepted = false
  for (let attempt = 0; attempt < LATEST_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(300)
    stats.latestAttempts = attempt + 1
    try {
      const json = await fetchJson<{
        result?: { data?: { dates?: SinaDate[]; info?: SinaHolder[] } | null }
      }>(url)
      const d = json.result?.data
      if (!d) continue
      data = d
      const firstDate = (d.dates ?? []).map((x) => x.PUBLISHDATE).filter(Boolean)[0]
      if (!firstDate || !d.info?.length) continue
      const holders = d.info.map((row) => {
        const name = row.cyrmc ?? ''
        return {
          name,
          shares: Number(String(row.cyfe).replace(/,/g, '')) || 0,
          percent: Number(String(row.zfeb).replace(/%/g, '')) || 0,
          isHuijin: isHuijinHolder(name),
        } satisfies HolderRow
      })
      latestReport = toReport(firstDate, holders)
      if (!isAcceptable || isAcceptable(latestReport)) {
        latestAccepted = true
        break
      }
    } catch (e) {
      console.warn(`  holders ${code} 最新一期第 ${attempt + 1} 次请求失败:`, e)
    }
  }
  if (!data) return { reports: [], stats }

  const dates = (data.dates ?? [])
    .map((d) => d.PUBLISHDATE)
    .filter(Boolean)
    .slice(0, maxReports)

  const reports: HolderReport[] = []
  // 无校验器时保持旧行为（直接收下最新一期）；有校验器时只收自洽版本
  if (latestReport && latestAccepted) reports.push(latestReport)
  else if (latestReport && isAcceptable) stats.droppedInconsistent += 1

  for (const date of dates.slice(latestReport ? 1 : 0)) {
    await sleep(200)
    try {
      const holders = await fetchHoldersOnDate(code, date)
      if (!holders.length) continue
      const report = toReport(date, holders)
      // 新浪忽略 date 参数时，历史日期拿到的是最新快照，反推总份额与官方不符 → 丢弃
      if (isAcceptable && !isAcceptable(report)) {
        stats.droppedInconsistent += 1
        continue
      }
      reports.push(report)
    } catch (e) {
      console.warn(`  holders ${code} ${date} failed:`, e)
    }
  }

  // 按日期降序
  reports.sort((a, b) => b.reportDate.localeCompare(a.reportDate))
  return { reports, stats }
}
