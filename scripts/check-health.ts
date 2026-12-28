/**
 * 数据健康检查与通知：
 *   bun run scripts/check-health.ts [--reason post-fetch|failed:hjcc-fetch.service]
 * 读取快照，汇总缺口/陈旧状态；若设置了 HJCC_WEBHOOK（企业微信/钉钉机器人地址，
 * 或 ntfy 地址）则 POST 通知，否则写入 logs/notify.log。永远以 0 退出，避免影响 systemd 流程。
 */
import { readFile, appendFile, mkdir } from 'fs/promises'
import { join } from 'path'
import type { DashboardData } from '../shared/types'

const ROOT = join(import.meta.dir, '..')
const DATA_FILE = join(ROOT, 'data', 'dashboard.json')
const NOTIFY_LOG = join(ROOT, 'logs', 'notify.log')

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? (process.argv[index + 1] ?? null) : null
}

async function send(message: string): Promise<void> {
  const webhook = process.env.HJCC_WEBHOOK?.trim()
  const line = `[${new Date().toISOString()}] ${message.replace(/\n/g, ' | ')}`
  await mkdir(join(ROOT, 'logs'), { recursive: true })
  await appendFile(NOTIFY_LOG, line + '\n', 'utf-8')
  if (!webhook) {
    console.log('[notify] 未配置 HJCC_WEBHOOK，仅写入 logs/notify.log')
    return
  }
  try {
    const isNtfy = /ntfy/i.test(webhook)
    const response = await fetch(webhook, {
      method: 'POST',
      headers: isNtfy
        ? { Title: 'hjcc', 'Content-Type': 'text/plain; charset=utf-8' }
        : { 'Content-Type': 'application/json; charset=utf-8' },
      body: isNtfy ? message : JSON.stringify({ msgtype: 'text', text: { content: message } }),
      signal: AbortSignal.timeout(10_000),
    })
    console.log(`[notify] webhook ${response.status}`)
  } catch (error) {
    console.warn('[notify] webhook 发送失败', error instanceof Error ? error.message : error)
  }
}

async function main(): Promise<void> {
  const reason = argValue('--reason') ?? 'manual'
  const lines: string[] = []
  if (reason.startsWith('failed:')) {
    lines.push(`❌ hjcc 抓取失败（${reason.slice('failed:'.length)}），当前快照未更新`)
  }

  let data: DashboardData | null = null
  try {
    data = JSON.parse(await readFile(DATA_FILE, 'utf-8')) as DashboardData
  } catch {
    lines.push('❌ 无法读取 data/dashboard.json')
  }

  if (data) {
    const ageHours = (Date.now() - Date.parse(data.updatedAt)) / 3600000
    const etfs = data.etfs
    const disclosed = etfs.filter((e) => e.latestHuijin != null).length
    const missing = etfs.filter((e) => e.latestHuijin == null).map((e) => e.code)
    const shortDaily = etfs
      .filter((e) => e.scaleHistory.filter((p) => p.frequency === 'daily').length < 120)
      .map((e) => e.code)
    const sector = data.sectorTrendQuality
    const issues: string[] = []
    if (ageHours > 26) issues.push(`快照已 ${ageHours.toFixed(1)} 小时未更新`)
    if (sector?.stale) issues.push(`板块沿用旧快照 ${sector.coverage}/${sector.expected}`)
    if (missing.length) issues.push(`缺汇金披露: ${missing.join(',')}`)
    if (shortDaily.length) issues.push(`日份额过短: ${shortDaily.join(',')}`)

    lines.push(
      `hjcc 数据健康 ${data.updatedAt}（${ageHours.toFixed(1)}h 前）`,
      `ETF ${etfs.length} 只 · 汇金披露 ${disclosed}/${etfs.length} · 合计 ${((data.summary.totalHuijinMarketValue ?? 0) / 1e8).toFixed(1)} 亿`,
    )
    if (issues.length) lines.push(`⚠ ${issues.join('；')}`)
    else lines.push('✅ 无异常')
  }

  const message = lines.join('\n')
  console.log(message)
  const shouldNotify =
    reason.startsWith('failed:') ||
    reason === 'manual' ||
    message.includes('⚠') ||
    message.includes('❌')
  if (shouldNotify) await send(message)
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(0)
  })
