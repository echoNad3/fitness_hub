export type Sample = { createdAt: number; value: number; perHand?: boolean }

export const WIDTH = 346
export const RIGHT = WIDTH - 8
export const formatPointDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format

// Split the line and the fill together. A change from per-hand to total is not a gain.
export function trendPaths(points: readonly Sample[], x: (time: number) => number, y: (value: number) => number, bottom: number) {
  let path = ''
  let area = ''
  let start = 0
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    const first = i === 0 || point.perHand !== points[i - 1].perHand
    const last = i === points.length - 1 || point.perHand !== points[i + 1].perHand
    const px = x(point.createdAt)
    if (first && last) {
      // A single sample in another weight type still needs a visible target.
      path += `M ${px - 3} ${y(point.value)}L ${px + 3} ${y(point.value)}`
      continue
    }
    if (first) start = px
    const command = `${first ? 'M' : 'L'} ${px} ${y(point.value)}`
    path += command
    area += command
    if (last) {
      area += `L ${px} ${bottom} L ${start} ${bottom} Z`
    }
  }
  return { path, area }
}

function dateLabels(first: number, last: number, left: number) {
  const start = new Date(first)
  const end = new Date(last)
  const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()
  const date = new Intl.DateTimeFormat(undefined, sameMonth
    ? { month: 'short', day: 'numeric' } : { month: 'short', year: 'numeric' }).format
  const middle = (left + RIGHT) / 2
  const a = date(first)
  const b = date((first + last) / 2)
  const c = date(last)
  const labels: { label: string; x: number; anchor: 'start' | 'middle' | 'end' }[] = []
  if (a === c) labels.push({ label: a, x: middle, anchor: 'middle' })
  else {
    labels.push({ label: a, x: left, anchor: 'start' })
    if (b !== a && b !== c) labels.push({ label: b, x: middle, anchor: 'middle' })
    labels.push({ label: c, x: RIGHT, anchor: 'end' })
  }
  return labels
}

const rounded = (n: number) => Math.round(n * 100) / 100

// Keep 100% on a grid line, even when the range extends below the starting strength.
export function buildPlot(points: readonly Sample[], percent: boolean) {
  let min = Infinity
  let max = -Infinity
  for (const { value } of points) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const span = max - min
  const padding = span ? span * (percent ? 0 : .08) : Math.max(1, max * .06)
  const low = Math.max(0, min - padding)
  const high = max + padding
  const target = Math.max(.01, (high - low) / 4)
  const factor = 10 ** Math.floor(Math.log10(target))
  const step = rounded(([1, 2, 2.5, 5, 10].find(n => n * factor >= target) ?? 10) * factor)
  const origin = percent ? 100 : 0
  const base = Math.max(0, rounded(origin + Math.floor((low - origin) / step) * step))
  const ticks = Array.from({ length: Math.max(3, Math.ceil((high - base) / step - 1e-8)) + 1 },
    (_, i) => rounded(base + i * step))
  // The axis can be clamped to zero after a very large gain. Replace a nearby
  // label rather than drawing it on top of the 100% reference.
  if (percent && !ticks.includes(100)) {
    const near = ticks.findIndex(tick => Math.abs(tick - 100) < .75 * step)
    if (near >= 0) ticks[near] = 100
    else ticks.splice(1, 0, 100)
  }
  const ceiling = Math.max(...ticks)
  const left = Math.max(percent ? 49 : 37, Math.max(...ticks.map(tick => String(tick).length)) * 8 + (percent ? 22 : 10))
  const top = percent ? 12 : 20
  const bottom = percent ? 142 : 176
  const first = points[0].createdAt
  const last = points[points.length - 1].createdAt
  const x = (t: number) => first === last ? (left + RIGHT) / 2 : rounded(left + (t - first) / (last - first) * (RIGHT - left))
  const y = (v: number) => rounded(bottom - (v - base) / (ceiling - base) * (bottom - top))
  return {
    ...trendPaths(points, x, y, bottom), ticks, x, y, left, top, bottom,
    height: bottom + 33, dates: dateLabels(first, last, left),
  }
}
