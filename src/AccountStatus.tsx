import { useEffect, useState, type ReactNode } from 'react'

export function RetryNotice({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(1, Math.ceil((at - now) / 1000))
  const minutes = Math.ceil(seconds / 60)
  const wait = seconds >= 60 ? minutes + (minutes === 1 ? ' minute' : ' minutes')
    : seconds + (seconds === 1 ? ' second' : ' seconds')
  return <small>Cloud busy. Retrying in {wait}.</small>
}

type Props = {
  saving: boolean
  storageError: boolean
  accountState: string
  accountLabel: string
  retryAt: number
  lastSync: string | null
  lastSyncDate: string | null
  lastFailure: string
  pending: number
  installedBuild: number | null
  children?: ReactNode
}

export function AccountStatus(props: Props) {
  const { storageError, saving, retryAt, accountState, accountLabel } = props
  const webBuild = /\/(?:App|index)-([\w-]+)\.js$/.exec(import.meta.url)?.[1]
  const waiting = retryAt > 0 && accountState === 'error'
  return (
    <div className="account-status account-summary">
      <div aria-live="polite">
        <div className="account-pair">
          <strong>Phone</strong>
          <span className={'sync-status ' + (storageError ? 'error' : saving ? 'syncing' : 'synced')}>
            <i aria-hidden="true" />{storageError ? 'Save failed' : saving ? 'Saving…' : 'Saved'}
          </span>
        </div>
        <div className="account-pair">
          <strong>Account</strong>
          <span className={'sync-status ' + (waiting ? 'update' : accountState)}>
            <i aria-hidden="true" />{waiting ? 'Waiting' : accountLabel}
          </span>
        </div>
      </div>
      {retryAt > 0 ? <RetryNotice at={retryAt} /> : props.lastSync && <small>Last synced {props.lastSync}</small>}
      {props.children}
      <details className="sync-details">
        <summary tabIndex={0}>Sync details</summary>
        <dl>
          <div><dt>Build</dt><dd>{props.installedBuild !== null && 'Android ' + props.installedBuild + ' · '}Web{webBuild && ' ' + webBuild}</dd></div>
          <div><dt>Last sync</dt><dd>{props.lastSyncDate ?? 'Not yet'}</dd></div>
          <div><dt>Pending copies</dt><dd>{props.pending}</dd></div>
          <div><dt>Last issue</dt><dd>{props.lastFailure || 'None this session'}</dd></div>
        </dl>
      </details>
    </div>
  )
}
