export const HISTORY_DAYS = 28
export const HISTORY_PAGE_SIZE = 50

// The tracker and initial list use calendar days in local time, including today.
export function historyVisibleCount(
  newestFirst: readonly { createdAt: number }[],
  olderPages: number,
  today: Date,
) {
  const cutoff = new Date(today)
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - HISTORY_DAYS + 1)
  const firstOlder = newestFirst.findIndex(session => session.createdAt < cutoff.getTime())
  if (firstOlder === -1) return newestFirst.length
  return Math.min(newestFirst.length, firstOlder + olderPages * HISTORY_PAGE_SIZE)
}
