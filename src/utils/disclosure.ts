/** 基金定期报告披露窗口与下一次强制披露倒计时。纯函数，便于单测。 */

export interface DisclosureWindow {
  /** 报告期，如 2025-12-31（年报）或 2026-06-30（半年报） */
  reportDate: string
  /** 强制披露截止日（年报 4-30，半年报 8-31） */
  deadline: string
  kind: '年报' | '半年报'
}

/**
 * 给定"今天"，返回当前/下一次强制披露窗口。
 * 规则：
 * - 1/1 - 4/30：等待年报（上一年度 12-31 报告期），截止 4-30
 * - 5/1 - 8/31：等待半年报（当年 06-30 报告期），截止 8-31
 * - 9/1 - 12/31：等待下年度年报（当年 12-31 报告期），截止次年 4-30
 */
export function nextDisclosureWindow(todayIso: string): DisclosureWindow {
  const [y, m] = todayIso.slice(0, 7).split('-').map(Number)
  const month = m ?? 1
  if (month <= 4) {
    return {
      reportDate: `${y - 1}-12-31`,
      deadline: `${y}-04-30`,
      kind: '年报',
    }
  }
  if (month <= 8) {
    return {
      reportDate: `${y}-06-30`,
      deadline: `${y}-08-31`,
      kind: '半年报',
    }
  }
  return {
    reportDate: `${y}-12-31`,
    deadline: `${y + 1}-04-30`,
    kind: '年报',
  }
}

/** 从 today 到 deadline 的自然日数；已过期返回 0。 */
export function daysUntil(todayIso: string, deadline: string): number {
  const today = Date.parse(`${todayIso}T00:00:00Z`)
  const end = Date.parse(`${deadline}T00:00:00Z`)
  if (!Number.isFinite(today) || !Number.isFinite(end)) return 0
  return Math.max(0, Math.round((end - today) / 86400000))
}

/**
 * 给定"今天"，返回最近一个已过强制披露截止日的报告期。
 * 即按法规此刻应该已经能拿到的最新一期（如 9 月时应为当年 06-30 半年报）。
 */
export function latestDueReportPeriod(todayIso: string): DisclosureWindow | null {
  const year = Number(todayIso.slice(0, 4))
  if (!Number.isFinite(year) || year <= 0) return null
  const candidates: DisclosureWindow[] = []
  for (const yr of [year - 1, year, year + 1]) {
    candidates.push({
      reportDate: `${yr - 1}-12-31`,
      deadline: `${yr}-04-30`,
      kind: '年报',
    })
    candidates.push({
      reportDate: `${yr}-06-30`,
      deadline: `${yr}-08-31`,
      kind: '半年报',
    })
  }
  const due = candidates
    .filter((w) => w.deadline <= todayIso)
    .sort((a, b) => a.reportDate.localeCompare(b.reportDate))
  return due.at(-1) ?? null
}

export interface DisclosureCountdown {
  window: DisclosureWindow
  daysLeft: number
  /** 最近一次已披露的报告期（来自数据），用于对比 */
  latestReport: string | null
  /** 距下次窗口截止是否 ≤ 30 天（高亮提示） */
  imminent: boolean
  /** 按法规此刻应已可获取的最新报告期；无则为 null */
  expectedReportDate: string | null
  /** 该应披露报告期的截止日 */
  expectedDeadline: string | null
  /** 数据里的 latestReport 落后于应披露报告期（如缺了半年报），需明确告警 */
  overdue: boolean
}

export function disclosureCountdown(
  todayIso: string,
  latestReport: string | null,
): DisclosureCountdown {
  const window = nextDisclosureWindow(todayIso)
  const daysLeft = daysUntil(todayIso, window.deadline)
  const expected = latestDueReportPeriod(todayIso)
  const overdue =
    latestReport != null &&
    expected != null &&
    latestReport < expected.reportDate
  return {
    window,
    daysLeft,
    latestReport,
    imminent: daysLeft <= 30,
    expectedReportDate: expected?.reportDate ?? null,
    expectedDeadline: expected?.deadline ?? null,
    overdue,
  }
}
