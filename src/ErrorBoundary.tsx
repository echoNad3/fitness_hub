import { Component, type ReactNode } from 'react'
import { hideLaunchScreen } from './launchScreen'

type Props = { children: ReactNode; fallback?: ReactNode }
type State = { failed: boolean }

// Catches render/lifecycle errors so an unexpected throw shows a recovery screen instead of a
// blank page. Reloading does not clear whatever data was successfully saved in localStorage.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch() {
    if (this.props.fallback) return
    // The native splash is held until App mounts; if App crashed instead, drop the splash so the
    // reload screen below is visible.
    void hideLaunchScreen()
  }

  render() {
    if (!this.state.failed) {
      return this.props.children
    }

    if (this.props.fallback) return this.props.fallback
    return (
      <div
        role="alert"
        style={{
          minHeight: '100svh',
          display: 'grid',
          placeContent: 'center',
          gap: 'var(--space-4, 16px)',
          padding: 'var(--space-5, 24px)',
          textAlign: 'center',
          color: 'var(--text)',
          background: 'var(--bg)',
        }}
      >
        <strong style={{ fontSize: 'var(--fs-heading, 19px)', fontWeight: 'var(--fw-bold, 800)' }}>App error</strong>
        <span style={{ color: 'var(--muted)', fontSize: 'var(--fs-label)' }}>
          Your saved workouts are still here. If reloading fails, update Android System WebView and Chrome.
        </span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            justifySelf: 'center',
            minHeight: 'var(--tap, 48px)',
            padding: '0 var(--space-5, 24px)',
            color: 'var(--white)',
            background: 'var(--accent)',
            border: 0,
            borderRadius: 'var(--radius-control, 11px)',
            fontSize: 'var(--fs-body, 17px)',
            fontWeight: 'var(--fw-bold, 800)',
            cursor: 'pointer',
          }}
        >
          Reload
        </button>
      </div>
    )
  }
}
