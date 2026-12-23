import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

type DialogProps = {
  title: string
  focusContainer?: boolean
  children: ReactNode
}

export function Dialog({ title, children, focusContainer = false }: DialogProps) {
  const dialogRef = useRef<HTMLElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousHtmlOverflow = document.documentElement.style.overflow
    const previousBodyOverflow = document.body.style.overflow
    if (!dialog) return

    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'

    const focusableSelector =
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
    const frame = window.requestAnimationFrame(() => (focusContainer ? dialog : focusable()[0] ?? dialog).focus())

    const keepFocusInside = (event: KeyboardEvent) => {
      // A confirmation can cover a picker. Only the top dialog owns Escape and Tab.
      const dialogs = document.querySelectorAll('[role="dialog"]')
      if (dialogs[dialogs.length - 1] !== dialog) return
      if (event.key === 'Escape') {
        event.preventDefault()
        window.history.back()
        return
      }
      if (event.key !== 'Tab') return

      const controls = focusable()
      if (controls.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', keepFocusInside)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', keepFocusInside)
      document.documentElement.style.overflow = previousHtmlOverflow
      document.body.style.overflow = previousBodyOverflow
      previouslyFocused?.focus({ preventScroll: true })
    }
  }, [focusContainer])

  // Switching between the recovery list and a copy reuses this dialog, but
  // removes the focused button. Start the new view at its heading.
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.scrollTop = 0
    if (document.activeElement === document.body) dialog.focus({ preventScroll: true })
  }, [title])

  return (
    <div className="dialog-backdrop" role="presentation">
      <section className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={dialogRef} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </section>
    </div>
  )
}
