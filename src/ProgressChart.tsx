import { useMemo, useRef, useState, type PointerEvent } from 'react'
import type { ProgressMetric, ProgressPeriod, ProgressPoint, ProgressSeries } from './progressAnalysis'
import { formatProgressValue } from './progressAnalysis'

const CHART_WIDTH = 320
const CHART_HEIGHT = 224
const PLOT_LEFT = 57
const PLOT_RIGHT = 310
const PLOT_TOP = 12
const PLOT_BOTTOM = 194

type ChartDomain = {
  min: number
  max: number
  ticks: number[]
}

function niceStep(value: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, Number.EPSILON)))
  const fraction = value / power
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  return niceFraction * power
}

function buildChartDomain(values: number[]): ChartDomain {
  const rawMin = Math.min(...values)
  const rawMax = Math.max(...values)
  const rawRange = rawMax - rawMin
  const padding = rawRange > 0 ? rawRange * 0.12 : rawMax > 0 ? Math.max(1.25, rawMax * 0.08) : 2.5
  const paddedMin = Math.max(0, rawMin - padding)
  const paddedMax = rawMax + padding
  const step = Math.max(0.01, Math.round(niceStep((paddedMax - paddedMin) / 4) * 100) / 100)
  const min = rawMin === 0 ? 0 : Math.floor(paddedMin / step) * step
  const max = Math.max(step, Math.ceil(paddedMax / step) * step)
  const ticks: number[] = []
  for (let value = min; value <= max + step / 2; value += step) {
    ticks.push(Math.round(value * 100) / 100)
  }
  return { min, max, ticks }
}

function formatAxisValue(value: number) {
  return String(Math.round(value * 100) / 100)
}

const formatPointDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format

// Selecting a point shouldn't recalculate the path, axis labels or visible markers.
function buildPlot(points: ProgressPoint[]) {
  const values = points.map((point) => point.value)
  const dates = points.map((point) => point.createdAt)
  const minDate = Math.min(...dates)
  const maxDate = Math.max(...dates)
  const dateRange = maxDate - minDate
  const domain = buildChartDomain(values)
  const valueRange = domain.max - domain.min
  const x = (timestamp: number) =>
    dateRange === 0
      ? (PLOT_LEFT + PLOT_RIGHT) / 2
      : PLOT_LEFT + ((timestamp - minDate) / dateRange) * (PLOT_RIGHT - PLOT_LEFT)
  const y = (value: number) =>
    PLOT_BOTTOM - ((value - domain.min) / valueRange) * (PLOT_BOTTOM - PLOT_TOP)
  const includeAxisYear = new Date(minDate).getFullYear() !== new Date(maxDate).getFullYear()
  const formatChartDate = new Intl.DateTimeFormat(
    undefined, includeAxisYear ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' },
  ).format
  const firstDateLabel = formatChartDate(minDate)
  const lastDateLabel = formatChartDate(maxDate)
  const middleDateLabel = formatChartDate(minDate + dateRange / 2)
  const middle = (PLOT_LEFT + PLOT_RIGHT) / 2
  const dateTicks: { label: string; x: number; anchor: 'start' | 'middle' | 'end' }[] = []
  if (firstDateLabel === lastDateLabel) {
    dateTicks.push({ label: firstDateLabel, x: middle, anchor: 'middle' })
  } else {
    dateTicks.push({ label: firstDateLabel, x: PLOT_LEFT, anchor: 'start' })
    if (middleDateLabel !== firstDateLabel && middleDateLabel !== lastDateLabel) {
      dateTicks.push({ label: middleDateLabel, x: middle, anchor: 'middle' })
    }
    dateTicks.push({ label: lastDateLabel, x: PLOT_RIGHT, anchor: 'end' })
  }
  const doneCount = points.filter((point) => point.result === 'success').length
  const failedCount = points.length - doneCount
  const path = points
    .map((point, index) => `${index === 0 || point.perHand !== points[index - 1].perHand ? 'M' : 'L'} ${x(point.createdAt)} ${y(point.value)}`)
    .join(' ')

  // Keep the full history in the line and list. Taps and drags share the visible dots.
  const dense = points.some((point, index) => index > 0 && x(point.createdAt) - x(points[index - 1].createdAt) < 11)
  const radius = points.length === 1 ? 5 : dense ? 2.6 : 3.5
  const gap = dense ? 7.5 : 11
  const markers: ProgressPoint[] = []
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i]
    let overlaps = false
    for (let j = markers.length - 1; j >= 0; j--) {
      const dx = x(markers[j].createdAt) - x(point.createdAt)
      if (dx >= gap) break
      if (Math.hypot(dx, y(markers[j].value) - y(point.value)) < gap) {
        overlaps = true
        break
      }
    }
    if (!overlaps) markers.push(point)
  }
  markers.reverse()
  return { domain, x, y, dateTicks, doneCount, failedCount, path, dense, radius, markers }
}

export function ProgressChart({ series, metric, period, onOpenWorkout }: {
  series: ProgressSeries
  metric: ProgressMetric
  period: ProgressPeriod
  onOpenWorkout: (point: ProgressPoint) => void
}) {
  const points = series.points
  const [selectedId, setSelectedId] = useState<string>()
  const gesture = useRef<{ x: number; y: number; initialId?: string; axis?: 'x' | 'y' } | null>(null)
  const weightLabel = (point: ProgressPoint) => `${point.load} kg ${point.perHand ? 'per hand' : 'total'}`
  const measureLabel = (point: ProgressPoint) => metric === 'load'
    ? weightLabel(point)
    : `${formatProgressValue(point.value)} ${point.perHand ? 'per hand' : 'total'}`
  const pointLabel = (point: ProgressPoint) =>
    `${formatPointDate(point.createdAt)} · ${measureLabel(point)} · ${point.reps} ${point.reps === 1 ? 'rep' : 'reps'} · ${point.result === 'success' ? 'Done' : 'Failed'}`
  const chartLabel = metric === 'load' ? 'Logged weight' : 'Estimated one rep max'
  const { domain, x, y, dateTicks, doneCount, failedCount, path, dense, radius, markers } =
    useMemo(() => buildPlot(points), [points])
  const latest = points[points.length - 1]
  const selection = markers.find(point => point.sessionId === selectedId)
  const selected = selection ?? latest
  // Don't restore a hidden selection when the user expands the range again.
  if (selectedId !== undefined && !selection) setSelectedId(undefined)

  const inspect = (event: PointerEvent<SVGSVGElement>, dragging: boolean) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = CHART_WIDTH / rect.width
    const px = (event.clientX - rect.left) * scale
    const py = (event.clientY - rect.top) * CHART_HEIGHT / rect.height
    const distance = (point: ProgressPoint) => Math.hypot(x(point.createdAt) - px, y(point.value) - py)
    if (!dragging) {
      const nearest = markers.reduce((a, b) => distance(a) < distance(b) ? a : b)
      const hitRadius = event.pointerType === 'touch' ? 22 * scale : radius + (dense ? 0.75 : 1) * scale
      if (distance(nearest) <= hitRadius) setSelectedId(nearest.sessionId)
      return
    }
    const nearest = markers.reduce((best, point) => {
      const dx = Math.abs(x(point.createdAt) - px) - Math.abs(x(best.createdAt) - px)
      if (dx === 0) return distance(point) < distance(best) ? point : best
      return dx < 0 ? point : best
    })
    setSelectedId(nearest.sessionId)
  }

  const trackGesture = (event: PointerEvent<SVGSVGElement>, releasing: boolean) => {
    const start = gesture.current
    if (!start || !event.isPrimary) return
    const dx = Math.abs(event.clientX - start.x)
    const dy = Math.abs(event.clientY - start.y)
    if (!start.axis && Math.max(dx, dy) >= 5) start.axis = dx >= dy ? 'x' : 'y'
    if (start.axis === 'x') inspect(event, true)
    else if (!start.axis && releasing) inspect(event, false)
    if (releasing) gesture.current = null
  }

  return (
    <>
      <svg
          className={points.length > 1 ? 'progress-chart interactive' : 'progress-chart'}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || points.length < 2) return
            gesture.current = { x: event.clientX, y: event.clientY, initialId: selectedId }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => trackGesture(event, false)}
          onPointerUp={(event) => trackGesture(event, true)}
          onPointerCancel={(event) => {
            // Vertical page scrolling can start with a few pointer moves.
            if (!event.isPrimary || !gesture.current) return
            setSelectedId(gesture.current.initialId)
            gesture.current = null
          }}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={`${series.name} ${chartLabel.toLowerCase()} chart. ${points.length} ${points.length === 1 ? 'attempt' : 'attempts'}: ${doneCount} done, ${failedCount} failed.`}
        >
          <title>{chartLabel} over time</title>
          <text className="progress-chart-unit" x={PLOT_LEFT} y={PLOT_TOP}>kg</text>
          {domain.ticks.map((tick) => (
            <g key={tick}>
              <line className="progress-grid-line" x1={PLOT_LEFT} x2={PLOT_RIGHT} y1={y(tick)} y2={y(tick)} />
              <text className="progress-y-label" x={PLOT_LEFT - 7} y={y(tick)}>{formatAxisValue(tick)}</text>
            </g>
          ))}
          {dateTicks.map(tick => (
            <text className="progress-x-label" key={tick.label} x={tick.x} y={CHART_HEIGHT - 5} textAnchor={tick.anchor}>
              {tick.label}
            </text>
          ))}
          {selection && <line className="progress-selection" x1={x(selected.createdAt)} x2={x(selected.createdAt)}
            y1={PLOT_TOP} y2={PLOT_BOTTOM} />}
          <g className={dense ? 'progress-series dense' : 'progress-series'}>
            {points.length > 1 && <path className="progress-series-path" d={path} />}
            {markers.map((point) => (
              <circle
                className={`progress-point${point.result === 'failure' ? ' failed' : ''}`}
                key={point.sessionId}
                cx={x(point.createdAt)}
                cy={y(point.value)}
                r={radius}
              >
                <title>{pointLabel(point)}</title>
              </circle>
            ))}
          </g>
        </svg>

      <button className="progress-latest-attempt" type="button" onClick={() => onOpenWorkout(selected)}>
        <span className="progress-latest-main">
          <small>
            {selected === latest ? 'Latest attempt' : 'Selected attempt'} · <time dateTime={new Date(selected.createdAt).toISOString()}>{formatPointDate(selected.createdAt)}</time>
          </small>
          <strong>
            {measureLabel(selected)} · <em className={selected.result === 'success' ? 'result-done' : 'result-failed'}>{selected.result === 'success' ? 'Done' : 'Failed'}</em>
          </strong>
        </span>
        <span className="progress-picker-chevron progress-latest-chevron" aria-hidden="true" />
      </button>

      {points.length > 1 && <AttemptList key={`${metric}:${period}`} points={points} selected={selected}
        measureLabel={measureLabel} onOpenWorkout={onOpenWorkout} />}
    </>
  )
}

// Changing a filter collapses the long list without resetting the chart selection.
function AttemptList({ points, selected, measureLabel, onOpenWorkout }: {
  points: readonly ProgressPoint[]
  selected: ProgressPoint
  measureLabel: (point: ProgressPoint) => string
  onOpenWorkout: (point: ProgressPoint) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <details className="progress-attempts" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><span>{selected === points[points.length - 1] ? 'View previous attempts' : 'View other attempts'}</span><span className="progress-picker-chevron" aria-hidden="true" /></summary>
      {open && <div className="progress-attempt-list">
        {points.filter(point => point !== selected).reverse().map((point) => (
          <button type="button" key={point.sessionId} onClick={() => onOpenWorkout(point)}>
            <span><strong>{formatPointDate(point.createdAt)}</strong><small>{measureLabel(point)}</small></span>
            <em className={point.result === 'success' ? 'result-done' : 'result-failed'}>{point.result === 'success' ? 'Done' : 'Failed'}</em>
            <span className="progress-picker-chevron" aria-hidden="true" />
          </button>
        ))}
      </div>}
    </details>
  )
}
