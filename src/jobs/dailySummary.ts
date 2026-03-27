import { runAutomaticDailySummary } from '../routes/assistant'

function parseScheduleTime(value?: string): { hour: number; minute: number; label: string } {
  const fallback = { hour: 17, minute: 0, label: '17:00' }
  const raw = String(value || '').trim()
  if (!raw) return fallback

  const match = raw.match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return fallback

  const hour = Number(match[1])
  const minute = Number(match[2])

  if (Number.isNaN(hour) || Number.isNaN(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return fallback
  }

  return {
    hour,
    minute,
    label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  }
}

function getNextRunTime(now: Date, hour: number, minute: number): Date {
  const next = new Date(now)
  next.setHours(hour, minute, 0, 0)

  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1)
  }

  return next
}

export function startDailySummaryAutomationJob() {
  const config = parseScheduleTime(process.env.DAILY_SUMMARY_AUTO_TIME)

  const scheduleNext = () => {
    const now = new Date()
    const next = getNextRunTime(now, config.hour, config.minute)
    const delayMs = Math.max(1000, next.getTime() - now.getTime())

    console.log(`[daily-summary-auto] Next run at ${next.toLocaleString()} (DAILY_SUMMARY_AUTO_TIME=${config.label})`)

    setTimeout(async () => {
      try {
        const result = await runAutomaticDailySummary({ force: false })
        if (result.skipped) {
          console.log(`[daily-summary-auto] Skipped automatic generation (${result.reason}) for ${result.dayKey}`)
        } else {
          console.log(`[daily-summary-auto] Generated automatic summary for ${result.dayKey}`)
        }
      } catch (err: any) {
        console.error('[daily-summary-auto] Generation failed:', err?.message || err)
      } finally {
        scheduleNext()
      }
    }, delayMs)
  }

  scheduleNext()
}
