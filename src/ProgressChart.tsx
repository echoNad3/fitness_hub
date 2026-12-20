import { useRef, useState, type PointerEvent } from 'react'
import type { ProgressMetric, ProgressPoint, ProgressSeries } from './progressAnalysis'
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

function formatChartDate(timestamp: number, includeYear = false) {
  return new Intl.DateTimeFormat(
    undefined,
    includeYear ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' },
  ).format(timestamp)
}

const formatPointDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format

function changeLabel(points: ProgressSeries['points'], metric: ProgressMetric) {
  const scale = metric === 'load' ? 100 : 10
  const change = Math.round(points[points.length - 1].value * scale) - Math.round(points[0].value * scale)
  if (change === 0) return 'No change'
  return `${change > 0 ? '+' : '−'}${Math.abs(change) / scale} kg`
}

export function ProgressChart({ series, metric, onOpenWorkout }: {
  series: ProgressSeries
  metric: ProgressMetric
  onOpenWorkout: (point: ProgressPoint) => void
}) {
  const points = series.points
  const [selectedId, setSelectedId] = useState<string>()
  const [listOpen, setListOpen] = useState(false)
  const gesture = useRef<{ x: number; y: number; initialId?: string } | null>(null)
  const weightLabel = (point: ProgressPoint) => `${point.load} kg ${point.perHand ? 'per hand' : 'total'}`
  const measureLabel = (point: ProgressPoint) => metric === 'load'
    ? weightLabel(point)
    : `${formatProgressValue(point.value)} ${point.perHand ? 'per hand' : 'total'}`
  const pointLabel = (point: ProgressPoint) =>
    `${formatPointDate(point.createdAt)} · ${measureLabel(point)} · ${point.reps} reps · ${point.result === 'success' ? 'Done' : 'Failed'}`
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
  const firstDateLabel = formatChartDate(minDate, includeAxisYear)
  const lastDateLabel = formatChartDate(maxDate, includeAxisYear)
  const dateTicks =
    dateRange === 0 || firstDateLabel === lastDateLabel
      ? [{ value: minDate, anchor: 'middle' as const }]
      : [
          { value: minDate, anchor: 'start' as const },
          { value: minDate + dateRange / 2, anchor: 'middle' as const },
          { value: maxDate, anchor: 'end' as const },
        ]
  const chartLabel = metric === 'load' ? 'Logged weight' : 'Estimated one rep max'
  const latest = series.points[series.points.length - 1]
  const selected = points.find(point => point.sessionId === selectedId) ?? latest
  const sameUnits = points.every(point => point.perHand === latest.perHand)
  const change = latest.value - series.points[0].value
  const doneCount = points.filter((point) => point.result === 'success').length
  const failedCount = points.length - doneCount
  const path = series.points
    .map((point, index) => `${index === 0 || point.perHand !== points[index - 1].perHand ? 'M' : 'L'} ${x(point.createdAt)} ${y(point.value)}`)
    .join(' ')

  // Thin only the markers. Keep every attempt in the line, touch targets and history.
  const markers: ProgressPoint[] = []
  for (const point of points) {
    if (point === selected) continue
    const previous = markers[markers.length - 1]
    if (points.length > 20 && (
      Math.abs(x(selected.createdAt) - x(point.createdAt)) < 12 ||
      (previous && x(point.createdAt) - x(previous.createdAt) < 12)
    )) continue
    markers.push(point)
  }
  markers.push(selected)

  const inspect = (event: PointerEvent<SVGSVGElement>) => {
    if (points.length < 2 || !event.isPrimary) return
    const rect = event.currentTarget.getBoundingClientRect()
    const px = (event.clientX - rect.left) * CHART_WIDTH / rect.width
    const py = (event.clientY - rect.top) * CHART_HEIGHT / rect.height
    const nearest = points.reduce((best, point) => {
      const dx = Math.abs(x(point.createdAt) - px) - Math.abs(x(best.createdAt) - px)
      if (dx === 0) return Math.abs(y(point.value) - py) < Math.abs(y(best.value) - py) ? point : best
      return dx < 0 ? point : best
    })
    setSelectedId(nearest.sessionId)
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
          onPointerMove={(event) => {
            const start = gesture.current
            if (!start || !event.isPrimary) return
            const dx = Math.abs(event.clientX - start.x)
            if (dx >= 5 && dx >= Math.abs(event.clientY - start.y)) inspect(event)
          }}
          onPointerUp={(event) => {
            if (!event.isPrimary || !gesture.current) return
            gesture.current = null
            inspect(event)
          }}
          onPointerCancel={(event) => {
            // Vertical page scrolling can start with a few pointer moves.
            if (!event.isPrimary || !gesture.current) return
            setSelectedId(gesture.current.initialId)
            gesture.current = null
          }}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={`${series.name} ${chartLabel.toLowerCase()} chart. ${points.length} attempts: ${doneCount} done, ${failedCount} failed.`}
        >
          <title>{chartLabel} over time</title>
          <text className="progress-chart-unit" x={PLOT_LEFT} y={PLOT_TOP}>kg</text>
          {domain.ticks.map((tick) => (
            <g key={tick}>
              <line className="progress-grid-line" x1={PLOT_LEFT} x2={PLOT_RIGHT} y1={y(tick)} y2={y(tick)} />
              <text className="progress-y-label" x={PLOT_LEFT - 7} y={y(tick)}>{formatAxisValue(tick)}</text>
            </g>
          ))}
          {dateTicks.map((tick, index) => (
            <text
              className="progress-x-label"
              key={`${tick.value}-${index}`}
              x={dateRange === 0 || firstDateLabel === lastDateLabel ? (PLOT_LEFT + PLOT_RIGHT) / 2 : x(tick.value)}
              y={CHART_HEIGHT - 5}
              textAnchor={tick.anchor}
            >
              {formatChartDate(tick.value, includeAxisYear)}
            </text>
          ))}
          <g className="progress-series">
            {points.length > 1 && <path className="progress-series-path" d={path} />}
            {markers.map((point) => (
              <circle
                className={`progress-point${point.result === 'failure' ? ' failed' : ''}`}
                key={point.sessionId}
                cx={x(point.createdAt)}
                cy={y(point.value)}
                r={points.length === 1 || (selectedId && selected === point) ? 5 : 3.5}
              >
                <title>{pointLabel(point)}</title>
              </circle>
            ))}
          </g>
        </svg>

      <button className="progress-latest-attempt" type="button" onClick={() => onOpenWorkout(selected)}>
        <span className="progress-latest-main">
          <small>{selected === latest ? 'Latest attempt' : 'Selected attempt'}</small>
          <strong>{formatPointDate(selected.createdAt)}</strong>
          <span>{measureLabel(selected)} · <em className={selected.result === 'success' ? 'result-done' : 'result-failed'}>{selected.result === 'success' ? 'Done' : 'Failed'}</em></span>
        </span>
        {selected === latest && points.length > 1 && sameUnits && <span className="progress-period-change">
          <strong className={change > 0 ? 'up' : change < 0 ? 'down' : undefined}
            aria-label={`Period change ${changeLabel(series.points, metric)}`}>
            {changeLabel(series.points, metric)}
          </strong>
        </span>}
        <span className="progress-picker-chevron progress-latest-chevron" aria-hidden="true" />
      </button>

      {points.length > 1 && <details className="progress-attempts" onToggle={event => setListOpen(event.currentTarget.open)}>
        <summary><span>{selected === latest ? 'View previous attempts' : 'View other attempts'}</span><span className="progress-picker-chevron" aria-hidden="true" /></summary>
        {listOpen && <div className="progress-attempt-list">
          {points.filter(point => point !== selected).reverse().map((point) => (
            <button type="button" key={point.sessionId} onClick={() => onOpenWorkout(point)}>
              <span><strong>{formatPointDate(point.createdAt)}</strong><small>{measureLabel(point)}</small></span>
              <em className={point.result === 'success' ? 'result-done' : 'result-failed'}>{point.result === 'success' ? 'Done' : 'Failed'}</em>
              <span className="progress-picker-chevron" aria-hidden="true" />
            </button>
          ))}
        </div>}
      </details>}
    </>
  )
}
