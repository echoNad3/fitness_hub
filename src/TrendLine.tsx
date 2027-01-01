import { useId, useMemo, useRef, type PointerEvent } from 'react'
import { formatProgressValue } from './progressAnalysis'
import { buildPlot, formatPointDate, RIGHT, WIDTH, type Sample } from './progressPlot'

export function TrendPaths({ path, area }: { path: string; area: string }) {
  const gradient = useId()
  return (
    <>
      <defs>
        <linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="var(--accent)" stopOpacity=".21" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="progress-area" d={area} fill={`url(#${gradient})`} />
      <path className="progress-series-path" d={path} />
    </>
  )
}

type TrendProps = {
  points: readonly Sample[]
  label: string
  unit: 'percent' | 'load' | 'estimated-1rm'
  selected: number | null
  onSelect: (index: number | null) => void
}

export function TrendLine({ points, label, unit, selected, onSelect }: TrendProps) {
  const gesture = useRef<{ x: number; y: number; initial: number | null; axis?: 'x' | 'y' } | null>(null)
  const percent = unit === 'percent'
  const plot = useMemo(() => buildPlot(points, percent), [points, percent])
  const { x, y, left, top, bottom, height } = plot
  const point = selected === null ? undefined : points[selected]
  const px = point ? x(point.createdAt) : 0
  const py = point ? y(point.value) : 0
  const formatted = (value: number) => percent ? Math.round(value * 10) / 10 + '%'
    : unit === 'load' ? value + ' kg' : formatProgressValue(value)
  const tooltip = point && `${formatPointDate(point.createdAt)} · ${formatted(point.value)}`
  const half = Math.min(WIDTH / 2, Math.max(87, (tooltip?.length ?? 0) * 3.8 + 9))
  const tx = Math.max(half, Math.min(px, WIDTH - half))
  const ty = py < top + 44 ? py + 28 : py - 28

  function inspect(event: PointerEvent<SVGSVGElement>, dragging: boolean) {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = WIDTH / rect.width
    const targetX = (event.clientX - rect.left) * scale
    const targetY = (event.clientY - rect.top) * height / rect.height
    const tolerance = (event.pointerType === 'touch' ? 22 : 10) * scale
    let best = 0
    let distance = Infinity
    let nearLine = false
    for (let i = 0; i < points.length; i++) {
      const current = points[i]
      const dx = x(current.createdAt) - targetX
      const dy = y(current.value) - targetY
      if (Math.abs(dx) < distance || (Math.abs(dx) === distance && Math.abs(dy) < Math.abs(y(points[best].value) - targetY))) {
        best = i
        distance = Math.abs(dx)
      }
      if (dragging || nearLine) continue
      // Taps between samples can hit a sloping line. Ignore empty space outside it.
      const prev = i && points[i - 1].perHand === current.perHand ? points[i - 1] : current
      const ax = x(prev.createdAt) - targetX
      const ay = y(prev.value) - targetY
      const vx = dx - ax
      const vy = dy - ay
      const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / (vx * vx + vy * vy || 1)))
      nearLine = Math.hypot(ax + t * vx, ay + t * vy) <= tolerance
    }
    if (dragging || nearLine) onSelect(best)
  }

  function track(event: PointerEvent<SVGSVGElement>, release: boolean) {
    const start = gesture.current
    if (!start || !event.isPrimary) return
    const dx = Math.abs(event.clientX - start.x)
    const dy = Math.abs(event.clientY - start.y)
    if (!start.axis && Math.max(dx, dy) >= 5) start.axis = dx >= dy ? 'x' : 'y'
    if (start.axis === 'x') inspect(event, true)
    else if (!start.axis && release) inspect(event, false)
    if (release) gesture.current = null
  }

  return (
    <svg className="progress-chart" viewBox={`0 0 ${WIDTH} ${height}`} role="img"
      aria-label={tooltip ? `${label} ${tooltip}` : label}
      tabIndex={0}
      onKeyDown={event => {
        const last = points.length - 1
        if (event.key === 'Escape') onSelect(null)
        else if (event.key === 'Home') onSelect(0)
        else if (event.key === 'End') onSelect(last)
        else if (event.key === 'ArrowLeft') onSelect(Math.max(0, (selected ?? last) - 1))
        else if (event.key === 'ArrowRight') onSelect(Math.min(last, (selected ?? last) + 1))
        else return
        event.preventDefault()
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        gesture.current = { x: event.clientX, y: event.clientY, initial: selected }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => track(event, false)}
      onPointerUp={event => track(event, true)}
      onPointerCancel={event => {
        if (event.isPrimary && gesture.current) {
          onSelect(gesture.current.initial)
          gesture.current = null
        }
      }}
    >
      <title>{label}</title>
      {!percent && <text className="progress-chart-unit" x={left} y={top}>kg</text>}
      {plot.ticks.map(tick => (
        <g key={tick} className={percent && tick === 100 ? 'progress-baseline' : undefined}>
          <line className="progress-grid-line" x1={left} x2={RIGHT} y1={y(tick)} y2={y(tick)} />
          <text className="progress-y-label" x={left - 8} y={y(tick)}>{tick}{percent && '%'}</text>
        </g>
      ))}
      {plot.dates.map(tick => (
        <text className="progress-x-label" key={tick.label} x={tick.x} y={bottom + 26} textAnchor={tick.anchor}>
          {tick.label}
        </text>
      ))}
      <TrendPaths path={plot.path} area={plot.area} />
      {point && (
        <g className="progress-tooltip">
          <line className="progress-selection" x1={px} x2={px} y1={top} y2={bottom} />
          <rect x={tx - half} y={ty - 15} width={half * 2} height="30" rx="8" />
          <text x={tx} y={ty + 4.5} textAnchor="middle">{tooltip}</text>
        </g>
      )}
    </svg>
  )
}
