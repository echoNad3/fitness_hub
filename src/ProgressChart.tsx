import { useMemo, useState } from 'react'
import { estimateOneRepMax, formatProgressValue, type ProgressMetric, type ProgressPeriod, type ProgressPoint, type ProgressSeries } from './progressAnalysis'
import { TrendLine } from './TrendLine'
import { formatPointDate } from './progressPlot'

export function EmptyChart({ message }: { message: string }) {
  return (
    <div className="progress-empty-chart" role="img" aria-label={message}>
      <span /><span /><span /><span />
      <strong>{message}</strong>
    </div>
  )
}

export function ProgressChart({ series, metric, period, onOpenWorkout }: {
  series: ProgressSeries
  metric: ProgressMetric
  period: ProgressPeriod
  onOpenWorkout: (point: ProgressPoint) => void
}) {
  const [selectedId, setSelectedId] = useState<string>()
  // The list always includes all logged attempts. Only chartable Done results can be selected on the line.
  const { attempts, points, done } = useMemo(() => {
    const attempts = series.points.map(point => {
      const value = metric === 'load' ? point.load : estimateOneRepMax(point.load, point.reps)
      return { ...point, value }
    })
    const done = attempts.filter(point => point.result === 'success')
    const points = done.filter((point): point is ProgressPoint => point.value !== null)
    return { attempts, points, done }
  }, [series, metric])
  const index = selectedId === undefined ? -1 : points.findIndex(point => point.sessionId === selectedId)
  if (index < 0 && selectedId !== undefined) setSelectedId(undefined)
  const latest = points[points.length - 1]
  const selected = index < 0 ? latest : points[index]
  const measureLabel = (point: typeof attempts[number]) => {
    const value = point.value === null ? 'No estimate' : metric === 'load' ? `${point.load} kg` : formatProgressValue(point.value)
    return point.value === null ? value : `${value} ${point.perHand ? 'per hand' : 'total'}`
  }
  const total = attempts.length
  const count = `${total} ${total === 1 ? 'attempt' : 'attempts'}`
  const context = done.length === points.length
    ? `${done.length === total ? count : `${done.length} of ${count}`} done`
    : `${points.length} ${points.length === 1 ? 'estimate' : 'estimates'} from ${done.length} ${done.length === 1 ? 'attempt' : 'attempts'} done`
  const latestLabel = latest === done[done.length - 1] ? 'Last completed' : 'Last estimate'
  const measure = metric === 'load' ? 'logged weight' : 'estimated one rep max'
  const canDraw = points.some((point, i) => i > 0 && point.perHand === points[i - 1].perHand)
  const empty = !done.length ? 'No attempts marked Done in this range.'
    : !points.length ? 'No estimated 1RM data in this range. Reps must be 1–30.'
      : points.length === 1 ? 'Mark another attempt Done to see a trend.'
        : 'Log two Done attempts with the same weight type to see a trend.'

  return (
    <>
      <span className="progress-context">{context}</span>
      {canDraw ? (
        <TrendLine unit={metric} points={points} selected={index < 0 ? null : index}
          label={`${series.name} ${measure} chart. ${points.length} attempts marked Done.`}
          onSelect={i => setSelectedId(i === null ? undefined : points[i].sessionId)} />
      ) : <EmptyChart message={empty} />}

      {selected && (
        <button className="progress-latest-attempt" type="button" onClick={() => onOpenWorkout(selected)}>
          <span className="progress-latest-main">
            <small>
              {selected === latest ? latestLabel : 'Selected attempt'} · <time dateTime={new Date(selected.createdAt).toISOString()}>{formatPointDate(selected.createdAt)}</time>
            </small>
            <strong>{measureLabel(selected)} · <em className="result-done">Done</em></strong>
          </span>
          <span className="progress-picker-chevron progress-latest-chevron" aria-hidden="true" />
        </button>
      )}

      {(total > 1 || !selected) && (
        <AttemptList key={`${metric}:${period}`} initiallyOpen={!selected} points={attempts} measureLabel={measureLabel}
          onOpenWorkout={i => onOpenWorkout(series.points[i])} />
      )}
    </>
  )
}

// Keep unmeasurable attempts available in History even when Estimated 1RM is selected.
type Attempt = Omit<ProgressPoint, 'value'> & { value: number | null }

function AttemptList({ points, initiallyOpen, measureLabel, onOpenWorkout }: {
  points: readonly Attempt[]
  initiallyOpen: boolean
  measureLabel: (point: Attempt) => string
  onOpenWorkout: (index: number) => void
}) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details className="progress-attempts" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <span>{points.length === 1 ? 'View attempt' : `View all ${points.length} attempts`}</span>
        <span className="progress-picker-chevron" aria-hidden="true" />
      </summary>
      {open && <div className="progress-attempt-list">
        {points.map((point, i) => (
          <button type="button" key={point.sessionId} onClick={() => onOpenWorkout(i)}>
            <span><strong>{formatPointDate(point.createdAt)}</strong><small>{measureLabel(point)}</small></span>
            <em className={point.result === 'success' ? 'result-done' : 'result-failed'}>{point.result === 'success' ? 'Done' : 'Failed'}</em>
            <span className="progress-picker-chevron" aria-hidden="true" />
          </button>
        )).reverse()}
      </div>}
    </details>
  )
}
