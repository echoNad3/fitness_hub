import { cloneWorkoutData, parseWeight, scrollBehavior } from './workoutValues'
import { CloudWriteConflictError } from './cloudWrite'
import { syncTransport } from './cloudRequests'
import { AccountStatus, RetryNotice } from './AccountStatus'
import { canonicalRecoveryJson } from './recovery'
import { preserveDamagedAccount, watchWorkoutStorage, workoutOwner, workoutTimestamp, staleWorkoutTab, waitForWorkoutWrites, flagDamagedWorkout } from './workoutStorage'
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ErrorBoundary } from './ErrorBoundary'
import { useCallback, useEffectEvent } from 'react'
// Load these with Home. An update can retire the old chunks while a workout is open offline.
import WorkoutEditorList from './WorkoutEditorList'
import ProgressAnalysisScreen from './ProgressAnalysisScreen'
import type { ChangeEvent, ReactNode, Ref } from 'react'
import './App.css'
import './workout.css'
import './home.css'
import './chrome.css'
import './edit.css'
import './analysis.css'
import './programs.css'
import {
  deleteCloudRecoverySnapshots,
  loadCloudRecoveryDeletedIds,
  loadCloudRecoveryIndex,
  loadCloudRecoverySnapshots,
  loadCloudState,
  saveCloudRecoverySnapshots,
  saveCloudState,
  supabase,
  type CloudState,
} from './cloud'
import {
  chooseSyncDirection,
  hasMeaningfulLocalData,
  initialLocalTimestamp,
  isMeaningfulChange,
  nextLocalTimestamp,
  parseCloudTimestamp,
  syncFailureCategory,
} from './cloudSync'
import {
  clampRestValue,
  nextPendingId,
  restSecondsRemaining,
  REST_STEP_SECONDS,
  resultGuidance,
  resultStreak,
  toggleResult,
  MAX_WORKOUT_DURATION_SECONDS,
  recordedWorkoutDurationMilliseconds,
  WORKOUT_DURATION_STEP_SECONDS,
  workoutDurationSeconds,
  workoutFinishTime,
} from './domain'
import { isRecord, isValidBackup, isValidTemplates, recoverValidSessions, repairTemplateLinks } from './dataValidation'
import { Capacitor } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { cancelRestNotification, scheduleRestNotification } from './restNotifications'
import { fetchLatestApk, readCachedLatestApk, type LatestApk } from './apkVersion'
import { APK_DOWNLOAD_URL } from './appUpdater'
import { useAndroidUpdate } from './useAndroidUpdate'
import { nextDisplayedDownloadProgress } from './appUpdateLogic'
import { formatTimerDuration, formatWorkoutDuration } from './timeFormat'
import { getStored, removeStored, setStored } from './storage'
import { haptics } from './haptics'
import { Dialog } from './Dialog'
import {
  type BackupFileResult,
  cancelBackupRead,
  BackupExportError,
  backupByteLength,
  backupFilename,
  hasNativeBackupFiles,
  MAX_BACKUP_BYTES,
  normalizeBackupContents,
  openNativeBackupFile,
  saveBackupFile,
  splitBackupFiles,
} from './backupFiles'
import { hideLaunchScreen } from './launchScreen'
import { checkForAppUpdate, prepareAppUpdate } from './pwaUpdates'
import { parseStoredRestTimer, restAlertDue } from './restTimerState'
import {
  addRecoverySnapshot,
  automaticRecoveryDue,
  createRecoverySnapshot,
  deleteRecoverySnapshot,
  loadRecoveryStore,
  mergeRecoverySnapshots,
  persistRecoveryStore,
  recoveryBackupData,
  recoveryUploadCopy,
  recoveryDataHash,
  recoveryReasonLabel,
  isProtectedRecoveryCopy,
  isRecoverySnapshot,
  type RecoveryReason,
  type RecoverySnapshot,
  type RecoveryStore,
} from './recovery'
import { checkRecoveryIndex, pendingRecoveryUploads, preserveBeforeCloudReplacement, removedCopyProof, type RecoveryIssue } from './recoverySync'
import { recoveryReady, recoveryStorageUsage, canRepairRecoveryRecord } from './recoveryStorage'
import { readWorkoutData, persistWorkoutData, workoutDataLoadedSafely } from './workoutStorage'
import { historyVisibleCount, HISTORY_DAYS } from './historyPagination'
import type { ExerciseVariant, PreviousResult, ResultStatus, WorkoutId } from './workoutTypes'
import { categoryLabel, muscleColor, muscleColorStyle } from './workoutPresentation'
import { useHoldStepper } from './useHoldStepper'
import {
  createBlankWorkout,
  createProgram,
  MAX_PROGRAM_DAYS,
  MAX_PROGRAMS,
  migrateSessionPrograms,
  newExercise,
  MIN_PROGRAM_DAYS,
  normalizeProgramState,
  programForWorkout,
  snapshotWorkoutForSession,
  workoutNameForIndex,
  type ExerciseGroup,
  type WorkoutProgram,
  type WorkoutTemplate,
} from './programs'


type SessionExercise = {
  weight: number
  setup?: string
  sets?: number
  reps?: number
  // Snapshotted because a future Total/Per hand edit must not rewrite old progress loads.
  // Legacy sessions omit it and fall back to the exercise's current setting.
  perHand?: boolean
  result?: ResultStatus
  // "Increase weight?" confirmation stage (only for exercises whose last result was a success).
  // increaseResolved: the user has confirmed/declined the increase for this session, so the card
  // shows normally. increaseDelta: the pending amount to add while that stage is open (undefined =
  // the "Increase weight by?" prompt before any amount is chosen).
  increaseResolved?: boolean
  increaseDelta?: number
  // Starting weight for today's decision, also captured on the first edit after Failed.
  increaseBase?: number
}

type SessionGroup = {
  activeVariantId: string
  entries: Record<string, SessionExercise>
}

type WorkoutSession = {
  id: string
  workoutId: WorkoutId
  programId: string
  programName: string
  workoutName: string
  workoutSnapshot: WorkoutTemplate
  createdAt: number
  // Set when the workout is completed or explicitly ended early, so History can show its duration.
  finishedAt?: number
  // Explicitly closing a partial workout is different from abandoning it: History keeps the time
  // and shows an amber "Ended early" state instead of the red "Unfinished" state.
  endedEarly?: true
  groupEntries: Record<string, SessionGroup>
}

type AppData = {
  sessions: WorkoutSession[]
  variantPrefs: Record<string, string>
  templates: WorkoutTemplate[]
  programs: WorkoutProgram[]
  activeProgramId: string
  baselineResults: Record<string, PreviousResult>
  expandedBySession: Record<string, string>
  scrollBySession: Record<string, number>
  currentSessionByWorkout: Partial<Record<WorkoutId, string>>
  restSeconds: number
}

type Screen =
  | { name: 'main' }
  | { name: 'global-history' }
  | { name: 'progress-analysis'; exercise?: { id: string; name: string } }
  | { name: 'programs' }
  | { name: 'program'; programId: string }
  | { name: 'settings' }
  | { name: 'session'; workoutId: WorkoutId; sessionId: string; readOnly?: true }

type WeightDialog = {
  sessionId: string
  groupId: string
  variantId: string
  value: string
  perHand: boolean
  error?: string
  // When set, the dialog edits the pending "increase weight by" amount instead of the absolute weight.
  increase?: boolean
}

type PreviousDialog = {
  workoutId: WorkoutId
  sessionId: string
  groupId: string
  variantId: string
}

// Picking which other exercise to link the given one to (for a swap pair).
type LinkDialog = {
  workoutId: WorkoutId
  groupId: string
}

type DurationDialog = {
  sessionId: string
  hours: string
  minutes: string
  error: string
}

type WorkoutSummaryDialog = {
  sessionId: string
  kind: 'complete' | 'ended-early'
  finishedAt: number
}

type AuthDialog = {
  mode: 'in' | 'up'
  email: string
  password: string
  error: string
  note: string
  busy: boolean
}

// Setting a new password: 'change' from the account dialog, 'recovery' after a reset-email link.
type PasswordDialog = {
  mode: 'change' | 'recovery'
  value: string
  error: string
  busy: boolean
}

type CloudUser = {
  id: string
  email: string
}

type SyncStatus = 'idle' | 'checking' | 'syncing' | 'synced' | 'error' | 'conflict'
type RecoverySyncStatus = 'device-only' | 'syncing' | 'synced' | 'error'
type RecoveryDialog = { mode: 'list' } | { mode: 'details'; id: string }

// The account this device last synced with. Lets us tell a continuation (same account → auto
// last-write-wins) from a first sign-in to an account that already has data while this device holds
// its own unsynced changes (→ ask the user which to keep instead of silently overwriting one).
const SYNCED_ACCOUNT_KEY = 'fitness-hub-v1-synced-account'
const SYNCED_VERSION_KEY = 'fitness-hub-v1-synced-version:'
// When this device last completed a successful cloud sync (push or pull), for the account UI.
const LAST_SYNCED_KEY = 'fitness-hub-v1-last-synced'
const REST_TIMER_KEY = 'fitness-hub-rest-timer'
// Where password-reset emails send the user to set a new password (the live web app).
const PUBLIC_APP_URL = 'https://echonad3.github.io/fitness_hub/'
const SYNC_DEBOUNCE_MS = 900
const RECENT_RECOVERY_COUNT = 20
const DEFAULT_REST_SECONDS = 90
const HOME_REFRESH_THRESHOLD_PX = 64
const HOME_REFRESH_MAX_PULL_PX = 96
const HOME_REFRESH_MINIMUM_MS = 450

const defaultWorkouts: WorkoutTemplate[] = [
  {
    id: 'workout-a',
    name: 'Workout A',
    groups: [
      singleExercise({
        id: 'incline-db-chest-press',
        name: 'Incline Dumbbell Press',
        category: 'CHEST',
        setup: '20°',
        sets: 4,
        reps: 8,
        weight: 32,
        perHand: true,
        lastResult: 'missing',
      }, 110),
      singleExercise({
        id: 'chest-supported-row-machine',
        name: 'Machine Row',
        category: 'BACK',
        setup: '5-top',
        sets: 4,
        reps: 10,
        weight: 46.25,
        perHand: false,
        lastResult: 'missing',
      }, 110),
      singleExercise({
        id: 'cable-lateral-raise',
        name: 'Cable Lateral Raise',
        category: 'SHOULDERS',
        setup: 'bottom',
        sets: 3,
        reps: 15,
        weight: 2.5,
        perHand: false,
        lastResult: 'missing',
      }, 80),
      singleExercise({
        id: 'technogym-preacher-curl-machine',
        name: 'Machine Preacher Curl',
        category: 'BICEPS',
        setup: '6-top',
        sets: 3,
        reps: 12,
        weight: 15,
        perHand: false,
        lastResult: 'missing',
      }, 80),
      singleExercise({
        id: 'overhead-cable-triceps-extension',
        name: 'Overhead Cable Extension',
        category: 'TRICEPS',
        setup: '18',
        sets: 3,
        reps: 12,
        weight: 12.5,
        perHand: false,
        lastResult: 'missing',
      }, 80),
      singleExercise({
        id: 'ab-wheel',
        name: 'Ab Wheel Rollout',
        category: 'CORE',
        setup: '',
        sets: 3,
        reps: 10,
        weight: 0,
        perHand: false,
        lastResult: 'missing',
      }, 80),
    ],
  },
  {
    id: 'workout-b',
    name: 'Workout B',
    groups: [
      singleExercise({
        id: 'weighted-dips',
        name: 'Weighted Dip',
        category: 'TRICEPS',
        setup: '',
        sets: 4,
        reps: 8,
        weight: 16.25,
        perHand: false,
        lastResult: 'missing',
      }, 110),
      singleExercise({
        id: 'technogym-lat-pulldown',
        name: 'Machine Lat Pulldown',
        category: 'BACK',
        setup: '7-top',
        sets: 4,
        reps: 10,
        weight: 46.25,
        perHand: false,
        lastResult: 'missing',
      }, 110),
      singleExercise({
        id: 'overhead-db-shoulder-press',
        name: 'Dumbbell Overhead Press',
        category: 'SHOULDERS',
        setup: '',
        sets: 3,
        reps: 8,
        weight: 20,
        perHand: true,
        lastResult: 'missing',
      }, 80),
      singleExercise(
        {
          id: 'seated-cable-chest-fly',
          name: 'Cable Fly',
          category: 'CHEST',
          setup: '16',
          sets: 3,
          reps: 12,
          weight: 7.5,
          perHand: false,
          lastResult: 'missing',
        },
        80,
        { linkId: 'link-chest-fly' },
      ),
      singleExercise(
        {
          id: 'pec-deck-machine-chest-fly',
          name: 'Machine Fly',
          category: 'CHEST',
          setup: '9',
          sets: 3,
          reps: 11,
          weight: 10,
          perHand: false,
          lastResult: 'missing',
        },
        80,
        { linkId: 'link-chest-fly', hidden: true },
      ),
      singleExercise(
        {
          id: 'reverse-cable-flyes',
          name: 'Reverse Cable Fly',
          category: 'SHOULDERS',
          setup: '22',
          sets: 3,
          reps: 12,
          weight: 2.5,
          perHand: false,
          lastResult: 'missing',
        },
        80,
        { linkId: 'link-reverse-fly' },
      ),
      singleExercise(
        {
          id: 'reverse-pec-deck-machine',
          name: 'Reverse Machine Fly',
          category: 'SHOULDERS',
          setup: '3',
          sets: 3,
          reps: 11,
          weight: 10,
          perHand: false,
          lastResult: 'missing',
        },
        80,
        { linkId: 'link-reverse-fly', hidden: true },
      ),
      singleExercise({
        id: 'bulgarian-split-squat',
        name: 'Bulgarian Split Squat',
        category: 'LEGS',
        setup: '',
        sets: 3,
        reps: 10,
        weight: 0,
        perHand: false,
        lastResult: 'missing',
      }, 80),
    ],
  },
]

function singleExercise(
  variant: ExerciseVariant,
  restSeconds = DEFAULT_REST_SECONDS,
  extra?: { hidden?: boolean; linkId?: string },
): ExerciseGroup {
  return {
    id: variant.id,
    activeVariantId: variant.id,
    variants: [variant],
    restSeconds,
    ...extra,
  }
}

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }

  switch (name) {
    case 'back':
      return (
        <svg {...props}>
          <path d="M15 18l-6-6 6-6" />
        </svg>
      )
    case 'forward':
      return (
        <svg {...props}>
          <path d="M9 6l6 6-6 6" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...props}>
          <path d="M4 7h16" />
          <path d="M9 7V4h6v3" />
          <path d="M6 7l1 13h10l1-13" />
          <path d="M10 11v6M14 11v6" />
        </svg>
      )
    case 'download':
      return (
        <svg {...props}>
          <path d="M12 3v12" />
          <path d="M7 10l5 5 5-5" />
          <path d="M5 21h14" />
        </svg>
      )
    case 'upload':
      return (
        <svg {...props}>
          <path d="M12 21V9" />
          <path d="M7 8l5-5 5 5" />
          <path d="M5 21h14" />
        </svg>
      )
    case 'cloud':
      return (
        <svg {...props}>
          <path d="M7 18h10.5a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.8-1.2A3.6 3.6 0 0 0 7 18z" />
        </svg>
      )
    case 'up':
      return (
        <svg {...props}>
          <path d="M6 15l6-6 6 6" />
        </svg>
      )
    case 'down':
      return (
        <svg {...props}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      )
    case 'edit':
      return (
        <svg {...props}>
          <path d="M4 20h4L19 9l-4-4L4 16z" />
          <path d="M14 6l4 4" />
        </svg>
      )
    case 'flag':
      return (
        <svg {...props}>
          <path d="M7 21V4" />
          <path d="M7 5h10l-1.5 3L17 11H7" />
        </svg>
      )
    case 'minus':
      return (
        <svg {...props}>
          <path d="M5 12h14" />
        </svg>
      )
    case 'plus':
      return (
        <svg {...props}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      )
    case 'check':
      return (
        <svg {...props}>
          <path d="M20 6L9 17l-5-5" />
        </svg>
      )
    case 'arrow-up':
      return (
        <svg {...props}>
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
      )
    case 'repeat':
      return (
        <svg {...props}>
          <path d="M17 1l4 4-4 4" />
          <path d="M3 11V9a4 4 0 0 1 4-4h14" />
          <path d="M7 23l-4-4 4-4" />
          <path d="M21 13v2a4 4 0 0 1-4 4H3" />
        </svg>
      )
    case 'clock':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      )
    case 'play':
      return (
        <svg {...props} fill="currentColor" stroke="none">
          <path d="M8 5v14l11-7z" />
        </svg>
      )
    case 'history':
      return (
        <svg {...props}>
          <path d="M3 3v5h5" />
          <path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" />
          <path d="M12 7v5l4 2" />
        </svg>
      )
    case 'refresh':
      return (
        <svg {...props}>
          <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      )
    case 'chart':
      return (
        <svg {...props}>
          <path d="M4 19V5" />
          <path d="M4 19h16" />
          <path d="M6.5 15.5l4-4 3 2 5-6" />
        </svg>
      )
    case 'program':
      return (
        <svg {...props}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <path d="M8 8h8M8 12h8M8 16h5" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...props}>
          <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
          <path d="M1 14h6M9 8h6M17 16h6" />
        </svg>
      )
    case 'bell':
      return (
        <svg {...props}>
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
      )
    case 'close':
      return (
        <svg {...props}>
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      )
    case 'eye':
      return (
        <svg {...props}>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )
    case 'eye-off':
      return (
        <svg {...props}>
          <path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-6.5 0-10-7-10-7a20 20 0 0 1 5.06-5.94" />
          <path d="M9.9 5.24A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a20 20 0 0 1-3.22 4.31" />
          <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
          <path d="M3 3l18 18" />
        </svg>
      )
    case 'grip':
      return (
        <svg {...props} fill="currentColor" stroke="none">
          <circle cx="9" cy="6" r="1.6" />
          <circle cx="15" cy="6" r="1.6" />
          <circle cx="9" cy="12" r="1.6" />
          <circle cx="15" cy="12" r="1.6" />
          <circle cx="9" cy="18" r="1.6" />
          <circle cx="15" cy="18" r="1.6" />
        </svg>
      )
    default:
      return null
  }
}

function WorkoutGuide({ active, icon, full, signed }: {
  active: boolean
  icon: string
  full: string
  signed: string
}) {
  const copy = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const text = copy.current!
    const line = text.parentElement!
    // Measure the actual system font on the open row only. Keep the streak intact
    // and drop the icon before abbreviating a weight change.
    const fit = () => {
      line.removeAttribute('data-tight')
      text.style.fontSize = ''
      text.style.letterSpacing = ''
      text.textContent = full
      if (text.scrollWidth <= text.clientWidth) return
      line.setAttribute('data-tight', '')
      if (text.scrollWidth <= text.clientWidth) return
      text.textContent = signed
      if (text.scrollWidth > text.clientWidth) text.style.letterSpacing = '-0.035em'
      if (text.scrollWidth > text.clientWidth && text.clientWidth > 0) {
        text.style.fontSize = `${100 * (text.clientWidth - 1) / text.scrollWidth}%`
      }
    }
    if (!active) {
      text.textContent = full
      return
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(line)
    return () => observer.disconnect()
  }, [active, full, signed])

  return (
    <span className="ws-guide-line">
      <Icon name={icon} size={18} />
      <span ref={copy} />
    </span>
  )
}

// Password field with an eye toggle to reveal what's being typed. Used by every password entry
// (sign in, create account, change/reset password).
function PasswordInput({
  value,
  autoComplete,
  onChange,
}: {
  value: string
  autoComplete: string
  onChange: (value: string) => void
}) {
  const [show, setShow] = useState(false)

  return (
    <span className="pw-field">
      <input
        className="number-input text-input"
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        className="pw-toggle"
        type="button"
        aria-label={show ? 'Hide password' : 'Show password'}
        aria-pressed={show}
        onClick={() => {
          setShow((current) => !current)
          void haptics.selection()
        }}
      >
        <Icon name={show ? 'eye-off' : 'eye'} size={19} />
      </button>
    </span>
  )
}

function DurationEditor({
  dialog,
  onChange,
  onCancel,
  onSave,
}: {
  dialog: DurationDialog
  onChange: (next: DurationDialog) => void
  onCancel: () => void
  onSave: () => void
}) {
  const hoursRef = useRef(dialog.hours)
  const minutesRef = useRef(dialog.minutes)
  hoursRef.current = dialog.hours
  minutesRef.current = dialog.minutes
  const holdStepper = useHoldStepper()

  const step = (delta: number) => {
    const hours = Number.parseInt(hoursRef.current, 10)
    const minutes = Number.parseInt(minutesRef.current, 10)
    const current =
      (Number.isFinite(hours) ? Math.max(0, hours) : 0) * 60 * 60 +
      (Number.isFinite(minutes) ? Math.max(0, minutes) : 0) * 60
    const next = Math.min(MAX_WORKOUT_DURATION_SECONDS, Math.max(10 * 60, current + delta))
    if (next === current) return false
    const nextHours = String(Math.floor(next / 3600))
    const nextMinutes = String(Math.floor((next % 3600) / 60))
    hoursRef.current = nextHours
    minutesRef.current = nextMinutes
    onChange({ ...dialog, hours: nextHours, minutes: nextMinutes, error: '' })
    return true
  }

  return (
    <Dialog title="Edit duration">
      <div className="set-stepper rest-stepper">
        <button type="button" aria-label="Decrease duration" {...holdStepper.bind(() => step(-WORKOUT_DURATION_STEP_SECONDS))}>
          <Icon name="minus" size={18} />
        </button>
        <div className="rest-mmss">
          <label className="set-rest-field">
            <input
              type="number"
              inputMode="numeric"
              min="0"
              max="3"
              step="1"
              value={dialog.hours}
              aria-label="Duration hours"
              onChange={(event) => onChange({ ...dialog, hours: event.target.value, error: '' })}
            />
            <span>h</span>
          </label>
          <label className="set-rest-field">
            <input
              type="number"
              inputMode="numeric"
              min="0"
              max="59"
              step="1"
              value={dialog.minutes}
              aria-label="Duration minutes"
              onChange={(event) => onChange({ ...dialog, minutes: event.target.value, error: '' })}
            />
            <span>m</span>
          </label>
        </div>
        <button type="button" aria-label="Increase duration" {...holdStepper.bind(() => step(WORKOUT_DURATION_STEP_SECONDS))}>
          <Icon name="plus" size={18} />
        </button>
      </div>
      {dialog.error && <p className="auth-error" role="alert">{dialog.error}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button className="primary-action" type="button" onClick={onSave}>Save</button>
      </div>
    </Dialog>
  )
}

function DownloadProgress({ progress }: { progress: number }) {
  const [displayed, setDisplayed] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setDisplayed(current => {
        const next = nextDisplayedDownloadProgress(current, progress)
        if (next >= progress) window.clearInterval(timer)
        return next
      })
    }, 40)
    return () => window.clearInterval(timer)
  }, [progress])
  return (
    <div className="update-progress" role="status" aria-label={`Downloading ${displayed}%`}>
      <span>Downloading <strong>{displayed}%</strong></span>
      <div className="update-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={displayed}>
        <i style={{ transform: `scaleX(${displayed / 100})` }} />
      </div>
    </div>
  )
}

function App() {
  const [committed, setCommitted] = useState<AppData>(loadData)
  const [draft, setDraft] = useState<AppData | null>(null)
  const data = draft ?? committed
  const draftRef = useRef(draft)
  const committedRef = useRef(committed)
  const commitLock = useRef(false)
  const setData = (update: AppData | ((current: AppData) => AppData)) => {
    if (commitLock.current) return
    const base = draftRef.current ?? committedRef.current
    const next = typeof update === 'function' ? update(base) : update
    if (draftRef.current) {
      draftRef.current = next
      setDraft(next)
    } else {
      committedRef.current = next
      setCommitted(next)
    }
  }
  templatesRef = data.templates
  currentSessionIdsRef = new Set(
    Object.values(data.currentSessionByWorkout).filter((sessionId): sessionId is string => typeof sessionId === 'string'),
  )
  const [screen, setScreenState] = useState<Screen>(loadScreen)
  const [screenStack, setScreenStack] = useState<Screen[]>([])
  const [historyExercise, setHistoryExercise] = useState<{ groupId: string; variantId?: string } | null>(null)
  const [weightDialog, setWeightDialog] = useState<WeightDialog | null>(null)
  const [previousDialog, setPreviousDialog] = useState<PreviousDialog | null>(null)
  const [linkDialog, setLinkDialog] = useState<LinkDialog | null>(null)
  const [editMode, setEditMode] = useState(false)
  const [editDirty, setEditDirty] = useState(false)
  const [cloudUser, setCloudUser] = useState<CloudUser | null>(null)
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle')
  const [syncConflict, setSyncConflict] = useState<{ remote: CloudState | null; remoteUpdatedAt: number | null; local: AppData; localUpdatedAt: number; userId: string } | null>(null)
  const choiceRef = useRef<{ conflict: NonNullable<typeof syncConflict>; keep: 'device' | 'account' } | null>(null)
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    message: string
    confirmLabel: string
    cancelLabel?: string
    danger?: boolean
    warning?: boolean
    onConfirm: () => boolean | void | Promise<boolean | void>
    onDiscardEmpty?: () => Promise<boolean>
    onCancel?: () => void
  } | null>(null)
  const [workoutSummaryDialog, setWorkoutSummaryDialog] = useState<WorkoutSummaryDialog | null>(null)
  const [historyOptionsSessionId, setHistoryOptionsSessionId] = useState<string | null>(null)
  const [olderHistoryPages, setOlderHistoryPages] = useState(0)
  const historyScroll = useRef(0)
  useLayoutEffect(() => {
    if (screen.name === 'global-history') window.scrollTo({ top: historyScroll.current })
  }, [screen.name])
  const [durationDialog, setDurationDialog] = useState<DurationDialog | null>(null)
  const [syncError, setSyncError] = useState('')
  const [lastFailure, setLastFailure] = useState('')
  const [retryAt, setRetryAt] = useState(0)
  const [phoneSaving, setPhoneSaving] = useState(true)
  const [syncAttempt, setSyncAttempt] = useState(0)
  const [cloudActionBusy, setCloudActionBusy] = useState(false)
  const [cloudActionError, setCloudActionError] = useState('')
  const [authDialog, setAuthDialog] = useState<AuthDialog | null>(null)
  const [accountDialogOpen, setAccountDialogOpen] = useState(false)
  const [apkDialogOpen, setApkDialogOpen] = useState(false)
  const [passwordDialog, setPasswordDialog] = useState<PasswordDialog | null>(null)
  const [programDialog, setProgramDialog] = useState<ProgramDialog | null>(null)
  const [workoutName, setWorkoutName] = useState('')
  const [progressDialog, setProgressDialog] = useState<'program' | 'strength' | null>(null)
  const [editingProgramWorkoutId, setEditingProgramWorkoutId] = useState<string | null>(null)
  const [plannerExpandedId, setPlannerExpandedId] = useState('')
  // When this device last completed a successful sync — shown on the home account row.
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [initialRestTimer] = useState(() => parseStoredRestTimer(getStored(REST_TIMER_KEY), Date.now()))
  const restOwner = useRef(initialRestTimer?.sessionId ??
    (initialRestTimer && Object.values(committed.currentSessionByWorkout).length === 1
      ? Object.values(committed.currentSessionByWorkout)[0] : undefined))
  // The alarm must keep running on every screen. Only the visible dock needs to tick.
  const restDisplay = useRef<((seconds: number) => void) | null>(null)
  // Length the running countdown started from — drives the dock's drain bar. Kept separately from
  // the active exercise's rest so tapping another exercise mid-rest doesn't skew the bar.
  const [restDuration, setRestDuration] = useState(initialRestTimer?.duration ?? DEFAULT_REST_SECONDS)
  const [restRunning, setRestRunning] = useState(Boolean(initialRestTimer))
  const [restEndsAt, setRestEndsAt] = useState<number | null>(initialRestTimer?.endsAt ?? null)
  const [restPulse, setRestPulse] = useState(false)
  const [restNotificationMessage, setRestNotificationMessage] = useState('')
  const [vibrationMessage, setVibrationMessage] = useState('')
  // Inline result note for the Export/Restore from file rows (shown in place of the row subtitle, like
  // the Test vibration row) — the app never uses browser alert/confirm popups.
  const [backupMessage, setBackupMessage] = useState<{ target: 'export' | 'import'; text: string; error?: boolean } | null>(null)
  const backupRequest = useRef(0)
  const [backupBusy, setBackupBusy] = useState<'export' | 'import' | null>(null)
  const [backupParts, setBackupParts] = useState<{ source: AppData; files: string[]; index: number; filename: string } | null>(null)
  const [archive, setRecoveryStore] = useState<RecoveryStore>(() => loadRecoveryStore(isValidBackup))
  const recoveryStore = useMemo(() => ({ ...archive, copies: archive.copies.filter(copy =>
    !copy.owner || copy.owner === cloudUser?.id) }), [archive, cloudUser?.id])
  const [recoveryDialog, setRecoveryDialog] = useState<RecoveryDialog | null>(null)
  const [recoverySyncStatus, setRecoverySyncStatus] = useState<RecoverySyncStatus>('device-only')
  const [confirmedCopies, setConfirmedCopies] = useState(new Map<string, string>())
  const [protectedInAccount, setProtectedInAccount] = useState(new Set<string>())
  const [showOlderCopies, setShowOlderCopies] = useState(false)
  const [recoveryIssues, setRecoveryIssues] = useState<RecoveryIssue[]>([])
  const [recoveryError, setRecoveryError] = useState('')
  const [recoveryLocalError, setRecoveryLocalError] = useState(() => !recoveryStorageUsage().available)
  const [recoveryMessage, setRecoveryMessage] = useState('')
  const [storageError, setStorageError] = useState(() => !workoutDataLoadedSafely())
  const unsaved = useRef(false)
  const [editError, setEditError] = useState('')
  const invalidWeights = useRef(new Set<string>())
  const [checkNames, setCheckNames] = useState(false)
  const [editingBusy, setEditingBusy] = useState(false)
  const authGeneration = useRef(0)
  const accountGeneration = useRef(0)
  const [accountRepair, setAccountRepair] = useState<CloudState | null>(null)
  const [latestApk, setLatestApk] = useState<LatestApk | null>(readCachedLatestApk)
  const [releaseChecked, setReleaseChecked] = useState(false)
  const [recheckingRelease, setRecheckingRelease] = useState(false)
  // The build number of the installed APK (native only; CI stamps it into versionCode). Null on the
  // web and on APKs older than the stamping change — those can't tell which build they are.
  const [installedBuild, setInstalledBuild] = useState<number | null>(null)
  const [startDialogOpen, setStartDialogOpen] = useState(false)
  const [highlightSession, setHighlightSession] = useState<string | null>(null)
  const [homePullDistance, setHomePullDistance] = useState(0)
  const [homePulling, setHomePulling] = useState(false)
  const [homeRefreshing, setHomeRefreshing] = useState(false)
  const homeRef = useRef<HTMLElement | null>(null)
  const homePullStartRef = useRef<number | null>(null)
  const homePullDistanceRef = useRef(0)
  const homeRefreshRunningRef = useRef(false)
  const versionCheckAtRef = useRef(0)
  const versionController = useRef<AbortController | null>(null)
  const previousScreenNameRef = useRef<Screen['name'] | null>(null)
  const backupInputRef = useRef<HTMLInputElement>(null)
  const scrollTimer = useRef<number | null>(null)
  const sessionScreen = useRef<HTMLElement>(null)
  const pulseTimer = useRef<number | null>(null)
  const restAlertStartedRef = useRef(false)
  const restAlarmActionRef = useRef(0)
  const restAlarmQueueRef = useRef<Promise<void>>(Promise.resolve())
  const restEndsAtRef = useRef(restEndsAt)
  restEndsAtRef.current = restEndsAt
  const restDurationRef = useRef(restDuration)
  restDurationRef.current = restDuration
  const syncTimer = useRef<number | null>(null)
  const syncInProgress = useRef(false)
  const editDuringSync = useRef(false)
  const recoverySyncTimer = useRef<number | null>(null)
  const recoverySyncRunningRef = useRef(false)
  const recoveryWriteQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const confirmBusyRef = useRef(false)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const recoverySyncQueuedRef = useRef(false)
  const recoveryRevisionRef = useRef(0)
  const manualSyncPendingRef = useRef(false)
  const scrollPositionsRef = useRef(data.scrollBySession)
  scrollPositionsRef.current = data.scrollBySession
  const expandedRef = useRef<string | null>(null)
  const holdStepper = useHoldStepper()
  // Mirror the current screen into a ref so the (mount-only) popstate handler can read it.
  const screenRef = useRef(screen)
  screenRef.current = screen
  // Dismissable "back layers" stacked on top of a screen: edit mode and any open dialog. The back
  // gesture closes the topmost one before leaving the screen. We mirror their open-state into refs
  // and a count so the mount-only history handler can read the latest values.
  const dialogOpen =
    weightDialog !== null ||
    previousDialog !== null ||
    linkDialog !== null ||
    authDialog !== null ||
    passwordDialog !== null ||
    accountDialogOpen ||
    apkDialogOpen ||
    confirmDialog !== null ||
    workoutSummaryDialog !== null ||
    historyOptionsSessionId !== null ||
    durationDialog !== null ||
    recoveryDialog !== null ||
    syncConflict !== null ||
    startDialogOpen ||
    programDialog !== null ||
    progressDialog !== null
  const overlayCount = (editMode ? 1 : 0) + (dialogOpen ? 1 : 0)
  const editModeRef = useRef(editMode)
  editModeRef.current = editMode
  const editDirtyRef = useRef(editDirty)
  editDirtyRef.current = editDirty
  const editSnapshotRef = useRef<AppData | null>(null)
  const dialogOpenRef = useRef(dialogOpen)
  dialogOpenRef.current = dialogOpen
  const syncConflictRef = useRef(syncConflict)
  syncConflictRef.current = syncConflict
  const overlayBuffersRef = useRef(0)
  const closingOverlayViaPopstateRef = useRef(false)
  const ignorePopstateRef = useRef(0)
  const dataRef = useRef(data)
  dataRef.current = data
  const cloudUserRef = useRef(cloudUser)
  cloudUserRef.current = cloudUser
  const recoveryStoreRef = useRef(archive)
  const lastPersistedDataRef = useRef<AppData | null>(null)
  // Supabase may return the same instant with +00:00 instead of Z.
  const syncedVersion = useRef<number | null>(null)
  const syncReadyRef = useRef(false)
  // On an offline cold start the first account read can fail. Preserve an
  // existing association for that same signed-in user, never assign a new one.
  const ownerForEdit = (reset = false) => {
    const userId = cloudUserRef.current?.id
    if (userId && (syncReadyRef.current || workoutBelongsTo(userId))) return userId
    // Editing a signed-out workout must not erase the previous owner's identity.
    // A deliberate signed-out reset starts a fresh, unassigned history.
    return reset ? null : localWorkoutOwner()
  }
  const queueCloudPushRef = useRef<() => void>(() => undefined)
  const queueRecoverySyncRef = useRef<() => void>(() => undefined)
  const [initialSyncTimestamp] = useState(() => {
    const initialData = buildInitialData()
    return initialLocalTimestamp(
      String(workoutTimestamp()),
      hasMeaningfulLocalData(data, initialData),
      Date.now(),
    )
  })
  const localUpdatedAtRef = useRef(initialSyncTimestamp)

  const refreshVersionInfo = useCallback(async (force = false, minimumBuild?: number) => {
    const now = Date.now()
    if (!force && now - versionCheckAtRef.current < 30_000) return
    versionCheckAtRef.current = now

    versionController.current?.abort()
    const controller = new AbortController()
    versionController.current = controller
    const { signal } = controller
    const timeout = window.setTimeout(() => controller.abort(), 14_500)
    const aborted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    const tasks: Promise<unknown>[] = [
      fetchLatestApk(signal, minimumBuild)
        .then((latest) => {
          if (latest && !signal.aborted) setLatestApk(latest)
        })
        .catch(() => undefined),
    ]

    if (Capacitor.isNativePlatform()) {
      tasks.push(
        CapacitorApp.getInfo()
          .then((info) => {
            const build = Number(info.build)
            if (!signal.aborted && Number.isFinite(build) && build > 0) setInstalledBuild(build)
          })
          .catch(() => undefined),
      )
    }

    try { await Promise.race([Promise.all(tasks), aborted]) }
    finally {
      window.clearTimeout(timeout)
      if (versionController.current === controller) setReleaseChecked(true)
    }
  }, [])

  const refreshMainMenu = useCallback(async (animated: boolean) => {
    const startedAt = Date.now()
    if (animated) {
      if (homeRefreshRunningRef.current) return
      homeRefreshRunningRef.current = true
      setHomeRefreshing(true)
    }

    let updateReady = false
    if (!animated) checkForAppUpdate(true)
    try {
      const [ready] = await Promise.all([
        animated ? prepareAppUpdate() : Promise.resolve(false),
        refreshVersionInfo(true),
      ])
      updateReady = ready
    } finally {
      if (animated) {
        const remaining = HOME_REFRESH_MINIMUM_MS - (Date.now() - startedAt)
        if (remaining > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, remaining))
        }
        homeRefreshRunningRef.current = false
        setHomeRefreshing(false)
        homePullDistanceRef.current = 0
        setHomePullDistance(0)
      }
    }
    // The user may have left Home or opened a dialog while the update downloaded.
    if (updateReady && screenRef.current.name === 'main' && !dialogOpenRef.current && !unsaved.current && !staleWorkoutTab() &&
      !editModeRef.current && document.visibilityState === 'visible') {
      window.location.reload()
    }
  }, [refreshVersionInfo])

  // Record a completed sync (push or pull) for the "last synced" label on the account row.
  const markSynced = () => {
    const now = Date.now()
    setLastSyncedAt(now)
    if (cloudUserRef.current) setStored(LAST_SYNCED_KEY + ':' + cloudUserRef.current.id, String(now))
  }

  const finishManualSync = (success: boolean) => {
    if (!manualSyncPendingRef.current) {
      return false
    }
    manualSyncPendingRef.current = false
    void (success ? haptics.confirm() : haptics.reject())
    return true
  }

  queueCloudPushRef.current = () => {
    if (!cloudUserRef.current || !supabase || unsaved.current) return
    if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
    if (syncTransport.resumeAt()) {
      setRetryAt(syncTransport.resumeAt())
      setSyncStatus('error')
      setSyncError('Cloud busy.')
      return
    }
    setSyncStatus('syncing')
    syncTimer.current = window.setTimeout(() => {
      syncTimer.current = null
      if (syncInProgress.current) editDuringSync.current = true
      else setSyncAttempt(n => n + 1)
    }, SYNC_DEBOUNCE_MS)
  }

  // Destructive actions only change the screen after IndexedDB's complete event.
  const commitReplacement = async (
    next: AppData, remoteTime?: number, guard: () => boolean = () => true,
    repair = false, reset = false,
  ) => {
    if (commitLock.current || !guard()) return false
    const fail = (message: string) => {
      setConfirmDialog(current => current ? { ...current, message } : current)
      setEditError(message)
      return false
    }
    if (!isValidBackup(next)) return fail('Some workout details are invalid. Nothing changed.')
    commitLock.current = true
    try {
      const now = remoteTime ?? nextLocalTimestamp(localUpdatedAtRef.current, Date.now())
      const owner = remoteTime !== undefined ? cloudUserRef.current?.id ?? null : ownerForEdit(reset)
      const ok = await persistWorkoutData(next, now, owner, guard, repair)
      if (!ok) {
        setStorageError(true)
        return fail('Could not save this change. Your previous data is still on this device. Try again.')
      }
      localUpdatedAtRef.current = now
      lastPersistedDataRef.current = next
      committedRef.current = next
      setCommitted(next)
      unsaved.current = false
      setPhoneSaving(false)
      setStorageError(false)
      if (remoteTime === undefined) queueCloudPushRef.current()
      return true
    } finally { commitLock.current = false }
  }

  const applyRecoveryStore = (
    update: RecoveryStore | ((current: RecoveryStore) => RecoveryStore),
    changedLocally: boolean,
  ) => {
    const write = recoveryWriteQueueRef.current.then(async () => {
      await recoveryReady()
      const next = typeof update === 'function' ? update(recoveryStoreRef.current) : update
      if (next === recoveryStoreRef.current) return true
      const persisted = await persistRecoveryStore(next)
      setRecoveryLocalError(!persisted)
      if (!persisted) return false

      recoveryStoreRef.current = next
      setRecoveryStore(next)
      if (changedLocally) {
        setRecoveryError('')
        recoveryRevisionRef.current += 1
        queueRecoverySyncRef.current()
      }
      return true
    })
    recoveryWriteQueueRef.current = write.catch(() => undefined)
    return write
  }

  const storeRecoveryCopy = async (
    reason: RecoveryReason,
    sourceData: AppData = dataRef.current,
    owner = syncReadyRef.current ? cloudUserRef.current?.id : undefined,
  ) => {
    try {
      const snapshot = createRecoverySnapshot(sourceData, reason, { id: createId(), now: Date.now() })
      if (owner) snapshot.owner = owner
      let created = false
      if (!await applyRecoveryStore((current) => {
        const result = addRecoverySnapshot(current, snapshot)
        created = result.created
        return result.store
      }, true)) {
        setRecoveryError('Recovery copy could not be saved on this device.')
        return 'error' as const
      }
      return created ? 'created' as const : 'unchanged' as const
    } catch (error) {
      setRecoveryError(errorMessage(error))
      return 'error' as const
    }
  }

  const preserveCloudReplacement = async (sourceData: AppData, accountCopy = false) => {
    const userId = cloudUserRef.current?.id
    if (!userId) return false
    try {
      await preserveBeforeCloudReplacement({
        data: sourceData,
        saveLocal: async () => await storeRecoveryCopy('before-cloud-replace', sourceData,
          accountCopy ? userId : localWorkoutOwner() ?? undefined) !== 'error',
        saveCloud: async () => {
          if (cloudUserRef.current?.id !== userId) throw new Error('Account changed. Retry sync.')
          if (!accountCopy && (getStored(SYNCED_ACCOUNT_KEY) !== userId || (workoutOwner() !== undefined && workoutOwner() !== userId))) throw new Error('Save a local backup before switching accounts.')
          const index = await loadCloudRecoveryIndex(userId)
          if (cloudUserRef.current?.id !== userId) throw new Error('Account changed. Retry sync.')
          if (index.length) {
            const check = await checkRecoveryIndex({
              owner: userId, archive: recoveryStoreRef.current.copies, index, pending: [], deleted: [],
              read: ids => loadCloudRecoverySnapshots(userId, ids), validate: isValidBackup,
              canUse: canRepairRecoveryRecord, removedProofs: recoveryStoreRef.current.removedProofs,
            })
            if (check.issues.length || cloudUserRef.current?.id !== userId) throw new Error('Save a backup file before retrying sync.')
          }
          const now = index.reduce((latest, copy) => Number.isFinite(copy.createdAt) ? Math.max(latest, copy.createdAt + 1) : latest, Date.now())
          const snapshot = createRecoverySnapshot(sourceData, 'before-cloud-replace', { id: createId(), now })
          await saveCloudRecoverySnapshots(userId, [snapshot])
          return snapshot
        },
        readCloud: id => loadCloudRecoverySnapshots(userId, [id]),
        isValidSnapshot: (value): value is RecoverySnapshot => isRecoverySnapshot(value, isValidBackup),
      })
      return cloudUserRef.current?.id === userId
    } catch (error) {
      setRecoveryError(errorMessage(error))
      return false
    }
  }

  const syncRecoveryCopies = async () => {
    const user = cloudUserRef.current
    if (!supabase || !user || !syncReadyRef.current) {
      setRecoverySyncStatus('device-only')
      return
    }
    if (syncTransport.resumeAt()) {
      setRetryAt(syncTransport.resumeAt())
      setRecoverySyncStatus('error')
      setRecoveryError('Cloud busy.')
      return
    }
    if (recoverySyncRunningRef.current) {
      recoverySyncQueuedRef.current = true
      return
    }

    recoverySyncRunningRef.current = true
    recoverySyncQueuedRef.current = false
    setRecoverySyncStatus('syncing')
    setRecoveryIssues([])
    setRecoveryError('')
    const generation = accountGeneration.current
    const active = () => generation === accountGeneration.current && cloudUserRef.current?.id === user.id && syncReadyRef.current
    try {
      const [remoteIndex, remoteDeletedIds] = await Promise.all([
        loadCloudRecoveryIndex(user.id),
        loadCloudRecoveryDeletedIds(user.id),
      ])
      await recoveryReady()
      await recoveryWriteQueueRef.current
      if (!active()) return
      const revision = recoveryRevisionRef.current
      const archive = recoveryStoreRef.current
      const pending = Object.entries(archive.pendingDeletes ?? {}).filter(([,owner]) => owner === user.id).map(([id]) => id)
      const { local, remote, confirmed, issues, deletions } = await checkRecoveryIndex({
        owner: user.id, archive: archive.copies, index: remoteIndex, pending, deleted: remoteDeletedIds,
        read: ids => loadCloudRecoverySnapshots(user.id, ids), validate: isValidBackup,
        canUse: canRepairRecoveryRecord, removedProofs: archive.removedProofs,
      })
      const changed = () => {
        if (!active()) return true
        if (revision === recoveryRevisionRef.current) return false
        recoverySyncQueuedRef.current = true
        return true
      }
      if (changed()) return
      setRecoveryIssues(issues)
      setConfirmedCopies(confirmed)
      setProtectedInAccount(new Set(remoteIndex.filter(isProtectedRecoveryCopy).map(c => c.id)))
      if (issues.length) {
        setRecoverySyncStatus('error')
        setLastFailure('Verification')
        setRecoveryError('Some account copies could not be verified. No account copies were changed.')
        return
      }
      const merged = mergeRecoverySnapshots(local, remote, [...remoteDeletedIds, ...pending])
      const stillCurrent = () => !changed()
      const uploads = pendingRecoveryUploads(merged.copies, remoteIndex).map(c => recoveryUploadCopy(c, isValidBackup))
      await saveCloudRecoverySnapshots(user.id, uploads, stillCurrent)
      if (changed()) return
      if (uploads.length) {
        // A deletion tombstone can suppress an insert without returning an HTTP error.
        const index = new Map((await loadCloudRecoveryIndex(user.id)).map(c => [c.id, c]))
        if (changed()) return
        if (uploads.some(c => {
          const row = index.get(c.id)
          return !row || row.hash !== c.hash || (isProtectedRecoveryCopy(c) && !isProtectedRecoveryCopy(row))
        })) throw new Error('The account did not confirm every new copy. Retry sync.')
      }
      // Only explicit user deletions travel to the account. Server rotation has its own guard.
      await deleteCloudRecoverySnapshots(user.id, deletions, stillCurrent)
      if (changed()) return
      const uploaded = new Map(uploads.map(c => [c.id, c]))
      const accountCopies = merged.copies.map(c => uploaded.get(c.id) ?? c)
      const stored = await applyRecoveryStore(current => {
        if (changed()) return current
        const ids = new Set(accountCopies.map(c => c.id))
        return {
          ...current,
          copies: [...current.copies.filter(c => c.owner !== user.id), ...accountCopies].sort((a,b) => b.createdAt - a.createdAt),
          deletedIds: current.deletedIds.filter(id => !ids.has(id) && !pending.includes(id)),
          pendingDeletes: Object.fromEntries(Object.entries(current.pendingDeletes ?? {}).filter(([id]) => !pending.includes(id))),
        }
      }, false)
      if (changed()) return
      if (!stored) throw new Error('Recovery copies could not be saved on this device.')
      setConfirmedCopies(new Map([...confirmed, ...accountCopies.map(c => [c.id, c.hash] as const)]))
      setRecoverySyncStatus('synced')
    } catch (error) {
      if (active()) {
        setRecoverySyncStatus('error')
        setRecoveryError(errorMessage(error))
        setLastFailure(syncFailureCategory(errorMessage(error), 'Recovery'))
        setRetryAt(syncTransport.resumeAt())
      }
    } finally {
      recoverySyncRunningRef.current = false
      if (recoverySyncQueuedRef.current && syncReadyRef.current) {
        recoverySyncQueuedRef.current = false
        queueRecoverySyncRef.current()
      }
    }
  }

  queueRecoverySyncRef.current = () => {
    if (!supabase || !cloudUserRef.current || !syncReadyRef.current) {
      setRecoverySyncStatus('device-only')
      return
    }
    if (recoverySyncTimer.current !== null) window.clearTimeout(recoverySyncTimer.current)
    setRecoverySyncStatus('syncing')
    recoverySyncTimer.current = window.setTimeout(() => {
      recoverySyncTimer.current = null
      void syncRecoveryCopies()
    }, 450)
  }

  // Inline Settings notes (vibration test, backup results) clear themselves after a few seconds, so
  // the rows return to their normal descriptions without needing a dismiss control.
  useEffect(() => {
    if (!vibrationMessage) {
      return
    }
    const id = window.setTimeout(() => setVibrationMessage(''), 5000)
    return () => window.clearTimeout(id)
  }, [vibrationMessage])

  useEffect(() => {
    if (!backupMessage) {
      return
    }
    const id = window.setTimeout(() => setBackupMessage(null), 5000)
    return () => window.clearTimeout(id)
  }, [backupMessage])

  useEffect(() => {
    if (!recoveryMessage) return
    const id = window.setTimeout(() => setRecoveryMessage(''), 5000)
    return () => window.clearTimeout(id)
  }, [recoveryMessage])

  // Keep the one native launch window up until the real UI has mounted. The helper falls back to
  // Capacitor's old splash plugin when this web bundle runs inside an older APK.
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => void hideLaunchScreen()) })
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshVersionInfo()
    }

    void refreshVersionInfo(true)
    window.addEventListener('focus', refreshWhenVisible)
    window.addEventListener('online', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)

    const nativeStateListener = Capacitor.isNativePlatform()
      ? CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (isActive) {
            void refreshVersionInfo(true)
            checkForAppUpdate(true)
          }
        })
      : null

    return () => {
      window.removeEventListener('focus', refreshWhenVisible)
      window.removeEventListener('online', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      if (nativeStateListener) void nativeStateListener.then((listener) => listener.remove())
    }
  }, [refreshVersionInfo])

  useEffect(() => {
    const previous = previousScreenNameRef.current
    previousScreenNameRef.current = screen.name
    if (screen.name === 'main' && previous !== null && previous !== 'main') {
      void refreshMainMenu(false)
    }
  }, [refreshMainMenu, screen.name])

  useEffect(() => {
    if (screen.name !== 'main') return
    const home = homeRef.current
    if (!home) return

    const resetPull = () => {
      homePullStartRef.current = null
      homePullDistanceRef.current = 0
      setHomePulling(false)
      setHomePullDistance(0)
    }

    const handleTouchStart = (event: TouchEvent) => {
      if (
        event.touches.length !== 1 ||
        window.scrollY > 0 ||
        dialogOpenRef.current ||
        homeRefreshRunningRef.current
      ) {
        resetPull()
        return
      }
      homePullStartRef.current = event.touches[0].clientY
    }

    const handleTouchMove = (event: TouchEvent) => {
      const start = homePullStartRef.current
      if (start === null || event.touches.length !== 1 || window.scrollY > 0) return
      const delta = event.touches[0].clientY - start
      if (delta <= 0) {
        homePullDistanceRef.current = 0
        setHomePullDistance(0)
        return
      }

      if (event.cancelable) event.preventDefault()
      const distance = Math.min(HOME_REFRESH_MAX_PULL_PX, delta * 0.45)
      homePullDistanceRef.current = distance
      setHomePulling(true)
      setHomePullDistance(distance)
    }

    const handleTouchEnd = () => {
      const shouldRefresh = homePullDistanceRef.current >= HOME_REFRESH_THRESHOLD_PX
      homePullStartRef.current = null
      setHomePulling(false)
      if (shouldRefresh) {
        void refreshMainMenu(true)
      } else {
        homePullDistanceRef.current = 0
        setHomePullDistance(0)
      }
    }

    home.addEventListener('touchstart', handleTouchStart, { passive: true })
    home.addEventListener('touchmove', handleTouchMove, { passive: false })
    home.addEventListener('touchend', handleTouchEnd, { passive: true })
    home.addEventListener('touchcancel', resetPull, { passive: true })
    return () => {
      home.removeEventListener('touchstart', handleTouchStart)
      home.removeEventListener('touchmove', handleTouchMove)
      home.removeEventListener('touchend', handleTouchEnd)
      home.removeEventListener('touchcancel', resetPull)
      resetPull()
    }
  }, [refreshMainMenu, screen.name])

  useEffect(() => watchWorkoutStorage(() => {
    syncReadyRef.current = false
    setStorageError(true)
  }), [])

  const retryLocalSave = async () => {
    if (staleWorkoutTab()) return window.location.reload()
    if (!workoutDataLoadedSafely()) return
    const payload = committedRef.current
    const saved = await persistWorkoutData(payload, localUpdatedAtRef.current, ownerForEdit())
    if (committedRef.current !== payload) return
    setStorageError(!saved)
    setPhoneSaving(false)
    unsaved.current = !saved
    if (saved) queueCloudPushRef.current()
  }

  useEffect(() => {
    const previous = lastPersistedDataRef.current
    if (previous === committed || !workoutDataLoadedSafely()) return
    lastPersistedDataRef.current = committed
    const changed = previous && isMeaningfulChange(previous, committed)
    if (changed) {
      localUpdatedAtRef.current = nextLocalTimestamp(localUpdatedAtRef.current, Date.now())
      unsaved.current = true
      setPhoneSaving(true)
    }
    const updatedAt = localUpdatedAtRef.current
    const owner = changed ? ownerForEdit() : localWorkoutOwner()
    void persistWorkoutData(committed, updatedAt, owner).then(saved => {
      if (previous && saved && changed && previous.sessions !== committed.sessions) {
        const closed = new Set(previous.sessions.filter(s => s.finishedAt !== undefined).map(s => s.id))
        if (committed.sessions.some(s => s.finishedAt !== undefined && !closed.has(s.id)) &&
          automaticRecoveryDue(recoveryStoreRef.current.copies.filter(c => c.owner === owner), Date.now())) {
          void storeRecoveryCopy('automatic', committed, owner ?? undefined)
        }
      }
      if (committedRef.current !== committed) return
      setPhoneSaving(false)
      setStorageError(!saved)
      if (!saved) {
        if (previous) { unsaved.current = true; setSyncStatus('error'); setSyncError('Save failed on this device. Retry before syncing.') }
        return
      }
      const dirty = unsaved.current
      unsaved.current = false
      if (dirty) queueCloudPushRef.current()
    })
  }, [committed])

  useEffect(() => {
    let active = true
    void recoveryReady().then(() => {
      if (!active) return
      const latest = loadRecoveryStore(isValidBackup)
      recoveryStoreRef.current = latest
      setRecoveryStore(latest)
      setRecoveryLocalError(!recoveryStorageUsage().available)
      if (!latest.copies.length && workoutDataLoadedSafely() && hasMeaningfulLocalData(committedRef.current, buildInitialData())) {
        void storeRecoveryCopy('automatic', committedRef.current)
      }
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!supabase) {
      return
    }
    let active = true
    const updateCloudUser = (user: { id: string; email?: string | null } | undefined) => {
      if (!active) return
      if (cloudUserRef.current?.id !== user?.id) {
        accountGeneration.current++
        if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
        if (recoverySyncTimer.current !== null) window.clearTimeout(recoverySyncTimer.current)
        manualSyncPendingRef.current = false
        recoverySyncQueuedRef.current = false
        editDuringSync.current = false
        setLastFailure('')
        setSyncError('')
        setRetryAt(user ? syncTransport.resumeAt() : 0)
        setRecoverySyncStatus('device-only')
        syncReadyRef.current = false
        syncedVersion.current = user && workoutBelongsTo(user.id)
          ? Number(getStored(SYNCED_VERSION_KEY + user.id)) || null : null
        repairVersion.current = null
        choiceRef.current = null
        setSyncConflict(null)
        setRecoveryDialog(null)
        setConfirmedCopies(new Map())
        setProtectedInAccount(new Set())
        setRecoveryIssues([])
        setRecoveryError('')
        setRecoveryMessage('')
        setShowOlderCopies(false)
        setAccountRepair(null)
        const last = user ? Number(getStored(LAST_SYNCED_KEY + ':' + user.id)) : 0
        setLastSyncedAt(last > 0 ? last : null)
      }
      cloudUserRef.current = user ? { id: user.id, email: user.email ?? 'Unknown email' } : null
      setCloudUser(cloudUserRef.current)
    }

    supabase.auth.getSession().then(({ data: sessionData }) => {
      if (active) {
        updateCloudUser(sessionData.session?.user)
      }
    }).catch(error => { if (active) setCloudActionError(errorMessage(error)) })
    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      updateCloudUser(session?.user)
      // Arriving via a password-reset email link: Supabase signs the user in with a recovery
      // session and fires this event — prompt straight away for the new password.
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordDialog({ mode: 'recovery', value: '', error: '', busy: false })
      }
    })
    return () => {
      active = false
      authSub.subscription.unsubscribe()
    }
  }, [])

  const cloudUserId = cloudUser?.id
  const repairVersion = useRef<{ user: string; original: CloudState } | null>(null)
  // A cooldown ends with a fresh reconciliation. Never replay a saved write or
  // revive the previous login's consent after a delay.
  useEffect(() => {
    if (!cloudUserId || !retryAt || cloudActionBusy) return
    const generation = accountGeneration.current
    let timer: number
    const retry = () => {
      if (generation !== accountGeneration.current || cloudUserRef.current?.id !== cloudUserId) return
      const until = syncTransport.resumeAt()
      if (until) {
        timer = window.setTimeout(retry, Math.min(2_147_483_647, Math.max(1, until - Date.now())))
        return
      }
      setRetryAt(0)
      if (!syncConflictRef.current && !syncInProgress.current) setSyncAttempt(n => n + 1)
    }
    retry()
    return () => window.clearTimeout(timer)
  }, [cloudUserId, retryAt, cloudActionBusy])

  useEffect(() => {
    if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
    if (!cloudUserId || !supabase) {
      syncReadyRef.current = false
      setSyncStatus('idle')
      setRecoverySyncStatus('device-only')
      setRecoveryError('')
      setSyncError('')
      setSyncConflict(null)
      return
    }
    let cancelled = false
    const generation = accountGeneration.current
    const active = () => !cancelled && cloudUserRef.current?.id === cloudUserId && generation === accountGeneration.current
    const rememberVersion = (time: number) => {
      if (generation !== accountGeneration.current || cloudUserRef.current?.id !== cloudUserId) return
      syncedVersion.current = time
      setStored(SYNCED_VERSION_KEY + cloudUserId, String(time))
    }
    const choice = choiceRef.current
    choiceRef.current = null
    const reconcile = async () => {
      if (syncTransport.resumeAt()) {
        setRetryAt(syncTransport.resumeAt())
        setSyncStatus('error')
        setSyncError('Cloud busy.')
        repairVersion.current = null
        finishManualSync(false)
        return
      }
      setSyncStatus('checking')
      setSyncError('')
      try {
        for (let retry = 0; retry < 3 && active(); retry++) {
          editDuringSync.current = false
          await waitForWorkoutWrites()
          if (!active()) return
          if (!workoutDataLoadedSafely() || staleWorkoutTab() || unsaved.current) {
            throw new Error('Device data needs attention. Account data was not changed.')
          }
          if (draftRef.current || commitLock.current || confirmBusyRef.current) {
            setSyncStatus('idle')
            return
          }
          const base = committedRef.current
          const localUpdatedAt = localUpdatedAtRef.current
          const unchanged = () => active() && !staleWorkoutTab() && !unsaved.current && !draftRef.current &&
            committedRef.current === base && localUpdatedAtRef.current === localUpdatedAt
          const remote = await loadCloudState(cloudUserId)
          if (!unchanged()) continue
          const remoteTime = remote ? parseCloudTimestamp(remote.updatedAt) : null
          if (remote && remoteTime === null) throw new Error('Account date is invalid. No changes were made.')
          const knownUser = workoutBelongsTo(cloudUserId)
          const localMeaningful = hasMeaningfulLocalData(base, buildInitialData())
          const repair = repairVersion.current
          const repairing = remote && repair?.user === cloudUserId && repair.original.updatedAt === remote.updatedAt &&
            JSON.stringify(repair.original.data) === JSON.stringify(remote.data)
          const incoming = remote && isValidBackup(remote.data) ? normalizeData(remote.data) : null
          if (remote && !repairing && (!incoming || !isValidBackup(incoming))) {
            syncReadyRef.current = false
            setAccountRepair(remote)
            throw new Error('The account copy is damaged. Your phone is safe. Save the original before repairing it.')
          }
          const keep = choice && choice.conflict.local === base && choice.conflict.userId === cloudUserId &&
            choice.conflict.localUpdatedAt === localUpdatedAt &&
            (remote === null ? choice.conflict.remote === null :
              choice.conflict.remote?.updatedAt === remote.updatedAt &&
              canonicalRecoveryJson(choice.conflict.remote.data) === canonicalRecoveryJson(remote.data))
            ? choice.keep : undefined
          const direction = chooseSyncDirection(remoteTime, localUpdatedAt)
          const openWorkout = Object.keys(base.currentSessionByWorkout).length > 0
          // Migration folds entry values into snapshots. Comparing a raw local snapshot
          // with a migrated remote one made our own upload look like a different workout.
          const same = incoming && sameWorkouts(normalizeData(base), incoming)
          const unseenOpenWorkout = incoming && remoteTime !== syncedVersion.current &&
            Object.keys(incoming.currentSessionByWorkout).length > 0
          const owner = localWorkoutOwner()
          const differentOwner = owner !== null && owner !== cloudUserId
          const mustChoose = remote
            ? (!knownUser && localMeaningful) || (direction === 'none' && (knownUser || localMeaningful)) ||
              (direction === 'pull' && openWorkout) || (direction === 'push' && unseenOpenWorkout)
            : differentOwner
          if (!repairing && !keep && !same && (mustChoose || choice)) {
            syncReadyRef.current = false
            setSyncConflict({ remote, remoteUpdatedAt: remoteTime, local: base, localUpdatedAt, userId: cloudUserId })
            setSyncStatus('conflict')
            manualSyncPendingRef.current = false
            return
          }
          setSyncConflict(null)
          const pull = !repairing && incoming && (keep === 'account' || (!keep &&
            ((!knownUser && !localMeaningful) || direction === 'pull')))
          const version = remote?.updatedAt ?? null
          if (pull && remoteTime !== null) {
            if (!same && exceedsBackupLimit(incoming)) {
              syncReadyRef.current = false
              throw new Error('Account data exceeds 10 MB after conversion. Device data was not changed.')
            }
            if (!same && localMeaningful && !await preserveCloudReplacement(base)) {
              throw new Error('Recovery copy could not be saved. Device data was not changed.')
            }
            if (!unchanged()) continue
            const latest = await loadCloudState(cloudUserId)
            if (!unchanged() || !latest || latest.updatedAt !== version ||
                canonicalRecoveryJson(latest.data) !== canonicalRecoveryJson(remote?.data)) continue
            if (!await commitReplacement(same ? base : incoming, remoteTime, unchanged)) {
              if (!unchanged()) continue
              throw new Error('Could not save account data to this phone. Retry sync.')
            }
            if (!active()) return
            if (!same) {
              setConfirmDialog(null)
              setWeightDialog(null)
              setPreviousDialog(null)
              setHistoryOptionsSessionId(null)
              setDurationDialog(null)
              setProgramDialog(null)
              setWorkoutSummaryDialog(null)
            }
            if (!same && ['session', 'program'].includes(screenRef.current.name)) {
              setScreenState({ name: 'main' })
              setScreenStack([])
            }
          } else if (repairing || keep === 'device' || direction === 'push') {
            if (incoming && !same && !repairing && (keep === 'device' || syncedVersion.current !== remoteTime) &&
                !await preserveCloudReplacement(incoming, true)) {
              throw new Error('Recovery copy could not be saved. Account data was not changed.')
            }
            if (!unchanged()) continue
            const pushedAt = keep === 'device' || repairing
              ? nextLocalTimestamp(Math.max(localUpdatedAt, remoteTime ?? 0), Date.now())
              : localUpdatedAt || Date.now()
            try { await saveCloudState(cloudUserId, base, pushedAt, version) }
            catch (error) {
              if (error instanceof CloudWriteConflictError) continue
              throw error
            }
            // An edit may have landed during our PATCH. Its predecessor is still our
            // own confirmed write, even if another reconciliation is now due.
            rememberVersion(pushedAt)
            if (!unchanged()) continue
            // A legacy save with a verified same-account association may be readable
            // even while IndexedDB writes fail. Don't rewrite it just to stamp its owner.
            if (pushedAt !== localUpdatedAt || !knownUser) {
              if (!await commitReplacement(base, pushedAt, unchanged)) throw new Error('Retry sync to save the new date on this phone.')
            }
          } else if (same && remoteTime !== null && !knownUser) {
            if (!await commitReplacement(base, remoteTime, unchanged)) throw new Error('Retry sync to confirm this account.')
          }
          if (!active()) return
          repairVersion.current = null
          setAccountRepair(null)
          rememberVersion(localUpdatedAtRef.current)
          setStored(SYNCED_ACCOUNT_KEY, cloudUserId)
          syncReadyRef.current = true
          if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
          editDuringSync.current = false
          setSyncStatus('synced')
          markSynced()
          finishManualSync(true)
          queueRecoverySyncRef.current()
          return
        }
        if (active() && !draftRef.current) throw new CloudWriteConflictError()
      } catch (error) {
        if (!active()) return
        repairVersion.current = null
        setSyncStatus('error')
        setSyncError(errorMessage(error))
        setLastFailure(syncFailureCategory(errorMessage(error), 'Account'))
        setRetryAt(syncTransport.resumeAt())
        finishManualSync(false)
      }
    }
    syncInProgress.current = true
    void reconcile().finally(() => {
      if (!active()) return
      syncInProgress.current = false
      if (editDuringSync.current && !syncTransport.resumeAt() && !syncConflictRef.current) {
        editDuringSync.current = false
        queueCloudPushRef.current()
      }
    })
    return () => { cancelled = true; syncInProgress.current = false }
  }, [cloudUserId, syncAttempt])

  useEffect(() => {
    if (!supabase) {
      return
    }

    let lastCheck = Date.now()
    const reconcile = (force = false) => {
      if (!cloudUserRef.current || document.visibilityState !== 'visible' ||
          syncInProgress.current || syncConflictRef.current || syncTransport.resumeAt()) {
        return
      }
      const now = Date.now()
      if (!force && now - lastCheck < 30_000) {
        return
      }
      lastCheck = now
      setSyncAttempt((current) => current + 1)
    }
    const reconcileWhenVisible = () => reconcile()
    const reconcileWhenOnline = () => reconcile(true)

    window.addEventListener('focus', reconcileWhenVisible)
    window.addEventListener('online', reconcileWhenOnline)
    document.addEventListener('visibilitychange', reconcileWhenVisible)
    const intervalId = window.setInterval(reconcileWhenVisible, 5 * 60 * 1000)
    return () => {
      window.removeEventListener('focus', reconcileWhenVisible)
      window.removeEventListener('online', reconcileWhenOnline)
      document.removeEventListener('visibilitychange', reconcileWhenVisible)
      window.clearInterval(intervalId)
    }
  }, [])

  const dismissDialogs = useEffectEvent(() => closeAllDialogs())
  const backBlocked = useEffectEvent(() => authDialog?.busy || passwordDialog?.busy || cloudActionBusy)
  useEffect(() => {
    window.history.replaceState({ fitnessHub: true }, '')

    const handlePopState = () => {
      // History entries consumed by the overlay sync effect (closing a dialog/edit mode via a
      // Cancel/Done tap) must not also pop a screen — skip them.
      if (ignorePopstateRef.current > 0) {
        ignorePopstateRef.current -= 1
        return
      }

      if (confirmBusyRef.current || commitLock.current || backBlocked()) {
        window.history.pushState({ fitnessHub: true, overlay: true }, '')
        return
      }
      // A back layer (open dialog, then edit mode) is dismissed before the screen changes.
      if (overlayBuffersRef.current > 0) {
        closingOverlayViaPopstateRef.current = true
        if (dialogOpenRef.current) {
          dismissDialogs()
        } else if (editModeRef.current) {
          // Leaving edit mode via the cross / back gesture. If changes were made, keep edit mode open
          // (restore the consumed history entry) and show a styled confirm on top; otherwise exit.
          if (editDirtyRef.current) {
            closingOverlayViaPopstateRef.current = false
            window.history.pushState({ fitnessHub: true, overlay: true }, '')
            setConfirmDialog({
              title: 'Discard changes?',
              message: 'Your workout edits will be lost.',
              confirmLabel: 'Discard',
              danger: true,
              onConfirm: () => {
                discardDraft()
                setConfirmDialog(null)
              },
            })
            return
          }
          discardDraft()
        }
        return
      }

      setScreenStack((currentStack) => {
        if (currentStack.length > 0) {
          const previous = currentStack[currentStack.length - 1]
          setScreenState(previous)
          return currentStack.slice(0, -1)
        }

        // Empty stack: only the main menu lets the back press exit the app. From anywhere else,
        // fall back to the menu (and keep a history entry to consume) rather than exiting.
        if (screenRef.current.name !== 'main') {
          window.history.pushState({ fitnessHub: true }, '')
          setScreenState({ name: 'main' })
        }
        return currentStack
      })
    }

    window.addEventListener('popstate', handlePopState)

    // On Android, Capacitor's hardware/gesture back does NOT navigate web history by default — it
    // just exits the app. Handle it explicitly: step back through history (which fires the popstate
    // handler above to close a dialog/edit layer or return to the menu); only the bare menu exits.
    let removeBackButton: (() => void) | undefined
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('backButton', () => {
        if (overlayBuffersRef.current > 0 || screenRef.current.name !== 'main') {
          window.history.back()
        } else {
          void CapacitorApp.exitApp()
        }
      }).then((handle) => {
        removeBackButton = () => void handle.remove()
      })
    }

    return () => {
      window.removeEventListener('popstate', handlePopState)
      removeBackButton?.()
    }
  }, [])

  // Keep the browser history in sync with the open back layers (edit mode / dialogs). Opening a
  // layer pushes a history entry so the back gesture has something to consume; closing one via the
  // UI (Cancel/Done) steps that entry back off so the history stays aligned with what's on screen.
  useEffect(() => {
    const pushed = overlayBuffersRef.current
    if (overlayCount > pushed) {
      for (let i = pushed; i < overlayCount; i += 1) {
        window.history.pushState({ fitnessHub: true, overlay: true }, '')
      }
      overlayBuffersRef.current = overlayCount
      return
    }
    if (overlayCount < pushed) {
      const toConsume = pushed - overlayCount
      overlayBuffersRef.current = overlayCount
      if (closingOverlayViaPopstateRef.current) {
        // The back gesture already removed the entry; just clear the flag.
        closingOverlayViaPopstateRef.current = false
      } else {
        // Closed via the UI: remove the matching history entries ourselves.
        ignorePopstateRef.current += toConsume
        for (let i = 0; i < toConsume; i += 1) {
          window.history.back()
        }
      }
    }
  }, [overlayCount])

  useEffect(() => {
    if (!restRunning || restEndsAt === null) {
      return
    }

    const updateTimer = () => {
      const remaining = restSecondsRemaining(restEndsAt, Date.now())
      if (restAlertDue(remaining, restAlertStartedRef.current)) {
        restAlertStartedRef.current = true
        void haptics.timerFinished()
      }
      if (remaining === 0) {
        restEndsAtRef.current = null
        setRestRunning(false)
        setRestEndsAt(null)
        removeStored(REST_TIMER_KEY)
        setRestNotificationMessage('')
        triggerRestDone()
        return
      }
      restDisplay.current?.(remaining)
    }

    updateTimer()
    const intervalId = window.setInterval(updateTimer, 1000)

    return () => window.clearInterval(intervalId)
  }, [restEndsAt, restRunning])

  useEffect(() => {
    if (screen.name !== 'session') {
      return
    }

    // Reviewing a past attempt must not move the active workout's saved position.
    if (screen.readOnly) return
    const savedY = scrollPositionsRef.current[screen.sessionId] ?? 0
    const restoreId = window.setTimeout(() => window.scrollTo({ top: savedY }), 0)

    const saveScroll = () => {
      if (scrollTimer.current !== null) {
        window.clearTimeout(scrollTimer.current)
      }

      scrollTimer.current = window.setTimeout(() => {
        // Editor scrolling is temporary. A delayed scroll write during Save would also
        // change the draft identity while its recovery copy is being written.
        if (draftRef.current) return
        const y = Math.round(window.scrollY)
        if ((scrollPositionsRef.current[screen.sessionId] ?? 0) === y) return
        setData((current) => ({
          ...current,
          scrollBySession: {
            ...current.scrollBySession,
            [screen.sessionId]: y,
          },
        }))
      }, 300)
    }

    window.addEventListener('scroll', saveScroll, { passive: true })

    return () => {
      window.clearTimeout(restoreId)
      window.removeEventListener('scroll', saveScroll)
      if (scrollTimer.current !== null) {
        window.clearTimeout(scrollTimer.current)
      }
    }
  }, [screen])

  // Sticky elements still cover the viewport used by scrollIntoView. Include safe areas
  // and a possible two-line notification warning in the space reserved around each row.
  useEffect(() => {
    const root = sessionScreen.current
    const header = root?.querySelector<HTMLElement>('.ws-header')
    const dock = root?.querySelector<HTMLElement>('.ws-dock')
    if (!root || !header) return
    let dockHeight = dock?.offsetHeight ?? 0
    const measure = () => {
      const previous = dockHeight
      dockHeight = dock?.offsetHeight ?? 0
      root.style.setProperty('--header-height', header.offsetHeight + 'px')
      root.style.setProperty('--dock-height', dockHeight + 'px')
      // Permission replies can enlarge the timer after auto-advance has finished.
      // Do not pull a user back to an exercise they scrolled away from.
      if (!dock || dockHeight <= previous) return
      const row = root.querySelector<HTMLElement>('.ws-item.open')
      if (!row) return
      const bounds = row.getBoundingClientRect()
      const headerBottom = header.getBoundingClientRect().bottom
      const dockTop = dock.getBoundingClientRect().top
      if (bounds.top >= headerBottom && bounds.top < dockTop && bounds.bottom > dockTop) {
        window.scrollBy({ top: Math.min(bounds.bottom - dockTop + 8, bounds.top - headerBottom), behavior: 'instant' })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    if (dock) observer.observe(dock)
    return () => observer.disconnect()
  }, [screen, editMode])

  const expandedGroup = screen.name === 'session'
    ? (screen.readOnly ? historyExercise?.groupId : data.expandedBySession[screen.sessionId]) ?? null
    : null

  // Smoothly bring the active exercise into view when it changes — e.g. after Done/Failed
  // auto-advances to the next pending exercise, or when expanding a different one. Skips the first
  // run per session so it doesn't fight the saved-scroll restore on entry.
  useEffect(() => {
    if (screen.name !== 'session') {
      expandedRef.current = null
      return
    }
    const previous = expandedRef.current
    // Saving a tall editor remounts the shorter workout row, even when its id is unchanged.
    const target = editMode ? `edit:${expandedGroup}` : expandedGroup
    expandedRef.current = target
    if (!editMode && previous?.startsWith('edit:')) {
      // The editor can leave a row inside the viewport but behind a sticky bar.
      // Measure the actual fallback row after layout, even if its old id was removed.
      const frame = window.requestAnimationFrame(() => {
        const root = sessionScreen.current
        const row = root?.querySelector('.ws-item.open')?.getBoundingClientRect()
        const header = root?.querySelector('.ws-header')?.getBoundingClientRect()
        const dock = root?.querySelector('.ws-dock')?.getBoundingClientRect()
        if (!row || !header || !dock) return
        const top = header.bottom + 8
        const bottom = dock.top - 8
        const delta = row.top < top || row.height > bottom - top
          ? row.top - top : Math.max(0, row.bottom - bottom)
        if (delta) window.scrollBy({ top: delta, behavior: scrollBehavior() })
      })
      return () => window.cancelAnimationFrame(frame)
    }
    if (expandedGroup && (screen.readOnly || previous !== null) && previous !== target) {
      // Wait for the expand/collapse height animation to settle, then scroll only if the item isn't
      // already on screen (block:'nearest'). 'center' moved the view on every tap — even when the
      // item was visible — and fought the growing card, which read as jitter on a near-fitting list.
      const id = window.setTimeout(() => {
        const row = sessionScreen.current?.querySelector<HTMLElement>('.ws-item.open')
        if (row?.querySelector<HTMLInputElement>('.ex-name')?.value === '') return
        row?.scrollIntoView({
          behavior: previous === null ? 'instant' : scrollBehavior(), block: 'nearest',
        })
      }, previous === null || scrollBehavior() === 'instant' ? 0 : 210)
      return () => window.clearTimeout(id)
    }
  }, [expandedGroup, screen, editMode])

  useEffect(() => {
    return () => {
      if (pulseTimer.current !== null) {
        window.clearTimeout(pulseTimer.current)
      }
      if (syncTimer.current !== null) {
        window.clearTimeout(syncTimer.current)
      }
      if (recoverySyncTimer.current !== null) {
        window.clearTimeout(recoverySyncTimer.current)
      }
    }
  }, [])

  const sortedSessions = useMemo(
    () => [...data.sessions].sort((a, b) => b.createdAt - a.createdAt),
    [data.sessions],
  )
  const showHistoryProgram = useMemo(() =>
    data.sessions.some(session => session.programId !== data.sessions[0].programId), [data.sessions])
  const inProgress = screen.name === 'progress-analysis'
  const completedSessionIds = useMemo(() => {
    const ids = new Set<string>()
    if (inProgress) {
      for (const session of data.sessions) if (isSessionFinished(session)) ids.add(session.id)
    }
    return ids
  }, [inProgress, data])
  const historyOptionsSession = historyOptionsSessionId
    ? data.sessions.find((session) => session.id === historyOptionsSessionId) ?? null
    : null
  const activeProgram =
    data.programs.find((program) => program.id === data.activeProgramId) ?? data.programs[0]
  const activeProgramWorkouts = activeProgram.workoutIds
    .map((workoutId) => data.templates.find((template) => template.id === workoutId))
    .filter((workout): workout is WorkoutTemplate => Boolean(workout))
  const currentWorkoutSession = currentSessionIdsRef.size
    ? sortedSessions.find(session => currentSessionIdsRef.has(session.id) && !isSessionClosed(session))
    : undefined
  const programsLocked = Boolean(currentWorkoutSession)
  const android = useAndroidUpdate(latestApk, installedBuild, screen.name === 'main', Boolean(currentWorkoutSession), releaseChecked)

  const reorderGroups = (workoutId: WorkoutId, activeId: string, overId: string) => {
    const workout = data.templates.find((template) => template.id === workoutId)
    const oldIndex = workout?.groups.findIndex((group) => group.id === activeId) ?? -1
    const newIndex = workout?.groups.findIndex((group) => group.id === overId) ?? -1
    if (oldIndex < 0 || newIndex < 0) {
      return
    }
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => {
        if (template.id !== workoutId) {
          return template
        }
        const groups = [...template.groups]
        const [moved] = groups.splice(oldIndex, 1)
        groups.splice(newIndex, 0, moved)
        return { ...template, groups }
      }),
    }))
    void haptics.dragDrop()
  }

  const addTemplateDefaults = (current: AppData, templates: readonly WorkoutTemplate[]) => {
    const variantPrefs = { ...current.variantPrefs }
    const baselineResults = { ...current.baselineResults }
    for (const template of templates) {
      for (const group of template.groups) {
        variantPrefs[group.id] = group.activeVariantId
        for (const variant of group.variants) {
          baselineResults[variant.id] = variant.lastResult
        }
      }
    }
    return { variantPrefs, baselineResults }
  }

  const removeTemplateDefaults = (current: AppData, removedTemplates: readonly WorkoutTemplate[]) => {
    const variantPrefs = { ...current.variantPrefs }
    const baselineResults = { ...current.baselineResults }
    for (const template of removedTemplates) {
      for (const group of template.groups) {
        delete variantPrefs[group.id]
        for (const variant of group.variants) delete baselineResults[variant.id]
      }
    }
    return { variantPrefs, baselineResults }
  }

  const submitProgramDialog = async () => {
    if (!programDialog) return
    const name = programDialog.name.trim()
    if (!name) {
      setProgramDialog({ ...programDialog, error: 'Enter a program name.' })
      void haptics.reject()
      return
    }
    const duplicate = data.programs.some(
      (program) => program.name.toLocaleLowerCase() === name.toLocaleLowerCase() &&
        (programDialog.mode === 'create' || program.id !== programDialog.programId),
    )
    if (duplicate) {
      setProgramDialog({ ...programDialog, error: 'Use a different program name.' })
      void haptics.reject()
      return
    }

    if (programDialog.mode === 'rename') {
      if (await storeRecoveryCopy('before-program-change') === 'error') {
        void haptics.reject()
        return
      }
      setData((current) => ({
        ...current,
        programs: current.programs.map((program) =>
          program.id === programDialog.programId ? { ...program, name } : program,
        ),
      }))
      setProgramDialog(null)
      void haptics.confirm()
      return
    }

    if (data.programs.length >= MAX_PROGRAMS) {
      setProgramDialog({ ...programDialog, error: 'Program limit reached.' })
      void haptics.reject()
      return
    }

    const created = createProgram(name, programDialog.days, data.restSeconds, createId)
    setData((current) => {
      const defaults = addTemplateDefaults(current, created.templates)
      return {
        ...current,
        templates: [...current.templates, ...created.templates],
        programs: [...current.programs, created.program],
        ...defaults,
      }
    })
    setProgramDialog(null)
    navigate({ name: 'program', programId: created.program.id })
    void haptics.confirm()
  }

  const addProgramWorkout = (program: WorkoutProgram) => {
    if (programsLocked || commitLock.current || program.workoutIds.length >= MAX_PROGRAM_DAYS) return
    const names = new Set(data.templates.filter(t => program.workoutIds.includes(t.id)).map(t => t.name.trim().toLowerCase()))
    let index = program.workoutIds.length
    if (names.has(workoutNameForIndex(index).toLowerCase())) {
      index = 0
      while (names.has(workoutNameForIndex(index).toLowerCase())) index++
    }
    const workout = createBlankWorkout(index, data.restSeconds, createId)
    openProgramWorkoutEditor(workout, program.id)
  }

  const removeProgramWorkout = (program: WorkoutProgram, workoutId: string) => {
    const base = editSnapshotRef.current
    const saved = base?.templates.find(template => template.id === workoutId)
    if (!base || !saved || programsLocked || program.workoutIds.length <= MIN_PROGRAM_DAYS) return
    setConfirmDialog({
      title: `Remove ${saved.name}?`,
      message: 'This removes the workout from your program. Your history stays.',
      confirmLabel: 'Remove',
      danger: true,
      onConfirm: async () => {
        if (await storeRecoveryCopy('before-program-change', base) === 'error') {
          setConfirmDialog(c => c && { ...c, message: 'Safety copy failed. Nothing changed. Free some space and retry.' })
          return false
        }
        // Remove the saved day without committing any pending editor changes.
        const next = {
          ...base,
          ...removeTemplateDefaults(base, [saved]),
          templates: base.templates.filter(t => t.id !== workoutId),
          programs: base.programs.map(p => p.id !== program.id ? p : {
            ...p, workoutIds: p.workoutIds.filter(id => id !== workoutId),
          }),
          currentSessionByWorkout: Object.fromEntries(
            Object.entries(base.currentSessionByWorkout).filter(([id]) => id !== workoutId),
          ),
        }
        if (!await commitReplacement(next, undefined, () => committedRef.current === base && !staleWorkoutTab())) return false
        discardDraft()
        setConfirmDialog(null)
        window.scrollTo({ top: 0 })
      },
    })
  }

  const activateProgram = (program: WorkoutProgram) => {
    if (programsLocked || program.id === data.activeProgramId) return
    setData((current) => ({ ...current, activeProgramId: program.id }))
    void haptics.confirm()
  }

  const deleteProgram = (program: WorkoutProgram) => {
    if (programsLocked || data.programs.length <= 1) return
    const historyCount = data.sessions.filter((session) => session.programId === program.id).length
    setConfirmDialog({
      title: 'Delete program?',
      message: historyCount > 0
        ? `${historyCount} ${historyCount === 1 ? 'workout stays' : 'workouts stay'} in History and Progress.`
        : 'Its workout setup will be removed.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        if (await storeRecoveryCopy('before-program-change') === 'error') {
          setConfirmDialog(c => c && { ...c, message: 'Safety copy failed. Nothing changed. Free some space and retry.' })
          return false
        }
        const removedIds = new Set(program.workoutIds)
        const update = (current: AppData) => {
          const remainingPrograms = current.programs.filter((candidate) => candidate.id !== program.id)
          const removedTemplates = current.templates.filter((template) => removedIds.has(template.id))
          const defaults = removeTemplateDefaults(current, removedTemplates)
          return {
            ...current,
            templates: current.templates.filter((template) => !removedIds.has(template.id)),
            programs: remainingPrograms,
            activeProgramId:
              current.activeProgramId === program.id ? remainingPrograms[0].id : current.activeProgramId,
            currentSessionByWorkout: Object.fromEntries(
              Object.entries(current.currentSessionByWorkout).filter(([workoutId]) => !removedIds.has(workoutId)),
            ),
            ...defaults,
          }
        }
        if (!await commitReplacement(update(committedRef.current))) return false
        setConfirmDialog(null)
        setScreenStack((current) => current.slice(0, -1))
        setScreenState({ name: 'programs' })
      },
    })
  }

  const discardDraft = () => {
    draftRef.current = null
    editSnapshotRef.current = null
    invalidWeights.current.clear()
    setCheckNames(false)
    setEditError('')
    setDraft(null)
    setEditDirty(false)
    setEditMode(false)
    setEditingProgramWorkoutId(null)
    if (cloudUserRef.current && !syncInProgress.current) setSyncAttempt(n => n + 1)
  }

  const beginDraft = () => {
    if (commitLock.current) return
    // The workout positions its active row when the editor closes. A delayed history.back()
    // could otherwise restore the pre-edit scroll offset over that row's new position.
    if (screen.name === 'session') window.history.scrollRestoration = 'manual'
    const base = committedRef.current
    editSnapshotRef.current = base
    draftRef.current = base
    setDraft(base)
    setEditError('')
    setEditDirty(false)
    setEditMode(true)
  }

  const openProgramWorkoutEditor = (workout: WorkoutTemplate, newDayProgramId?: string) => {
    if (programsLocked || commitLock.current) return
    beginDraft()
    setWorkoutName(workout.name)
    if (newDayProgramId) {
      // Only Save adds the new day to the program.
      setData(current => ({
        ...current,
        ...addTemplateDefaults(current, [workout]),
        templates: [...current.templates, workout],
        programs: current.programs.map(p => p.id === newDayProgramId
          ? { ...p, workoutIds: [...p.workoutIds, workout.id] } : p),
      }))
    }
    if (workout.needsExerciseName) {
      // Only a named exercise is committed. Cancelling leaves the day unconfigured.
      const { needsExerciseName: _pending, ...day } = workout
      const first = day.groups[0]
      const configured = {
        ...day, groups: [
          { ...first, variants: first.variants.map(variant => ({ ...variant, name: '' })) },
          ...day.groups.slice(1),
        ],
      }
      setData(current => ({
        ...current, templates: current.templates.map(t => t.id === day.id ? configured : t),
      }))
    }
    setEditingProgramWorkoutId(workout.id)
    setPlannerExpandedId(workout.needsExerciseName ? workout.groups[0].id : '')
    window.scrollTo({ top: 0 })
  }

  const weightValidity = (id: string, valid: boolean) => {
    if (valid) invalidWeights.current.delete(id)
    else invalidWeights.current.add(id)
    setEditError(invalidWeights.current.size ? 'Enter a valid weight of 0 kg or more.' : '')
  }

  const saveProgramWorkoutEditor = async () => {
    const base = editSnapshotRef.current
    const currentDraft = draftRef.current
    if (!base || !currentDraft || confirmBusyRef.current) return
    const workoutId = screen.name === 'session' ? screen.workoutId : editingProgramWorkoutId
    const name = workoutName.trim()
    if (screen.name === 'program') {
      const plan = currentDraft.programs.find(p => p.id === screen.programId)
      const duplicate = plan?.workoutIds.some(id => id !== workoutId &&
        currentDraft.templates.find(t => t.id === id)?.name.toLocaleLowerCase() === name.toLocaleLowerCase())
      if (!name || duplicate) {
        setEditError(!name ? 'Enter a workout name.' : 'Use a different workout name.')
        document.getElementById('workout-name')?.focus()
        void haptics.reject()
        return
      }
    }
    const unnamed = currentDraft.templates.find(t => t.id === workoutId)?.groups.find(g => !soleVariant(g).name.trim())
    if (unnamed) {
      setCheckNames(true)
      if (screen.name === 'session') expandExercise(screen.sessionId, unnamed.id)
      else setPlannerExpandedId(unnamed.id)
      requestAnimationFrame(() => {
        const field = document.getElementById(`exercise-${unnamed.id}`)?.querySelector<HTMLInputElement>('.ex-name')
        field?.focus({ preventScroll: true })
        field?.scrollIntoView({ block: 'center' })
      })
      void haptics.reject()
      return
    }
    if (invalidWeights.current.size) { void haptics.reject(); return }
    if (!editDirtyRef.current && !isMeaningfulChange(base, currentDraft)) { discardDraft(); return }
    confirmBusyRef.current = true
    setEditingBusy(true)
    try {
      const current = () => committedRef.current === base && currentDraft === draftRef.current && !staleWorkoutTab()
      if (!current()) { setEditError('This workout changed elsewhere. Export your edits and reopen it.'); return }
      const next = screen.name === 'session'
        ? transitionSession(currentDraft, screen.sessionId)
        : { ...currentDraft, templates: currentDraft.templates.map(t => t.id === workoutId ? { ...t, name } : t) }
      if (!isValidBackup(next)) { setEditError('Check exercise names, weights and visible exercises.'); return }
      if (await storeRecoveryCopy('before-workout-edit', base) === 'error') {
        setEditError('Could not save a safety copy. Free some space and try again.')
        void haptics.reject()
        return
      }
      if (!current() || !await commitReplacement(next, undefined, current)) {
        if (!current()) setEditError('The workout changed. Check the latest edits and retry.')
        void haptics.reject()
        return
      }
      discardDraft()
      void haptics.confirm()
    } finally { setEditingBusy(false); confirmBusyRef.current = false }
  }

  // Cancel the "choose which data to keep" prompt: undo the sign-in attempt entirely by signing out,
  // so the app returns to exactly the state it was in before this account was tried. Local data is
  // never touched by the conflict flow, so nothing is lost.
  const cancelSyncConflict = async () => {
    manualSyncPendingRef.current = false
    setSyncConflict(null)
    await signOut(false)
  }

  const resolveSyncConflict = (keep: 'account' | 'device') => {
    if (!syncConflict || syncConflict.userId !== cloudUserRef.current?.id) return
    choiceRef.current = { conflict: syncConflict, keep }
    manualSyncPendingRef.current = true
    setSyncConflict(null)
    setSyncAttempt(n => n + 1)
  }

  const navigate = (nextScreen: Screen) => {
    setScreenStack((currentStack) => [...currentStack, screen])
    setScreenState(nextScreen)
    window.history.pushState({ fitnessHub: true }, '')
  }

  const goBack = (fallback: Screen) => {
    // Drive the in-app back button through browser history so it behaves identically to the
    // Android back gesture / browser back: history.back() fires popstate, which pops the stack.
    // This keeps the navigation stack and the history stack in sync (the previous split path
    // let them drift, which made the back gesture stop working).
    if (screenStack.length > 0) {
      window.history.back()
    } else {
      setScreenState(fallback)
    }
  }

  const closeAllDialogs = () => {
    setWeightDialog(null)
    setPreviousDialog(null)
    setLinkDialog(null)
    authGeneration.current++
    setAuthDialog(null)
    setPasswordDialog(null)
    setAccountDialogOpen(false)
    setApkDialogOpen(false)
    setStartDialogOpen(false)
    setConfirmDialog(null)
    setWorkoutSummaryDialog(null)
    setHistoryOptionsSessionId(null)
    setDurationDialog(null)
    setRecoveryDialog(null)
    setProgramDialog(null)
    setProgressDialog(null)
    if (syncConflictRef.current) void cancelSyncConflict()
  }

  const scrollToSession = (sessionId: string) => {
    window.setTimeout(() => {
      const card = document.getElementById(`hist-${sessionId}`)
      card?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' })
      setHighlightSession(sessionId)
      window.setTimeout(() => {
        setHighlightSession((current) => (current === sessionId ? null : current))
      }, 1800)
    }, 0)
  }

  const openDurationEditor = (session: WorkoutSession) => {
    if (session.finishedAt === undefined || session.finishedAt <= session.createdAt) return
    const totalMinutes = Math.min(
      MAX_WORKOUT_DURATION_SECONDS / 60,
      Math.max(10, Math.round((session.finishedAt - session.createdAt) / 60_000)),
    )
    setHistoryOptionsSessionId(null)
    setDurationDialog({
      sessionId: session.id,
      hours: String(Math.floor(totalMinutes / 60)),
      minutes: String(totalMinutes % 60),
      error: '',
    })
  }

  const saveDuration = () => {
    if (!durationDialog) return
    const hours = Number(durationDialog.hours)
    const minutes = Number(durationDialog.minutes)
    const totalSeconds = workoutDurationSeconds(hours, minutes)
    if (totalSeconds === null) {
      setDurationDialog({ ...durationDialog, error: 'Enter a duration from 10 minutes to 3 hours.' })
      void haptics.reject()
      return
    }
    setData((current) => ({
      ...current,
      sessions: current.sessions.map((session) =>
        session.id === durationDialog.sessionId
          ? { ...session, finishedAt: session.createdAt + totalSeconds * 1000 }
          : session,
      ),
    }))
    setDurationDialog(null)
    void haptics.confirm()
  }

  // Schedule (or reschedule) the native locked-screen alarm for the given end time, surfacing the
  // outdated-APK / failure states under the dock. Shared by starting and extending the rest timer.
  const enqueueRestAlarm = <T,>(operation: () => Promise<T>) => {
    const result = restAlarmQueueRef.current.then(operation, operation)
    restAlarmQueueRef.current = result.then(() => undefined, () => undefined)
    return result
  }

  const startRestAlarm = (endsAt: number) => {
    const actionId = ++restAlarmActionRef.current
    setRestNotificationMessage('')
    const current = () => actionId === restAlarmActionRef.current && restEndsAtRef.current === endsAt
    void enqueueRestAlarm(() => scheduleRestNotification(endsAt, current)).then((result) => {
      if (actionId !== restAlarmActionRef.current) {
        return
      }
      if (result.status === 'outdated') {
        setRestNotificationMessage(
          'Update the Android app for locked-screen rest alerts. The timer still works.',
        )
      } else if (result.status === 'limited') {
        setRestNotificationMessage(result.detail ?? '')
      } else if (result.status === 'failed') {
        if (result.detail) {
          console.warn('Rest alarm failed:', result.detail)
        }
        setRestNotificationMessage('Locked-screen rest alert unavailable. The timer still works.')
      }
    })
  }

  // "+10s" while resting: push the end time out without restarting, and re-arm the native alarm.
  const extendRest = () => {
    const currentEndsAt = restEndsAtRef.current
    if (!restRunning || currentEndsAt === null) {
      return
    }
    const endsAt = currentEndsAt + REST_STEP_SECONDS * 1000
    const duration = restDurationRef.current + REST_STEP_SECONDS
    restEndsAtRef.current = endsAt
    restDurationRef.current = duration
    restAlertStartedRef.current = false
    haptics.cancelTimerAlert()
    setRestEndsAt(endsAt)
    restDisplay.current?.(restSecondsRemaining(endsAt, Date.now()))
    setRestDuration(duration)
    if (!setStored(REST_TIMER_KEY, JSON.stringify({ endsAt, duration, sessionId: restOwner.current }))) {
      setStorageError(true)
    }
    void haptics.selection()
    startRestAlarm(endsAt)
  }

  const triggerRestDone = () => {
    setRestPulse(true)

    if (pulseTimer.current !== null) {
      window.clearTimeout(pulseTimer.current)
    }

    pulseTimer.current = window.setTimeout(() => setRestPulse(false), 1100)
  }

  const renderApkTileStatus = () => {
    if (android.available || android.upToDate) {
      return (
        <small className="home-tile-status">
          <span className={`sync-status ${android.available ? 'update' : 'synced'}`}>
            <i aria-hidden="true" />
            {android.available ? android.label : 'Up to date'}
          </span>
        </small>
      )
    }
    return (
      <small>
        {android.native
          ? installedBuild !== null ? `Installed · Build ${installedBuild}` : 'Installed'
          : android.build !== null ? `Build ${android.build} available` : 'Download'}
      </small>
    )
  }

  const renderApkTile = () => {
    return (
      <button className={`home-tile${android.available ? ' update' : ''}`} type="button" onClick={() => setApkDialogOpen(true)}>
        <span className="home-tile-icon"><Icon name="download" size={22} /></span>
        <span className="home-tile-text">
          <span>Android</span>
          {renderApkTileStatus()}
        </span>
      </button>
    )
  }

  const renderMain = () => {
    const resumable = currentWorkoutSession
    const now = Date.now()
    const latestProgramSession = sortedSessions.find((session) => session.programId === activeProgram.id && session.createdAt <= now)
    const lastWorkoutIndex = activeProgramWorkouts.findIndex((workout) => workout.id === latestProgramSession?.workoutId)
    const suggestedWorkout = activeProgramWorkouts[(lastWorkoutIndex + 1) % activeProgramWorkouts.length] ?? activeProgramWorkouts[0]
    const suggestedId = suggestedWorkout.id
    const otherWorkouts = activeProgramWorkouts.filter((template) => template.id !== suggestedId)
    const sessionCount = data.sessions.length

    const refreshReady = homePullDistance >= HOME_REFRESH_THRESHOLD_PX
    const refreshVisibility = Math.min(1, homePullDistance / HOME_REFRESH_THRESHOLD_PX)
    const refreshRotation = Math.round(Math.min(1, homePullDistance / HOME_REFRESH_MAX_PULL_PX) * 360)

    return (
      <main
        ref={homeRef}
        className={`home${homePulling ? ' pulling' : ''}${homeRefreshing ? ' refreshing' : ''}`}
        aria-label="Fitness Hub"
      >
        {(homePullDistance > 0 || homeRefreshing) && (
          <div
            className={`home-refresh${homeRefreshing ? ' refreshing' : refreshReady ? ' ready' : ''}`}
            style={{
              opacity: homeRefreshing ? 1 : refreshVisibility,
              transform: `translate(-50%, ${Math.round(-36 + homePullDistance * 0.85)}px)`,
            }}
            role="status"
            aria-label={homeRefreshing ? 'Refreshing' : refreshReady ? 'Release to refresh' : 'Pull to refresh'}
          >
            <span
              className="home-refresh-glyph"
              style={{ transform: `rotate(${refreshRotation}deg)` }}
            >
              <Icon name="refresh" size={18} />
            </span>
          </div>
        )}
        <div className="home-pull-content" style={{ transform: `translateY(${Math.round(homePullDistance)}px)` }}>
          <header className="home-top">
            <div className="home-heading">
              <h1>Fitness Hub</h1>
              <p className="home-sub">{formatMenuDate()}</p>
            </div>
            <span className="home-logo" aria-hidden="true">
              <img src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="" />
            </span>
          </header>

        {resumable && (
          <button
            className="home-resume"
            type="button"
            onClick={() => openSession(resumable.workoutId, resumable.id)}
          >
            <span className="home-resume-row">
              <strong>Resume workout</strong>
              <Icon name="play" size={24} />
            </span>
            <span className="home-resume-sub">
              {getSessionWorkout(resumable).name} · {countDone(resumable)} of{' '}
              {displayedGroups(getSessionWorkout(resumable).groups).length} logged
            </span>
            <span className="home-rail" aria-hidden="true">
              {displayedGroups(getSessionWorkout(resumable).groups).map(({ group }) => {
                const groupEntry = resumable.groupEntries[group.id]
                const result = groupEntry?.entries[group.activeVariantId]?.result
                return <i className={result === 'success' ? 'done' : result === 'failure' ? 'failed' : ''} key={group.id} />
              })}
            </span>
          </button>
        )}

        {!resumable && (
          <button className="home-start-primary" type="button" onClick={() => setStartDialogOpen(true)}>
            <span className="home-start-main">
              <strong>{suggestedWorkout.needsExerciseName ? 'Set up workout' : 'Start workout'}</strong>
              <small>Up next · {getWorkout(suggestedId).name}</small>
            </span>
            <Icon name="forward" size={24} />
          </button>
        )}

        <div className="home-tiles">
          <div className="home-bottom-tiles">
            <button className="home-tile" type="button" onClick={() => {
              setOlderHistoryPages(0)
              historyScroll.current = 0
              navigate({ name: 'global-history' })
            }}>
              <span className="home-tile-icon"><Icon name="history" size={22} /></span>
              <span className="home-tile-text">
                <span>History</span>
                <small>{sessionCount} {sessionCount === 1 ? 'workout' : 'workouts'}</small>
              </span>
            </button>

            <button className="home-tile" type="button" onClick={() => navigate({ name: 'progress-analysis' })}>
              <span className="home-tile-icon"><Icon name="chart" size={22} /></span>
              <span className="home-tile-text">
                <span>Progress</span>
                <small>Stats and exercises</small>
              </span>
            </button>
          </div>

          <div className="home-bottom-tiles">
            <button className="home-tile" type="button" onClick={() => navigate({ name: 'programs' })}>
              <span className="home-tile-icon"><Icon name="program" size={22} /></span>
              <span className="home-tile-text">
                <span>Program</span>
                <small>{data.programs.length > 1 ? activeProgram.name : 'Workout plan'}</small>
              </span>
            </button>

            <button className="home-tile" type="button" onClick={() => navigate({ name: 'settings' })}>
              <span className="home-tile-icon"><Icon name="settings" size={22} /></span>
              <span className="home-tile-text">
                <span>Settings</span>
                <small>Backups and other</small>
              </span>
            </button>
          </div>

          <div className="home-bottom-tiles">
            {supabase &&
              (cloudUser ? (
                <button className="home-tile" type="button" onClick={() => setAccountDialogOpen(true)}>
                  <span className="home-tile-icon"><Icon name="cloud" size={22} /></span>
                  <span className="home-tile-text">
                    <span>Account</span>
                    <small className="home-tile-status">
                      <span className={`sync-status ${retryAt && syncStatus === 'error' ? 'update' : syncStatus}`}>
                        <i aria-hidden="true" />
                        {retryAt && syncStatus === 'error' ? 'Waiting' : syncStatusLabel(syncStatus)}
                      </span>
                    </small>
                  </span>
                </button>
              ) : (
                <button
                  className="home-tile"
                  type="button"
                  onClick={() => setAuthDialog({ mode: 'in', email: '', password: '', error: '', note: '', busy: false })}
                >
                  <span className="home-tile-icon"><Icon name="cloud" size={22} /></span>
                  <span className="home-tile-text">
                    <span>Account</span>
                    <small>Sign in to sync</small>
                  </span>
                </button>
              ))}

            {renderApkTile()}
          </div>
        </div>
        </div>

        {startDialogOpen && (
          <Dialog title="Start workout">
            <div className="start-sheet">
              <button
                className="start-next"
                type="button"
                onClick={() => {
                  setStartDialogOpen(false)
                  startSession(suggestedId)
                }}
              >
                <span className="start-next-main">
                  <small>{suggestedWorkout.needsExerciseName ? 'Set up' : 'Up next'}</small>
                  <strong>{getWorkout(suggestedId).name}</strong>
                </span>
                <Icon name={suggestedWorkout.needsExerciseName ? "forward" : "play"} size={22} />
              </button>

              {otherWorkouts.length > 0 && (
                <>
                  <p className="start-or">Other workouts</p>
                  {otherWorkouts.map((workout) => (
                    <button
                      key={workout.id}
                      className="start-other"
                      type="button"
                      onClick={() => {
                        setStartDialogOpen(false)
                        startSession(workout.id)
                      }}
                    >
                      <span>{workout.name}</span>
                      {workout.needsExerciseName && <span className="program-edit-label">Set up</span>}
                      <Icon name="forward" size={18} />
                    </button>
                  ))}
                </>
              )}

              <button className="choice-cancel" type="button" onClick={() => setStartDialogOpen(false)}>
                Cancel
              </button>
            </div>
          </Dialog>
        )}
      </main>
    )
  }

  const renderHistory = (sessions: WorkoutSession[], onBack: () => void, title = 'History') => {
    const today = new Date()
    const visibleCount = historyVisibleCount(sessions, olderHistoryPages, today)
    const visibleSessions = sessions.slice(0, visibleCount)
    const tracker = buildTrackerDays(visibleSessions, today)
    const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
    const range = sessions.length
      ? `${shortDate.format(tracker[tracker.length - 1].date)} – ${shortDate.format(today)}`
      : undefined
    // Share date formatters across cards, but pick up time zone changes on the next visit.
    const thisYear = absoluteDateFormatter(false)
    const otherYears = absoluteDateFormatter(true)
    const formatDate = (time: number) => new Date(time).getFullYear() === today.getFullYear()
      ? thisYear(time) : otherYears(time)

    return (
      <Page title={title} onBack={onBack} headerDetail={range && <span className="hist-range">{range}</span>}>
        {sessions.length === 0 ? (
          <EmptyState text="No workouts yet." />
        ) : (
          <>
            <div className="hist-tracker" aria-label="Last 28 days">
              <div className="hist-tracker-weekdays" aria-hidden="true">
                {tracker.slice(0, 7).map((day) => (
                  <span key={day.key}>{day.weekdayLabel}</span>
                ))}
              </div>
              <div className="hist-tracker-row">
                {tracker.map((day, offset) => {
                  const latest = day.sessions[0]
                  const label = day.sessions.length
                    ? `${day.label} · ${day.sessions.map((s) => sessionStatusLabel(s.status).toLowerCase()).join(', ')}`
                    : `${day.label} · no workout`
                  return (
                    <button
                      key={day.key}
                      type="button"
                      className={`hist-day ${day.sessions.length ? 'has' : 'empty'}`}
                      disabled={!latest}
                      aria-current={offset === 0 ? 'date' : undefined}
                      aria-label={label}
                      title={label}
                      onClick={() => latest && scrollToSession(latest.sessionId)}
                    >
                      {day.sessions.map((session, index) => (
                        <i className={`hist-seg ${session.status}`} key={index} />
                      ))}
                      <span className="hist-day-number" aria-hidden="true">{day.date.getDate()}</span>
                    </button>
                  )
                })}
              </div>
              <div className="hist-tracker-legend">
                <span><i className="dot done" />Completed</span>
                <span><i className="dot ended-early" />Ended early</span>
                <span><i className="dot unfinished" />Unfinished</span>
                <span className="hist-tracker-ends">last 28 days</span>
              </div>
            </div>

            <div className="hist-list">
              {visibleSessions.map((session) => {
                const workout = getSessionWorkout(session)
                const slots = sessionSlots(session)
                const doneCount = countDone(session, slots)
                const total = slots.length
                const status = sessionHistoryStatus(session, total > 0 && doneCount === total)
                return (
                  <article
                    className={`hist-card ${highlightSession === session.id ? 'highlight' : ''}`}
                    id={`hist-${session.id}`}
                    key={session.id}
                  >
                    <button className="hist-open" type="button" onClick={() => {
                      historyScroll.current = window.scrollY
                      setHistoryOptionsSessionId(session.id)
                    }}>
                      <span className="hist-main">
                        <strong>{workout.name}</strong>
                        <small>{formatHistorySessionLine(session, showHistoryProgram, formatDate)}</small>
                        <small className="hist-ago">{formatWorkoutAge(session.createdAt)}</small>
                      </span>
                      <span className={`hist-chip ${status}`}>
                        {sessionStatusLabel(status)}
                        {status !== 'done' && <em>{doneCount}/{total} logged</em>}
                      </span>
                    </button>
                  </article>
                )
              })}
            </div>
            {visibleCount < sessions.length && (
              <button
                className="hist-load-more"
                type="button"
                onClick={() => setOlderHistoryPages(pages => pages + 1)}
              >
                Show older workouts
              </button>
            )}
          </>
        )}
      </Page>
    )
  }

  const submitAuth = async () => {
    if (!authDialog || authDialog.busy || !supabase) return
    const email = authDialog.email.trim()
    const password = authDialog.password
    if (!email || !password) {
      setAuthDialog({ ...authDialog, error: 'Enter your email and password.', note: '' })
      void haptics.reject()
      return
    }
    const generation = ++authGeneration.current
    setAuthDialog({ ...authDialog, busy: true, error: '', note: '' })
    try {
      const result = authDialog.mode === 'in'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password })
      if (generation !== authGeneration.current) return
      if (result.error) throw result.error
      if (result.data.session) setAuthDialog(null)
      else setAuthDialog({ ...authDialog, mode: 'in', password: '', busy: false, error: '', note: 'Check your email to confirm the account, then sign in.' })
      void haptics.confirm()
    } catch (error) {
      if (generation !== authGeneration.current) return
      setAuthDialog(current => current && { ...current, busy: false, error: errorMessage(error) })
      void haptics.reject()
    }
  }

  // "Forgot password?" — Supabase emails a reset link that opens the live web app, where the
  // PASSWORD_RECOVERY handler above prompts for a new password.
  const sendPasswordReset = async () => {
    if (!authDialog || !supabase || authDialog.busy) {
      return
    }

    const email = authDialog.email.trim()
    if (!email) {
      setAuthDialog({ ...authDialog, error: 'Enter your email first.', note: '' })
      void haptics.reject()
      return
    }

    setAuthDialog({ ...authDialog, busy: true, error: '', note: '' })
    const generation = ++authGeneration.current
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: PUBLIC_APP_URL }).catch(error => ({ error: { message: errorMessage(error) } }))
    if (generation !== authGeneration.current) return
    if (error) {
      setAuthDialog((current) => (current ? { ...current, busy: false, error: error.message } : current))
      void haptics.reject()
    } else {
      setAuthDialog((current) =>
        current
          ? { ...current, busy: false, error: '', note: `Reset link sent to ${email}. Use it to set a new password.` }
          : current,
      )
      void haptics.confirm()
    }
  }

  const submitPassword = async () => {
    if (!passwordDialog || !supabase || passwordDialog.busy) {
      return
    }

    if (passwordDialog.value.length < 6) {
      setPasswordDialog({ ...passwordDialog, error: 'Password must be at least 6 characters.' })
      void haptics.reject()
      return
    }

    setPasswordDialog({ ...passwordDialog, busy: true, error: '' })
    const generation = ++authGeneration.current
    const { error } = await supabase.auth.updateUser({ password: passwordDialog.value }).catch(error => ({ error: { message: errorMessage(error) } }))
    if (generation !== authGeneration.current) return
    if (error) {
      setPasswordDialog((current) => (current ? { ...current, busy: false, error: error.message } : current))
      void haptics.reject()
    } else {
      setPasswordDialog(null)
      void haptics.confirm()
    }
  }

  const retryCloudSync = () => {
    if (syncInProgress.current || syncTransport.resumeAt()) return
    setCloudActionError('')
    manualSyncPendingRef.current = true
    setSyncAttempt((current) => current + 1)
  }

  const signOut = async (feedback = true) => {
    if (!supabase || cloudActionBusy) return
    setCloudActionBusy(true)
    setCloudActionError('')
    accountGeneration.current++
    syncInProgress.current = false
    syncReadyRef.current = false
    const prior = cloudUserRef.current
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) throw error
      // Retain legacy provenance if sign-out beat the first storage commit.
      if (workoutOwner() !== undefined) removeStored(SYNCED_ACCOUNT_KEY)
      if (prior) removeStored(SYNCED_VERSION_KEY + prior.id)
      if (prior) removeStored(LAST_SYNCED_KEY + ':' + prior.id)
      setLastSyncedAt(null)
      manualSyncPendingRef.current = false
      cloudUserRef.current = null
      setCloudUser(null)
      setAccountDialogOpen(false)
      if (feedback) void haptics.confirm()
    } catch (error) {
      setCloudActionError('Sign out failed. ' + errorMessage(error))
      setAccountDialogOpen(true)
      void haptics.reject()
    } finally { setCloudActionBusy(false) }
  }

  const recoveryCountLabel = (() => {
    const count = recoveryStore.copies.length
    if (count === 0) return recoverySyncStatus === 'error' ? 'Cloud sync paused' : 'No recovery copies yet'
    const copies = `${count} ${count === 1 ? 'copy' : 'copies'}`
    if (!cloudUser) return `${copies} on this device`
    if (recoverySyncStatus === 'syncing') return `${copies} · Syncing…`
    if (recoverySyncStatus === 'error') return `${copies} · Cloud sync paused`
    if (recoverySyncStatus === 'synced') return copies + (recoveryStore.copies.some(c => !c.owner && confirmedCopies.get(c.id) !== c.hash) ? ' · Includes device-only copies' : ' · Cloud synced')
    return `${copies} on this device`
  })()

  const renderAlternativePicker = () => {
    if (!linkDialog) return null
    const workout = data.templates.find((template) => template.id === linkDialog.workoutId)
    const source = workout?.groups.find((group) => group.id === linkDialog.groupId)
    if (!workout || !source) return null
    const candidates = workout.groups.filter((group) => group !== source && !group.linkId)
    const sourceName = soleVariant(source).name || 'New exercise'
    const choices = (groups: ExerciseGroup[], label: string) => groups.length > 0 && (
      <div className="choice-list">
        <p className="dialog-help">{label}</p>
        {groups.map(group => (
          <button key={group.id} className="choice" type="button"
            onClick={() => linkExercise(workout.id, source.id, group.id)}>
            <span className="ws-dot" style={{ background: muscleColor(soleVariant(group).category) }} aria-hidden="true" />
            <span>{soleVariant(group).name || 'New exercise'}</span>
          </button>
        ))}
      </div>
    )
    const above = candidates.filter(group => firstInWorkout(workout, source.id, group.id) === group)
    const below = candidates.slice(above.length)
    return (
      <Dialog title="Set alternative">
        {choices(above, `Your pick stays visible. ${sourceName} becomes the alternative.`)}
        {choices(below, `${sourceName} stays visible.`)}
        <button className="choice-cancel" type="button" onClick={() => setLinkDialog(null)}>Cancel</button>
      </Dialog>
    )
  }

  const renderProgramWorkoutEditor = (program: WorkoutProgram, workout: WorkoutTemplate) => (
    <>
      <main className="ws-screen editing program-workout-editor">
        <header className="ws-header">
          <button className="ws-back" type="button" disabled={editingBusy} onClick={() => window.history.back()}>Cancel</button>
          <div className="ws-head-title">
            <strong>{committed.templates.some(t => t.id === workout.id) ? 'Edit workout' : 'New workout'}</strong>
          </div>
          <button className="ws-back ws-edit-toggle saving" type="button" disabled={editingBusy} onClick={saveProgramWorkoutEditor}>Save</button>
        </header>

        <section className="ws-list" aria-label={`${workout.name} exercises`}>
          <label className="ex-field">
            <span>Workout name</span>
            <input id="workout-name" className="ws-editor-input" type="text" maxLength={80} disabled={editingBusy}
              value={workoutName} onChange={(event) => {
                setWorkoutName(event.target.value)
                setEditDirty(true)
                if (!invalidWeights.current.size) setEditError('')
              }} />
          </label>
          {editError && <p className="auth-error" role="alert">{editError}</p>}
          <ErrorBoundary fallback={<p role="alert">Editor unavailable. Go back to your workout and try again when online.</p>}>
            <WorkoutEditorList
              Icon={Icon}
              onReorder={(activeId, overId) => reorderGroups(workout.id, activeId, overId)}
              items={workout.groups.map((group) => {
                const partner = group.linkId
                  ? workout.groups.find((other) => other.id !== group.id && other.linkId === group.linkId)
                  : undefined
                return {
                  id: group.id,
                  checkName: checkNames,
                  variant: { ...soleVariant(group), weight: nextWeightFor(data, workout.id, soleVariant(group)) },
                  onWeightValidity: (valid: boolean) => weightValidity(group.id, valid),
                  restSeconds: group.restSeconds,
                  hidden: Boolean(group.hidden),
                  linkedPartnerName: partner ? soleVariant(partner).name || 'New exercise' : undefined,
                  isExpanded: plannerExpandedId === group.id,
                  canRemove:
                    workout.groups.length > 1 &&
                    displayedGroups(workout.groups.filter((candidate) => candidate.id !== group.id)).length > 0,
                  canLink: !group.linkId && workout.groups.some((other) => other.id !== group.id && !other.linkId),
                  canToggleHidden: Boolean(group.hidden) || Boolean(group.linkId) || displayedGroups(workout.groups).length > 1,
                  onToggle: () => setPlannerExpandedId((current) => current === group.id ? '' : group.id),
                  onVariant: (patch: Partial<ExerciseVariant>) => {
                    setEditDirty(true)
                    updateTemplateVariant(group.activeVariantId, patch.weight === undefined ? patch : { ...patch, plannedWeight: patch.weight })
                  },
                  onRest: (value: number) => editGroupRest(group.id, value),
                  onReplace: () => requestReplaceExercise(workout.id, group),
                  onRemove: () => {
                    setPlannerExpandedId('')
                    removeGroup(workout.id, group.id)
                  },
                  onToggleHidden: () => toggleHidden(workout.id, group.id),
                  onLink: () => setLinkDialog({ workoutId: workout.id, groupId: group.id }),
                  onUnlink: () => unlinkExercise(workout.id, group.id),
                }
              })}
            />
          </ErrorBoundary>
          <button className="ws-add" type="button" onClick={() => addExercise(workout.id)}>
            <Icon name="plus" size={18} />
            Add exercise
          </button>
          {program.workoutIds.length > MIN_PROGRAM_DAYS && committed.templates.some(t => t.id === workout.id) && (
            <button type="button" className="program-delete" disabled={editingBusy}
              onClick={() => removeProgramWorkout(program, workout.id)}>Remove workout</button>
          )}
        </section>
      </main>

      {renderAlternativePicker()}
    </>
  )

  const renderPrograms = () => (
    <Page title="Programs" onBack={() => goBack({ name: 'main' })}>
      {programsLocked && (
        <p className="program-lock" role="status">
          Finish the current workout to change programs.
        </p>
      )}
      <div className="program-list">
        {data.programs.map((program) => {
          const active = program.id === data.activeProgramId
          return (
            <button
              className={`program-card${active ? ' active' : ''}`}
              type="button"
              key={program.id}
              onClick={() => navigate({ name: 'program', programId: program.id })}
            >
              <span className="program-card-main">
                <strong>{program.name}</strong>
                <small>{program.workoutIds.length} {program.workoutIds.length === 1 ? 'day' : 'days'}</small>
              </span>
              {active && <em>Active</em>}
              <Icon name="forward" size={18} />
            </button>
          )
        })}
      </div>
      <button
        className="program-new"
        type="button"
        disabled={programsLocked || data.programs.length >= MAX_PROGRAMS}
        onClick={() => setProgramDialog({
          mode: 'create',
          name: `Program ${data.programs.length + 1}`,
          days: Math.min(MAX_PROGRAM_DAYS, Math.max(MIN_PROGRAM_DAYS, activeProgram.workoutIds.length)),
          error: '',
        })}
      >
        <Icon name="plus" size={18} />
        New program
      </button>
    </Page>
  )

  const renderProgram = (programId: string) => {
    const program = data.programs.find((candidate) => candidate.id === programId)
    if (!program) {
      return (
        <Page title="Program unavailable" onBack={() => goBack({ name: 'programs' })}>
          <EmptyState text="This program was deleted." />
        </Page>
      )
    }
    const workouts = program.workoutIds
      .map((workoutId) => data.templates.find((template) => template.id === workoutId))
      .filter((workout): workout is WorkoutTemplate => Boolean(workout))
    const editingWorkout = editMode && editingProgramWorkoutId
      ? workouts.find((workout) => workout.id === editingProgramWorkoutId)
      : undefined
    if (editingWorkout) return renderProgramWorkoutEditor(program, editingWorkout)

    const active = program.id === data.activeProgramId
    return (
      <Page title={<span className="program-title"><span>{program.name}</span>{active && <em>Active</em>}</span>} onBack={() => goBack({ name: 'programs' })}>
        {programsLocked && (
          <p className="program-lock" role="status">
            Finish the current workout to make changes.
          </p>
        )}

        <div className="program-workouts">
          {workouts.map((workout) => {
            const count = displayedGroups(workout.groups).length
            return (
              <button className="program-workout-row" key={workout.id} type="button" disabled={programsLocked}
                onClick={() => openProgramWorkoutEditor(workout)}>
                <span className="program-card-main">
                  <strong>{workout.name}</strong>
                  {!workout.needsExerciseName && <small>{count} {count === 1 ? 'exercise' : 'exercises'}</small>}
                </span>
                <span className="program-edit-label">{workout.needsExerciseName ? 'Set up' : 'Edit'}<Icon name="forward" size={18} /></span>
              </button>
            )
          })}
        </div>

        {workouts.length < MAX_PROGRAM_DAYS && (
          <button className="program-new" type="button" disabled={programsLocked} onClick={() => addProgramWorkout(program)}>
            <Icon name="plus" size={18} /> Add workout
          </button>
        )}
        <div className="program-actions">
          <button type="button" disabled={programsLocked}
            onClick={() => setProgramDialog({ mode: 'rename', programId: program.id, name: program.name, error: '' })}>
            Rename program
          </button>
          {!active && (
            <button className="primary-action" type="button" disabled={programsLocked} onClick={() => activateProgram(program)}>
              Use program
            </button>
          )}
        </div>
        {data.programs.length > 1 && (
          <button
            className="program-delete"
            type="button"
            disabled={programsLocked}
            onClick={() => deleteProgram(program)}
          >
            <Icon name="trash" size={18} />
            Delete program
          </button>
        )}
      </Page>
    )
  }

  const openRecoveryCopies = () => {
    setShowOlderCopies(false)
    setRecoveryDialog({ mode: 'list' })
  }

  const createManualRecoveryCopy = async () => {
    setRecoveryError('')
    const result = await storeRecoveryCopy('manual')
    if (result === 'created') {
      setRecoveryMessage('Recovery copy created.')
      void haptics.confirm()
    } else if (result === 'unchanged') {
      setRecoveryMessage('A saved copy already matches.')
    } else {
      void haptics.reject()
    }
  }

  const recoveryCopyIsCurrent = (copy: RecoverySnapshot) => {
    try {
      return recoveryDataHash(dataRef.current).hash === recoveryDataHash(normalizeData(recoveryBackupData(copy))).hash
    } catch {
      return false
    }
  }

  const restoreRecoveryCopy = (copy: RecoverySnapshot) => {
    const source = recoveryBackupData(copy)
    if (!isRecord(source) || !Array.isArray(source.sessions) || !isValidBackup(source) || !isRecoverySnapshot(copy, isValidBackup)) {
      setRecoveryError('This recovery copy is damaged. Nothing was restored.')
      return
    }
    const restored = normalizeData(source)
    if (!isValidBackup(restored) || restored.sessions.length !== source.sessions.length) {
      setRecoveryError('Could not verify every workout. Nothing was restored.')
      return
    }
    if (exceedsBackupLimit(restored)) {
      setRecoveryError('This copy is too large after conversion. Nothing was restored.')
      return
    }
    setRecoveryDialog(null)
    setConfirmDialog({
      title: 'Restore this copy?',
      message: `${formatAbsolute(copy.createdAt)}. Your current data will be saved first.`,
      confirmLabel: 'Restore',
      onCancel: () => setRecoveryDialog({ mode: 'details', id: copy.id }),
      onConfirm: async () => {
        if (!isRecoverySnapshot(copy, isValidBackup) || await storeRecoveryCopy('before-restore') === 'error') {
          setConfirmDialog(null)
          setRecoveryDialog({ mode: 'details', id: copy.id })
          return false
        }
        if (!await commitReplacement(restored, undefined, undefined, true)) return false
        stopRestTimer()
        setRecoveryMessage('Recovery copy restored.')
        setConfirmDialog(null)
      },
    })
  }

  const confirmRecoveryCopyDeletion = (copy: RecoverySnapshot) => {
    const account = cloudUser?.id
    const matched = account && confirmedCopies.get(copy.id) === copy.hash
    const deleteFrom = account && copy.owner === account ? account : undefined
    setRecoveryDialog(null)
    setConfirmDialog({
      title: 'Delete recovery copy?',
      message: deleteFrom
        ? 'This removes it from this device and your account.'
        : matched ? 'This removes it from this device. The matching account copy stays in your account.'
          : 'This removes it from this device.',
      confirmLabel: 'Delete',
      danger: true,
      onCancel: () => setRecoveryDialog({ mode: 'details', id: copy.id }),
      onConfirm: async () => {
        const proof = account && (matched || deleteFrom) && isRecoverySnapshot(copy, isValidBackup)
          ? await removedCopyProof(account, copy, copy.data).catch(() => null) : undefined
        let removed = false
        const deleted = proof !== null && await applyRecoveryStore(current => {
          if (cloudUserRef.current?.id !== account || !current.copies.some(c => c.id === copy.id && c.hash === copy.hash && c.owner === copy.owner)) return current
          const next = deleteRecoverySnapshot(current, copy.id, deleteFrom)
          removed = true
          return proof ? { ...next, removedProofs: { ...current.removedProofs, [copy.id]: proof } } : next
        }, true) && removed
        if (!deleted) {
          setRecoveryError('Recovery copy could not be deleted on this device.')
          setConfirmDialog(null)
          setRecoveryDialog({ mode: 'details', id: copy.id })
          return false
        }
        setRecoveryMessage('Recovery copy deleted.')
        setConfirmDialog(null)
      },
    })
  }

  const backupSize = useMemo(() => screen.name === 'settings'
    ? backupByteLength(JSON.stringify(committed)) : 0, [committed, screen.name])
  const pendingParts = backupParts?.source === committed ? backupParts : null
  const sizeHint = backupSize > MAX_BACKUP_BYTES ? 'Over 10 MB. Save all parts. Each restores separately.'
    : backupSize >= MAX_BACKUP_BYTES * 0.9 ? 'Almost 10 MB. Save a copy now.' : 'Programs and workout history'
  const renderSettings = () => (
    <Page title="Settings" onBack={() => goBack({ name: 'main' })}>
      <div className="set-list">
        <button className="set-row" type="button" onClick={testVibration}>
          <span className="set-main">
            <strong>Test rest alert</strong>
            <small role="status">{vibrationMessage || 'Vibrates for five seconds'}</small>
          </span>
          <Icon name="bell" />
        </button>

        <button
          className="set-row"
          type="button"
          disabled={backupBusy !== null}
          aria-busy={backupBusy === 'export'}
          onClick={() => void exportData()}
        >
          <span className="set-main">
            <strong>{pendingParts ? `Save part ${pendingParts.index + 1} of ${pendingParts.files.length}` : 'Save backup file'}</strong>
            <small className={backupMessage?.target === 'export' && backupMessage.error ? 'set-note-error' : undefined} role="status">
              {backupBusy === 'export'
                ? 'Saving…'
                : backupMessage?.target === 'export'
                  ? backupMessage.text
                  : sizeHint}
            </small>
          </span>
          <Icon name="download" />
        </button>

        <button
          className="set-row"
          type="button"
          disabled={backupBusy !== null}
          aria-busy={backupBusy === 'import'}
          onClick={() => void requestBackupImport()}
        >
          <span className="set-main">
            <strong>Restore from file</strong>
            <small className={backupMessage?.target === 'import' && backupMessage.error ? 'set-note-error' : undefined} role="status">
              {backupBusy === 'import'
                ? 'Opening backup…'
                : backupMessage?.target === 'import'
                  ? backupMessage.text
                  : 'Replace app data'}
            </small>
          </span>
          <Icon name="upload" />
        </button>
        <input
          className="backup-file-input"
          ref={backupInputRef}
          type="file"
          accept="application/json,.json"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => void importData(event)}
        />

        <button className="set-row" type="button" onClick={openRecoveryCopies}>
          <span className="set-main">
            <strong>Recovery copies</strong>
            <small className={recoveryLocalError ? 'set-note-error' : undefined} role="status">
              {recoveryMessage || (recoveryLocalError ? 'Device save paused' : recoveryCountLabel)}
            </small>
          </span>
          <Icon name="history" />
        </button>

        <button className="set-row danger" type="button" onClick={resetData}>
          <span className="set-main">
            <strong>Reset programs and history</strong>
            <small>Restore the starter plan</small>
          </span>
          <Icon name="trash" />
        </button>
      </div>
    </Page>
  )

  const stopRestTimer = () => {
    if (!restRunning && restEndsAtRef.current === null) {
      return
    }
    setRestRunning(false)
    restEndsAtRef.current = null
    setRestEndsAt(null)
    restAlertStartedRef.current = false
    setRestNotificationMessage('')
    restAlarmActionRef.current += 1
    removeStored(REST_TIMER_KEY)
    haptics.cancelTimerAlert()
    // Do not wait behind an unanswered permission prompt to invalidate the request.
    void cancelRestNotification()
  }

  const stopOrphanTimer = useEffectEvent(() => stopRestTimer())
  useEffect(() => {
    if (restRunning && (!restOwner.current || !Object.values(committed.currentSessionByWorkout).includes(restOwner.current))) {
      stopOrphanTimer()
    }
  }, [committed.currentSessionByWorkout, restRunning])

  const requestEndWorkoutEarly = (session: WorkoutSession) => {
    const empty = !hasLoggedResult(session)
    setConfirmDialog({
      title: 'End workout early?',
      message: 'Your workout and elapsed time will be saved.',
      confirmLabel: 'End workout',
      cancelLabel: 'Cancel',
      warning: true,
      onDiscardEmpty: empty ? async () => {
        if (!await removeSavedSession(session.id, true)) return false
        stopRestTimer()
        returnToHome()
        return true
      } : undefined,
      onConfirm: async () => {
        const finishedAt = workoutFinishTime(session.createdAt, Date.now())
        const update = (current: AppData) => ({
          ...current,
          sessions: current.sessions.map((candidate) =>
            candidate.id === session.id
              ? {
                  ...candidate,
                  finishedAt,
                  endedEarly: true as const,
                  workoutSnapshot: snapshotWorkoutForSession(getWorkout(candidate.workoutId), candidate),
                }
              : candidate,
          ),
          currentSessionByWorkout:
            current.currentSessionByWorkout[session.workoutId] === session.id
              ? Object.fromEntries(
                  Object.entries(current.currentSessionByWorkout).filter(([, value]) => value !== session.id),
                ) as Partial<Record<WorkoutId, string>>
              : current.currentSessionByWorkout,
        })
        if (!await commitReplacement(update(committedRef.current))) return false
        stopRestTimer()
        setConfirmDialog(null)
        setHistoryExercise(null)
        setScreenState({ name: 'session', workoutId: session.workoutId, sessionId: session.id, readOnly: true })
        setWorkoutSummaryDialog({ sessionId: session.id, kind: 'ended-early', finishedAt })
      },
    })
  }

  const renderSession = (session: WorkoutSession) => {
    const workout = getSessionWorkout(session)
    const readOnly = screen.name === 'session' && screen.readOnly === true
    // The workout (doing) screen shows collapsed slots (linked pairs merged); edit mode shows every
    // exercise as its own row.
    const slots = readOnly ? historySlots(session) : displayedGroups(workout.groups)
    // Edit mode may collapse to none; normal mode always keeps one shown exercise open. If the stored
    // expanded id is no longer a visible slot (e.g. it was just hidden by a swap), fall back to the
    // first slot.
    const storedExpanded = readOnly ? historyExercise?.groupId : data.expandedBySession[session.id]
    const expandedGroupId = editMode
      ? storedExpanded ?? ''
      : (slots.some(({ group }) => group.id === storedExpanded) ? storedExpanded : '') || slots[0]?.group.id || ''
    const activeGroup = workout.groups.find((group) => group.id === expandedGroupId)
    const activeRest = clampRestValue(activeGroup?.restSeconds ?? DEFAULT_REST_SECONDS)
    const doneCount = countDone(session)
    const sessionStatus = sessionHistoryStatus(session)

    return (
      <main ref={sessionScreen} className={`ws-screen${editMode ? ' editing' : ''}${readOnly ? ' readonly' : ''}`}>
        <header className="ws-header">
          {editMode ? (
            <button className="ws-back" type="button" aria-label="Discard changes" onClick={() => window.history.back()}>
              <Icon name="close" />
            </button>
          ) : (
            <button className="ws-back" type="button" aria-label="Back" onClick={() => goBack({ name: 'main' })}>
              <Icon name="back" />
            </button>
          )}
          <div className="ws-head-title">
            <strong>{workout.name}</strong>
            {editMode ? (
              <span>Editing</span>
            ) : sessionStatus === 'done' ? (
              <span className="complete">Workout complete</span>
            ) : sessionStatus === 'ended-early' ? (
              <span className="ended-early">Ended early</span>
            ) : (
              <span>{`${doneCount}/${slots.length} logged`}</span>
            )}
          </div>
          {!readOnly && <div className="ws-head-actions">
            <button
              className={`ws-back ws-edit-toggle${editMode ? ' saving' : ''}`}
              type="button"
              aria-label={editMode ? 'Save changes' : 'Edit workout'}
              disabled={editingBusy}
              onClick={() => editMode ? void saveProgramWorkoutEditor() : beginDraft()}
            >
              <Icon name={editMode ? 'check' : 'edit'} />
            </button>
          </div>}
          <div className="ws-rail" aria-label={`${doneCount} of ${slots.length} exercises logged`}>
            {slots.map(({ group }) => {
              const groupEntry = session.groupEntries[group.id]
              const result = groupEntry?.entries[group.activeVariantId]?.result
              return <i className={result === 'success' ? 'done' : result === 'failure' ? 'failed' : ''} key={group.id} />
            })}
          </div>
        </header>

          {editMode && editError && <p className="auth-error" role="alert">{editError}</p>}
        <section className="ws-list" aria-label={`${workout.name} exercises`}>
          {editMode ? (
            <ErrorBoundary fallback={<p role="alert">Editor unavailable. Go back to your workout and try again when online.</p>}>
              <WorkoutEditorList
                Icon={Icon}
                onReorder={(activeId, overId) => reorderGroups(workout.id, activeId, overId)}
                items={workout.groups.map((group) => {
                  const partner = group.linkId
                    ? workout.groups.find((other) => other.id !== group.id && other.linkId === group.linkId)
                    : undefined
                  return {
                    id: group.id,
                    checkName: checkNames,
                    variant: { ...soleVariant(group), weight: session.groupEntries[group.id]?.entries[group.activeVariantId]?.weight ?? soleVariant(group).weight },
                    onWeightValidity: (valid: boolean) => weightValidity(group.id, valid),
                    restSeconds: group.restSeconds,
                    hidden: Boolean(group.hidden),
                    linkedPartnerName: partner ? soleVariant(partner).name || 'New exercise' : undefined,
                    isExpanded: expandedGroupId === group.id,
                    canRemove:
                      workout.groups.length > 1 &&
                      displayedGroups(workout.groups.filter((candidate) => candidate.id !== group.id)).length > 0,
                    canLink: !group.linkId && workout.groups.some((other) => other.id !== group.id && !other.linkId),
                    canToggleHidden: Boolean(group.hidden) || Boolean(group.linkId) || slots.length > 1,
                    onToggle: () => toggleExpand(session.id, group.id),
                    onVariant: (patch: Partial<ExerciseVariant>) => editVariant(session.id, group.id, group.activeVariantId, patch),
                    onRest: (value: number) => editGroupRest(group.id, value),
                    onReplace: () => requestReplaceExercise(workout.id, group, session),
                    onRemove: () => removeGroup(workout.id, group.id),
                    onToggleHidden: () => toggleHidden(workout.id, group.id),
                    onLink: () => setLinkDialog({ workoutId: workout.id, groupId: group.id }),
                    onUnlink: () => unlinkExercise(workout.id, group.id),
                  }
                })}
              />
            </ErrorBoundary>
          ) : (
            slots.map(({ group, partner }, index) =>
              renderExerciseRow(workout, session, group, partner, expandedGroupId, index, readOnly),
            )
          )}
          {editMode && (
            <button
              className="ws-add"
              type="button"
              onClick={() => addExercise(workout.id, session.id)}
            >
              <Icon name="plus" size={18} />
              Add exercise
            </button>
          )}
        </section>

        {!readOnly && !editMode && sessionStatus === 'unfinished' && (
          <button
            className="ws-end-workout"
            type="button"
            onClick={() => requestEndWorkoutEarly(session)}
          >
            <Icon name="flag" size={18} />
            End workout early
          </button>
        )}

        {!readOnly && !editMode && renderRestTimer(activeRest)}
      </main>
    )
  }

  const renderExerciseRow = (
    workout: WorkoutTemplate,
    session: WorkoutSession,
    group: ExerciseGroup,
    partner: ExerciseGroup | undefined,
    expandedGroupId: string,
    index: number,
    readOnly: boolean,
  ) => {
    const sessionGroup = ensureSessionGroup(session, group, data)
    const requested = readOnly && historyExercise?.groupId === group.id ? historyExercise.variantId : undefined
    const variant = getVariant(group, requested ?? sessionGroup.activeVariantId)
    const entry = sessionGroup.entries[variant.id] ?? { weight: variant.weight }
    const displaySetup = getExerciseSetup(entry, variant)
    const displaySets = getExerciseSets(entry, variant)
    const displayReps = getExerciseReps(entry, variant)
    const previousStreak = getPreviousResultStreak(data, workout.id, session, group.id, variant.id)
    const previous = previousStreak.result ?? 'missing'
    const guidance = resultGuidance(previousStreak, entry)
    const isExpanded = expandedGroupId === group.id
    const muscle = muscleColor(variant.category)
    const numLabel = String(index + 1).padStart(2, '0')
    // "Increase weight?" confirmation: only when last time was a success and it hasn't been resolved
    // for this session yet. Failed / no-record exercises skip straight to the normal controls.
    const showIncrease = !readOnly && previous === 'success' && !entry.increaseResolved

    return (
      <article
        className={`ws-item${isExpanded ? ' open' : ''}${entry.result ? ' is-done' : ''}`}
        style={muscleColorStyle(variant.category)}
        id={`exercise-${group.id}`}
        key={group.id}
      >
        <button
          className="ws-item-head"
          type="button"
          aria-expanded={isExpanded}
          onClick={() => readOnly ? setHistoryExercise({ groupId: group.id }) : expandExercise(session.id, group.id)}
        >
          <span className="ws-dot" style={{ background: muscle }} aria-hidden="true" />
          <span className="ws-num">{numLabel}</span>
          <span className="ws-name">{variant.name}</span>
          {readOnly && !entry.result ? (
            <span className="ws-meta">Not logged</span>
          ) : isExpanded && !readOnly ? (
            <span className="ws-cat">
              {categoryLabel(variant.category)}
            </span>
          ) : entry.result ? (
            <span className={`ws-chip ${entry.result === 'success' ? 'done' : 'failed'}`}>{resultLabel(entry.result)}</span>
          ) : (
            <span className="ws-meta">{formatTarget(displaySets, displayReps)}</span>
          )}
        </button>

        <div className="ws-item-body" aria-hidden={!isExpanded} inert={!isExpanded}>
          <div className="ws-item-body-inner">
            <div className="ws-item-body-content">
              <div className={displaySetup.length > 18 ? 'ws-facts long-setup' : 'ws-facts'}>
                <div className="ws-fact">
                  <span>Setup</span>
                  <strong>{formatSetup(displaySetup)}</strong>
                </div>
                <div className="ws-fact">
                  <span>Target</span>
                  <strong>{formatTarget(displaySets, displayReps)}</strong>
                </div>
              </div>

              {variant.note && <p className="ws-note">{variant.note}</p>}

              <button
                className={`ws-guide ${guidanceClass(previous)}`}
                type="button"
                aria-label={guidance}
                disabled={readOnly}
                onClick={() =>
                  setPreviousDialog({ workoutId: workout.id, sessionId: session.id, groupId: group.id, variantId: variant.id })
                }
              >
                <WorkoutGuide
                  active={isExpanded && !readOnly}
                  icon={previous === 'success' ? (entry.increaseResolved ? 'check' : 'arrow-up') : previous === 'failure' ? 'repeat' : 'clock'}
                  full={guidance}
                  signed={resultGuidance(previousStreak, entry, true)}
                />
              </button>

              {showIncrease ? (
                <>
                  <div className="ws-step" aria-label={`${variant.name} weight increase`}>
                    <button
                      className="ws-stepbtn"
                      type="button"
                      disabled={readOnly}
                      aria-label="Decrease amount"
                      {...holdStepper.bind(() => adjustIncrease(session.id, group.id, variant.id, -1))}
                    >
                      <Icon name="minus" size={20} />
                    </button>
                    <button
                      className="ws-weight ws-weight-increase"
                      type="button"
                      disabled={readOnly}
                      onClick={() =>
                        setWeightDialog({
                          sessionId: session.id,
                          groupId: group.id,
                          variantId: variant.id,
                          increase: true,
                          perHand: variant.perHand,
                          value: entry.increaseDelta === undefined ? '' : String(entry.increaseDelta),
                        })
                      }
                    >
                      {entry.increaseDelta === undefined ? (
                        <strong className="ws-weight-prompt">
                          Increase
                          <br />
                          weight by?
                        </strong>
                      ) : (
                        <strong>{formatWeight(entry.increaseDelta)}</strong>
                      )}
                    </button>
                    <button
                      className="ws-stepbtn"
                      type="button"
                      disabled={readOnly}
                      aria-label="Increase amount"
                      {...holdStepper.bind(() => adjustIncrease(session.id, group.id, variant.id, 1))}
                    >
                      <Icon name="plus" size={20} />
                    </button>
                  </div>

                  <div className="ws-result" aria-label={`${variant.name} increase`}>
                    <button
                      className="ws-resultbtn done"
                      type="button"
                      disabled={readOnly || (entry.increaseDelta ?? 0) <= 0}
                      onClick={() => acceptIncrease(session.id, group.id, variant.id)}
                    >
                      Apply
                    </button>
                    <button
                      className="ws-resultbtn"
                      type="button"
                      disabled={readOnly}
                      onClick={() => cancelIncrease(session.id, group.id, variant.id)}
                    >
                      Keep weight
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="ws-step" hidden={readOnly && !entry.result} aria-label={`${variant.name} weight`}>
                    <button
                      className="ws-stepbtn"
                      type="button"
                      disabled={readOnly}
                      aria-label="Decrease weight"
                      {...holdStepper.bind(() => adjustWeight(session.id, group.id, variant.id, -1.25))}
                    >
                      <Icon name="minus" size={20} />
                    </button>
                    <button
                      className="ws-weight"
                      type="button"
                      disabled={readOnly}
                      onClick={() =>
                        setWeightDialog({ sessionId: session.id, groupId: group.id, variantId: variant.id, value: String(entry.weight), perHand: variant.perHand })
                      }
                    >
                      <strong>{formatWeight(entry.weight)}</strong>
                      <span>{variant.perHand ? 'per hand' : 'total'}</span>
                    </button>
                    <button
                      className="ws-stepbtn"
                      type="button"
                      disabled={readOnly}
                      aria-label="Increase weight"
                      {...holdStepper.bind(() => adjustWeight(session.id, group.id, variant.id, 1.25))}
                    >
                      <Icon name="plus" size={20} />
                    </button>
                  </div>

                  <div className="ws-result" aria-label={`${variant.name} result`}>
                    <button
                      className={`ws-resultbtn done${entry.result === 'success' ? ' sel' : ''}`}
                      type="button"
                      disabled={readOnly}
                      aria-pressed={entry.result === 'success'}
                      onClick={() => setExerciseResult(session.id, group.id, variant.id, 'success')}
                    >
                      Done
                    </button>
                    <button
                      className={`ws-resultbtn failed${entry.result === 'failure' ? ' sel' : ''}`}
                      type="button"
                      disabled={readOnly}
                      aria-pressed={entry.result === 'failure'}
                      onClick={() => setExerciseResult(session.id, group.id, variant.id, 'failure')}
                    >
                      Failed
                    </button>
                  </div>
                </>
              )}

              {partner && (
                <button
                  className="ws-swap"
                  type="button"
                  disabled={readOnly}
                  onClick={() => swapLinked(session.id, workout.id, group.id, partner.id)}
                >
                  Swap with {soleVariant(partner).name}
                </button>
              )}
            </div>
          </div>
        </div>
      </article>
    )
  }

  const renderRestTimer = (activeRest: number) => (
    <section className={`ws-dock${restRunning ? ' running' : ''}${restPulse ? ' pulse' : ''}`} aria-label="Rest timer">
      {restRunning && restEndsAt !== null ? (
        <>
          <div className="ws-dock-time">
            <span className="ws-dock-left">
              <Icon name="clock" size={18} />
              Rest
            </span>
            <RestCountdown ref={restDisplay} endsAt={restEndsAt} duration={restDuration} />
          </div>
          <button className="ws-dock-cancel ws-dock-extend" type="button" onClick={extendRest}>
            +10s
          </button>
          <button
            className="ws-dock-cancel"
            type="button"
            onClick={stopRestTimer}
          >
            Stop
          </button>
        </>
      ) : (
        <button
          className="ws-dock-start"
          type="button"
          onClick={() => {
            const endsAt = Date.now() + activeRest * 1000
            restEndsAtRef.current = endsAt
            restDurationRef.current = activeRest
            restAlertStartedRef.current = false
            setRestDuration(activeRest)
            setRestEndsAt(endsAt)
            setRestRunning(true)
            restOwner.current = screen.name === 'session' ? screen.sessionId : undefined
            if (!setStored(REST_TIMER_KEY, JSON.stringify({ endsAt, duration: activeRest, sessionId: restOwner.current }))) {
              setStorageError(true)
            }
            void haptics.confirm()
            startRestAlarm(endsAt)
          }}
        >
          <span className="ws-dock-left">
            <Icon name={restPulse ? 'check' : 'clock'} size={18} />
            {restPulse ? 'Rest done' : 'Rest timer'}
          </span>
          <strong>{restPulse ? '' : `Start · ${formatTimer(activeRest)}`}</strong>
        </button>
      )}
      {restNotificationMessage && (
        <small className="ws-dock-note" role="status">
          {restNotificationMessage}
        </small>
      )}
    </section>
  )

  const openSession = (workoutId: WorkoutId, sessionId: string, confirmResume = true,
    focus?: { groupId: string; variantId: string }) => {
    if (!confirmResume) {
      const saved = data.expandedBySession[sessionId]
      setHistoryExercise(focus ?? (saved ? { groupId: saved } : null))
      setEditMode(false)
      navigate({ name: 'session', workoutId, sessionId, readOnly: true })
      return
    }
    setData((current) =>
      // Re-opening the already-current session isn't a data change — keep the object identity so it
      // doesn't count as a meaningful edit for sync.
      current.currentSessionByWorkout[workoutId] === sessionId
        ? current
        : {
            ...current,
            currentSessionByWorkout: {
              ...current.currentSessionByWorkout,
              [workoutId]: sessionId,
            },
          },
    )
    setEditMode(false)
    if (confirmResume) void haptics.confirm()
    navigate({ name: 'session', workoutId, sessionId })
  }

  const startSession = (workoutId: WorkoutId) => {
    if (currentWorkoutSession) {
      openSession(currentWorkoutSession.workoutId, currentWorkoutSession.id)
      return
    }
    if (commitLock.current) return
    const workout = getWorkout(workoutId)
    if (workout.needsExerciseName) {
      navigate({ name: 'program', programId: activeProgram.id })
      openProgramWorkoutEditor(workout)
      return
    }
    const sessionId = createId()
    const session = createSession(workoutId, data, sessionId)
    setData((current) => ({
      ...current,
      sessions: [session, ...current.sessions],
      currentSessionByWorkout: {
        ...current.currentSessionByWorkout,
        [workoutId]: sessionId,
      },
      expandedBySession: {
        ...current.expandedBySession,
        [sessionId]: displayedGroups(getWorkout(workoutId).groups)[0]?.group.id ?? '',
      },
    }))
    setEditMode(false)
    void haptics.confirm()
    navigate({ name: 'session', workoutId, sessionId })
  }

  const removeGroup = (workoutId: WorkoutId, groupId: string) => {
    const workout = data.templates.find((template) => template.id === workoutId)
    if (!workout || workout.groups.length <= 1) {
      return
    }

    setConfirmDialog({
      title: 'Delete exercise?',
      message: 'This removes the exercise and its result from this workout. Earlier workouts stay unchanged.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        weightValidity(groupId, true)
        setEditDirty(true)
        setData((current) => {
          const currentWorkout = current.templates.find((template) => template.id === workoutId)
          const removed = currentWorkout?.groups.find((group) => group.id === groupId)
          if (!removed || !currentWorkout || currentWorkout.groups.length <= 1) {
            return current
          }
          const removedVariantIds = removed.variants.map((variant) => variant.id)
          const nextBaselineResults = { ...current.baselineResults }
          removedVariantIds.forEach((variantId) => delete nextBaselineResults[variantId])
          return {
            ...current,
            templates: current.templates.map((template) =>
              template.id === workoutId
                ? {
                    ...template,
                    groups: template.groups
                      .filter((group) => group.id !== groupId)
                      .map((group) =>
                        removed.linkId && group.linkId === removed.linkId
                          ? { ...group, linkId: undefined, hidden: false }
                          : group,
                      ),
                  }
                : template,
            ),
            sessions: current.sessions.map(session => session.id === current.currentSessionByWorkout[workoutId]
              ? { ...session, groupEntries: removeKey(session.groupEntries, groupId) }
              : session),
            variantPrefs: removeKey(current.variantPrefs, groupId),
            baselineResults: nextBaselineResults,
            expandedBySession: Object.fromEntries(
              Object.entries(current.expandedBySession).map(([sessionId, expanded]) => [
                sessionId,
                expanded === groupId ? '' : expanded,
              ]),
            ),
          }
        })
        setConfirmDialog(null)
      },
    })
  }

  // Add a blank exercise to the routine and expand it inline so it can be filled in on the spot.
  const addExercise = (workoutId: WorkoutId, sessionId?: string) => {
    const variantId = createId()
    const variant = newExercise(variantId)
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) =>
        template.id === workoutId
          ? {
              ...template,
              groups: [
                ...template.groups,
                { id: variantId, activeVariantId: variantId, variants: [variant], restSeconds: current.restSeconds },
              ],
            }
          : template,
      ),
      variantPrefs: { ...current.variantPrefs, [variantId]: variantId },
      baselineResults: { ...current.baselineResults, [variantId]: 'missing' },
      sessions: sessionId ? current.sessions.map(session => session.id !== sessionId ? session : {
        ...session,
        groupEntries: {
          ...session.groupEntries,
          [variantId]: { activeVariantId: variantId, entries: { [variantId]: createSessionEntry(current, workoutId, variant) } },
        },
      }) : current.sessions,
      expandedBySession: sessionId ? { ...current.expandedBySession, [sessionId]: variantId } : current.expandedBySession,
    }))
    if (!sessionId) setPlannerExpandedId(variantId)
    void haptics.selection()
  }

  const requestReplaceExercise = (workoutId: string, group: ExerciseGroup, session?: WorkoutSession) => {
    const logged = session?.groupEntries[group.id]?.entries[group.activeVariantId]?.result
    setConfirmDialog({
      title: 'Replace exercise?',
      message: logged
        ? 'Replacing this exercise clears its result in this workout. Earlier workouts stay unchanged.'
        : 'The new exercise starts its own history. To fix a spelling mistake, just edit the name.',
      confirmLabel: 'Replace',
      warning: true,
      onConfirm: () => {
        const id = createId()
        const variant = newExercise(id)
        weightValidity(group.id, true)
        setEditDirty(true)
        setData(current => ({
          ...current,
          templates: current.templates.map(t => t.id !== workoutId ? t : {
            ...t, groups: t.groups.map(g => g.id !== group.id ? g : { ...g, activeVariantId: id, variants: [variant] }),
          }),
          variantPrefs: { ...current.variantPrefs, [group.id]: id },
          baselineResults: { ...removeKey(current.baselineResults, group.activeVariantId), [id]: 'missing' },
          sessions: session ? current.sessions.map(s => s.id !== session.id ? s : {
            ...s, groupEntries: {
              ...s.groupEntries,
              [group.id]: { activeVariantId: id, entries: { [id]: createSessionEntry(current, workoutId, variant) } },
            },
          }) : current.sessions,
        }))
        setConfirmDialog(null)
      },
    })
  }

  const removeSavedSession = async (sessionId: string, emptyOnly = false) => {
    const base = committedRef.current
    const session = base.sessions.find(item => item.id === sessionId)
    if (!session || (emptyOnly && hasLoggedResult(session))) return false
    if (await storeRecoveryCopy('before-workout-delete', base) === 'error') {
      setConfirmDialog(current => current
        ? { ...current, message: 'Recovery copy could not be saved. Nothing was deleted.' }
        : current)
      return false
    }
    const current = committedRef.current
    const latest = current.sessions.find(item => item.id === sessionId)
    if (latest !== session || !await commitReplacement({
      ...current,
      sessions: current.sessions.filter(item => item.id !== sessionId),
      expandedBySession: removeKey(current.expandedBySession, sessionId),
      scrollBySession: removeKey(current.scrollBySession, sessionId),
      currentSessionByWorkout: Object.fromEntries(
        Object.entries(current.currentSessionByWorkout).filter(([, value]) => value !== sessionId),
      ),
    })) return false
    setConfirmDialog(null)
    return true
  }

  const deleteSession = (sessionId: string) => {
    setConfirmDialog({
      title: 'Delete workout?',
      message: 'This removes it from history. A recovery copy is saved first.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => removeSavedSession(sessionId),
    })
  }

  const expandExercise = (sessionId: string, groupId: string) => {
    setData((current) => ({
      ...current,
      expandedBySession: {
        ...current.expandedBySession,
        [sessionId]: groupId,
      },
    }))
  }

  // Edit mode allows collapsing to none (so the whole list can be seen while reordering).
  const toggleExpand = (sessionId: string, groupId: string) => {
    setData((current) => ({
      ...current,
      expandedBySession: {
        ...current.expandedBySession,
        [sessionId]: current.expandedBySession[sessionId] === groupId ? '' : groupId,
      },
    }))
  }

  // Inline routine edit: update the template variant, and mirror the shared fields into the open
  // session so the current workout reflects the change too. Marks the routine dirty for save/discard.
  const editVariant = (sessionId: string, groupId: string, variantId: string, patch: Partial<ExerciseVariant>) => {
    setEditDirty(true)
    updateTemplateVariant(variantId, patch)
    const entryPatch: Partial<SessionExercise> = {}
    if (patch.setup !== undefined) entryPatch.setup = patch.setup
    if (patch.sets !== undefined) entryPatch.sets = patch.sets
    if (patch.reps !== undefined) entryPatch.reps = patch.reps
    if (patch.weight !== undefined) entryPatch.weight = patch.weight
    if (patch.perHand !== undefined) entryPatch.perHand = patch.perHand
    if (Object.keys(entryPatch).length > 0) {
      updateExerciseEntry(sessionId, groupId, variantId, (entry) => ({ ...entry, ...entryPatch }))
    }
  }

  const editGroupRest = (groupId: string, value: number) => {
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => ({
        ...template,
        groups: template.groups.map((group) =>
          group.id === groupId ? { ...group, restSeconds: clampRestValue(value) } : group,
        ),
      })),
    }))
  }

  // Hide/show an exercise. For a linked pair exactly one member is visible, so toggling one flips its
  // partner the other way; for a standalone exercise it's a plain hide (removed from the workout).
  const toggleHidden = (workoutId: WorkoutId, groupId: string) => {
    const workout = data.templates.find((template) => template.id === workoutId)
    const target = workout?.groups.find((group) => group.id === groupId)
    if (
      !target ||
      (!target.hidden && !target.linkId && workout && displayedGroups(workout.groups).length <= 1)
    ) {
      return
    }
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => {
        if (template.id !== workoutId) {
          return template
        }
        const target = template.groups.find((group) => group.id === groupId)
        if (!target) {
          return template
        }
        const nextHidden = !target.hidden
        return {
          ...template,
          groups: template.groups.map((group) => {
            if (group.id === groupId) {
              return { ...group, hidden: nextHidden }
            }
            // Keep the partner opposite so a pair always has exactly one visible member.
            if (target.linkId && group.linkId === target.linkId) {
              return { ...group, hidden: !nextHidden }
            }
            return group
          }),
        }
      }),
    }))
    void haptics.selection()
  }

  // Link the given exercise to another as a swap pair. The one higher in the list stays visible.
  const linkExercise = (workoutId: WorkoutId, groupId: string, targetId: string) => {
    const workout = data.templates.find((template) => template.id === workoutId)
    if (!workout?.groups.some((group) => group.id === groupId) || !workout.groups.some((group) => group.id === targetId)) {
      return
    }
    setLinkDialog(null)
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => {
        if (template.id !== workoutId) {
          return template
        }
        const linkId = createId()
        const topmostId = firstInWorkout(template, groupId, targetId)?.id
        return {
          ...template,
          groups: template.groups.map((group) =>
            group.id === groupId || group.id === targetId
              ? { ...group, linkId, hidden: group.id !== topmostId }
              : group,
          ),
        }
      }),
    }))
    void haptics.selection()
  }

  // Unlink an exercise from its pair: both become standalone and visible again.
  const unlinkExercise = (workoutId: WorkoutId, groupId: string) => {
    const target = data.templates.find((template) => template.id === workoutId)?.groups.find((group) => group.id === groupId)
    if (!target?.linkId) {
      return
    }
    setEditDirty(true)
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => {
        if (template.id !== workoutId) {
          return template
        }
        const target = template.groups.find((group) => group.id === groupId)
        const linkId = target?.linkId
        if (!linkId) {
          return template
        }
        return {
          ...template,
          groups: template.groups.map((group) =>
            group.linkId === linkId ? { ...group, linkId: undefined, hidden: false } : group,
          ),
        }
      }),
    }))
    void haptics.selection()
  }

  // Swap which member of a linked pair is visible (used on the workout screen). Move the expanded
  // state to the newly-visible partner so the slot the user was on stays open.
  const swapLinked = (sessionId: string, workoutId: WorkoutId, currentId: string, partnerId: string) => {
    const session = data.sessions.find(s => s.id === sessionId)
    if (!session) return
    const currentGroup = session.groupEntries[currentId]
    const logged = currentGroup?.entries[currentGroup.activeVariantId]?.result
    const swap = () => setData((current) => transitionSession({
      ...current,
      sessions: logged ? current.sessions.map(s => s.id !== sessionId ? s :
        updateSessionEntry(s, currentId, currentGroup.activeVariantId, {
          ...getEntry(s, currentId, currentGroup.activeVariantId), result: undefined,
        })) : current.sessions,
      templates: current.templates.map((template) =>
        template.id === workoutId
          ? {
              ...template,
              groups: template.groups.map((group) => {
                if (group.id === currentId) {
                  return { ...group, hidden: true }
                }
                if (group.id === partnerId) {
                  return { ...group, hidden: false }
                }
                return group
              }),
            }
          : template,
      ),
      expandedBySession: { ...current.expandedBySession, [sessionId]: partnerId },
    }, sessionId))
    if (logged) {
      setConfirmDialog({
        title: 'Swap logged exercise?',
        message: 'Swapping will clear this result from this workout. Earlier workouts stay unchanged.',
        cancelLabel: 'Keep result',
        confirmLabel: 'Clear and swap',
        warning: true,
        onConfirm: () => { swap(); setConfirmDialog(null) },
      })
      return
    }
    swap()
    void haptics.selection()
  }

  // Returns whether the weight actually changed, so callers only give haptic feedback for a real
  // step (a − at 0 kg stays silent, matching every other stepper at its bound).
  const adjustWeight = (sessionId: string, groupId: string, variantId: string, delta: number): boolean => {
    const session = dataRef.current.sessions.find((candidate) => candidate.id === sessionId)
    const currentWeight = session ? getEntry(session, groupId, variantId).weight : 0
    if (parseWeight(Math.max(0, currentWeight + delta)) === null || roundWeight(Math.max(0, currentWeight + delta)) === currentWeight) {
      return false
    }
    updateExerciseEntry(sessionId, groupId, variantId, (entry) => ({
      ...entry,
      weight: roundWeight(Math.max(0, entry.weight + delta)),
    }))
    return true
  }

  // "Increase weight by?" stage. The first −/+ tap seeds the amount (0 from −, 1.25 from +); after
  // that it steps by ±1.25 and never goes below 0. Returns whether the amount actually changed, so
  // taps and hold-repeats give the same per-step feedback as the normal weight stepper.
  const adjustIncrease = (sessionId: string, groupId: string, variantId: string, direction: 1 | -1): boolean => {
    const session = dataRef.current.sessions.find((candidate) => candidate.id === sessionId)
    const current = session ? getEntry(session, groupId, variantId).increaseDelta : undefined
    const next = roundWeight(current === undefined ? (direction < 0 ? 0 : 1.25) : Math.max(0, current + direction * 1.25))
    if (next === current || (direction > 0 && (next === 0 || (session && parseWeight(getEntry(session, groupId, variantId).weight + next) === null)))) {
      return false
    }
    updateExerciseEntry(sessionId, groupId, variantId, (entry) => ({ ...entry, increaseDelta: next }))
    return true
  }

  // Accept the increase: add the chosen amount on top of last session's carried weight and return the
  // card to its normal state.
  const acceptIncrease = (sessionId: string, groupId: string, variantId: string) => {
    const source = dataRef.current.sessions.find(s => s.id === sessionId)
    const value = source && getEntry(source, groupId, variantId)
    if (!value?.increaseDelta || value.increaseDelta <= 0) return
    if (parseWeight(value.weight + value.increaseDelta) === null) {
      setWeightDialog({ sessionId, groupId, variantId, value: '', increase: true, perHand: !!value?.perHand, error: 'The total weight is too large.' })
      return
    }
    updateExerciseEntry(sessionId, groupId, variantId, (entry) => ({
      ...entry,
      weight: roundWeight(entry.weight + (entry.increaseDelta ?? 0)),
      increaseBase: entry.weight,
      increaseDelta: undefined,
      increaseResolved: true,
    }))
    void haptics.confirm()
  }

  // Cancel: ignore any entered amount and keep the carried weight, but still mark the stage resolved
  // so the normal controls appear. Same feedback tier as Accept — it's the same decision pair.
  const cancelIncrease = (sessionId: string, groupId: string, variantId: string) => {
    updateExerciseEntry(sessionId, groupId, variantId, (entry) => ({
      ...entry,
      increaseBase: entry.weight,
      increaseDelta: undefined,
      increaseResolved: true,
    }))
    void haptics.confirm()
  }

  const setExerciseResult = (sessionId: string, groupId: string, variantId: string, status: ResultStatus) => {
    const existingSession = dataRef.current.sessions.find((candidate) => candidate.id === sessionId)
    const existingEntry = existingSession ? getEntry(existingSession, groupId, variantId) : undefined
    const previewSession =
      existingSession && existingEntry
        ? updateSessionEntry(existingSession, groupId, variantId, {
            ...existingEntry,
            result: toggleResult(existingEntry.result, status),
          })
        : undefined
    const completedNow =
      existingSession !== undefined &&
      previewSession !== undefined &&
      !isSessionFinished(existingSession) &&
      isSessionFinished(previewSession)
    const completionAt = existingSession?.finishedAt ?? Date.now()

    if (!previewSession) return
    setData(current => {
      const logged = getEntry(previewSession, groupId, variantId).result
      // Only a recorded attempt on this variant spends its planned weight.
      const templates = logged ? current.templates.map(template => {
        if (template.id !== previewSession.workoutId) return template
        const group = template.groups.find(g => g.id === groupId)
        if (!group?.variants.some(v => v.id === variantId && v.plannedWeight !== undefined)) return template
        const variants = group.variants.map(v => {
          if (v.id !== variantId) return v
          const { plannedWeight: _planned, ...variant } = v
          return variant
        })
        return { ...template, groups: template.groups.map(g => g === group ? { ...g, variants } : g) }
      }) : current.templates
      const updated = transitionSession({
        ...current, templates, sessions: current.sessions.map(session => session.id === sessionId ? previewSession : session),
      }, sessionId, completionAt)
      const next = logged ? getNextPendingGroupId(previewSession, groupId) ?? groupId : groupId
      return { ...updated, expandedBySession: { ...current.expandedBySession, [sessionId]: next } }
    })
    if (completedNow) {
      stopRestTimer()
      setWorkoutSummaryDialog({ sessionId, kind: 'complete', finishedAt: completionAt })
    }
    void haptics.confirm()
  }

  const updateExerciseEntry = (
    sessionId: string,
    groupId: string,
    variantId: string,
    updater: (entry: SessionExercise) => SessionExercise,
  ) => {
    setData((current) => ({
      ...current,
      sessions: current.sessions.map((session) => {
        if (session.id !== sessionId) return session
        const entry = getEntry(session, groupId, variantId)
        const next = updater(entry)
        if (next.weight !== entry.weight && next.increaseBase === undefined && session.finishedAt === undefined &&
          getPreviousResultStreak(current, session.workoutId, session, groupId, variantId).result === 'failure') {
          return updateSessionEntry(session, groupId, variantId, { ...next, increaseBase: entry.weight })
        }
        return updateSessionEntry(session, groupId, variantId, next)
      }),
    }))
  }

  const updateTemplateVariant = (variantId: string, patch: Partial<ExerciseVariant>) => {
    setData((current) => ({
      ...current,
      templates: current.templates.map((template) => ({
        ...template,
        groups: template.groups.map((group) => ({
          ...group,
          variants: group.variants.map((variant) => (variant.id === variantId ? { ...variant, ...patch } : variant)),
        })),
      })),
    }))
  }

  const saveManualWeight = () => {
    if (!weightDialog) {
      return
    }

    const parsed = parseWeight(weightDialog.value)
    if (parsed === null) {
      setWeightDialog({ ...weightDialog, error: 'Enter a weight of 0 kg or more.' })
      void haptics.reject()
      return
    }

    const nextWeight = roundWeight(parsed)
    const session = data.sessions.find((candidate) => candidate.id === weightDialog.sessionId)
    const currentEntry = session
      ? getEntry(session, weightDialog.groupId, weightDialog.variantId)
      : undefined
    if (weightDialog.increase && currentEntry && parseWeight(currentEntry.weight + nextWeight) === null) {
      setWeightDialog({ ...weightDialog, error: 'The total weight is too large.' })
      return
    }
    const unchanged = weightDialog.increase
      ? currentEntry?.increaseDelta === nextWeight
      : currentEntry?.weight === nextWeight
    if (!unchanged) {
      updateExerciseEntry(weightDialog.sessionId, weightDialog.groupId, weightDialog.variantId, (entry) =>
        weightDialog.increase
          ? { ...entry, increaseDelta: nextWeight }
          : { ...entry, weight: nextWeight },
      )
    }
    setWeightDialog(null)
    if (!unchanged) {
      void haptics.confirm()
    }
  }

  const setPreviousResult = async (status: PreviousResult, confirmed = false): Promise<boolean | void> => {
    if (!previousDialog) {
      return
    }

    const currentSession = data.sessions.find((candidate) => candidate.id === previousDialog.sessionId)
    if (!currentSession) {
      setPreviousDialog(null)
      return
    }
    const currentTarget = findPreviousTarget(
      data,
      previousDialog.workoutId,
      currentSession,
      previousDialog.groupId,
      previousDialog.variantId,
    )
    const currentResult = currentTarget.sessionId
      ? data.sessions.find((candidate) => candidate.id === currentTarget.sessionId)
          ?.groupEntries[previousDialog.groupId]?.entries[previousDialog.variantId]?.result ?? 'missing'
      : data.baselineResults[previousDialog.variantId] ?? 'missing'
    const currentEntry = currentSession.groupEntries[previousDialog.groupId]?.entries[previousDialog.variantId]
    const reopensIncrease = status === 'success' && Boolean(currentEntry?.increaseResolved || currentEntry?.increaseDelta !== undefined)
    if (currentResult === status && !reopensIncrease) { setPreviousDialog(null); return }
    const previous = data.sessions.find(s => s.id === currentTarget.sessionId)
    if (previous && currentResult !== status) {
      if (status === 'missing' && !confirmed) {
        setPreviousDialog(null)
        setConfirmDialog({
          title: 'Clear the previous result?',
          message: formatAbsolute(previous.createdAt) + ' · This removes one result from Progress. The recorded time stays.',
          confirmLabel: 'Clear result', warning: true, onConfirm: () => setPreviousResult(status, true),
        })
        return
      }
      if (await storeRecoveryCopy('before-workout-edit', data) === 'error') {
        setEditError('Could not save the previous workout. Nothing changed.')
        setConfirmDialog(current => current ? { ...current, message: 'Safety copy failed. Nothing changed.' } : current)
        return false
      }
    }
    const update = (current: AppData) => {
      const session = current.sessions.find((candidate) => candidate.id === previousDialog.sessionId)
      if (!session) {
        return current
      }

      const target = findPreviousTarget(current, previousDialog.workoutId, session, previousDialog.groupId, previousDialog.variantId)

      // Re-choosing the previous result reopens the "Increase weight?" stage on the current card, so
      // toggling it away from and back to "done" lets the user increase again (stacking on top of any
      // increase they already applied). Only clears the increase flags; the weight is preserved.
      const reopenIncrease = (candidate: WorkoutSession): WorkoutSession => {
        if (candidate.id !== previousDialog.sessionId) {
          return candidate
        }
        const existing = candidate.groupEntries[previousDialog.groupId]?.entries[previousDialog.variantId]
        if (!existing) {
          return candidate
        }
        return updateSessionEntry(candidate, previousDialog.groupId, previousDialog.variantId, {
          ...existing,
          increaseResolved: false,
          increaseBase: undefined,
          increaseDelta: undefined,
        })
      }

      let sessions = current.sessions
      if (target.sessionId) {
        sessions = sessions.map((candidate) => {
          if (candidate.id !== target.sessionId) {
            return candidate
          }
          const updated = updateSessionEntry(candidate, previousDialog.groupId, previousDialog.variantId, {
            ...getEntry(candidate, previousDialog.groupId, previousDialog.variantId),
            result: status === 'missing' ? undefined : status,
          })
          if (isSessionFinished(updated)) {
            return { ...updated, endedEarly: undefined }
          }
          return updated
        })
      }
      sessions = sessions.map(reopenIncrease)

      return {
        ...current,
        sessions,
        baselineResults: target.sessionId
          ? current.baselineResults
          : { ...current.baselineResults, [previousDialog.variantId]: status },
      }
    }
    if (previous) {
      if (!await commitReplacement(update(data), undefined, () => committedRef.current === data)) return false
    } else setData(update)
    setPreviousDialog(null)
    if (confirmed) setConfirmDialog(null)
    else void haptics.confirm()
    return true
  }

  const exportData = async (sourceData: unknown = dataRef.current) => {
    if (backupBusy !== null) return
    setBackupBusy('export')
    setBackupMessage(null)
    if (recoveryDialog) setRecoveryError('')
    try {
      let parts = pendingParts?.source === sourceData ? pendingParts : null
      let contents = parts ? parts.files[parts.index] : JSON.stringify(sourceData)
      let filename = backupFilename()
      if (!parts && backupByteLength(contents) > MAX_BACKUP_BYTES) {
        if (sourceData !== committed || !isValidBackup(committed)) throw new BackupExportError('Backup is too large to save.')
        const files = splitBackupFiles(committed)
        for (const file of files) {
          const part = JSON.parse(file)
          if (!isValidBackup(part) || exceedsBackupLimit(normalizeData(part))) {
            throw new BackupExportError('Could not verify the backup parts. Your data is unchanged.')
          }
        }
        parts = { source: committed, files, index: 0, filename }
        setBackupParts(parts)
      }
      if (parts) {
        contents = parts.files[parts.index]
        filename = parts.filename.replace('.json', `-part-${parts.index + 1}-of-${parts.files.length}.json`)
      }
      const result = await saveBackupFile(contents, filename)
      if (result.cancelled) return
      if (!result.saved) throw new Error('Backup was not saved')
      void haptics.confirm()
      if (parts) {
        const index = parts.index + 1
        setBackupParts(index < parts.files.length ? { ...parts, index } : null)
      }
      const text = result.delivery === 'download'
        ? 'Backup download started.' : result.delivery === 'share' ? 'Backup shared.'
          : result.bytes !== undefined ? 'Backup saved and verified.' : 'Backup saved.'
      setBackupMessage({ target: 'export', text: parts ? `Part ${parts.index + 1} of ${parts.files.length}. ${text}` : text })
      if (recoveryDialog) setRecoveryMessage(text)
    } catch (error) {
      void haptics.reject()
      const text = error instanceof BackupExportError ? error.message : 'Could not save the backup.'
      setBackupMessage({ target: 'export', text, error: true })
      if (recoveryDialog) setRecoveryError(text)
    } finally {
      setBackupBusy(null)
    }
  }

  const prepareBackupImport = (contents: string) => {
    if (backupByteLength(contents) > MAX_BACKUP_BYTES) {
      void haptics.reject()
      setBackupMessage({ target: 'import', text: 'Backup file is too large.', error: true })
      return
    }
    try {
      const parsed: unknown = JSON.parse(normalizeBackupContents(contents))
      if (!isRecord(parsed) || !Array.isArray(parsed.sessions) || !isValidBackup(parsed)) {
        throw new Error('Invalid Fitness Hub backup')
      }
      const imported = normalizeData(parsed)
      if (!isValidBackup(imported) || imported.sessions.length !== parsed.sessions.length) {
        throw new Error('Invalid Fitness Hub backup')
      }
      if (exceedsBackupLimit(imported)) {
        void haptics.reject()
        setBackupMessage({ target: 'import', text: 'Backup is too large after conversion. Nothing was imported.', error: true })
        return
      }

      setConfirmDialog({
        title: 'Import this backup?',
        message: parsed.partialHistory === true
          ? 'This file contains only part of your history. Importing replaces all workouts. Parts do not merge. A protected copy is saved first.'
          : 'This replaces your workouts and history. A protected copy is saved first.',
        confirmLabel: 'Import',
        warning: true,
        onConfirm: async () => {
          if (await storeRecoveryCopy('before-import') === 'error') {
            setBackupMessage({ target: 'import', text: 'Recovery copy failed. Nothing was imported.', error: true })
            setConfirmDialog((current) => current
              ? { ...current, message: 'A recovery copy could not be saved. Nothing was imported.' }
              : current)
            return false
          }
          if (!await commitReplacement(imported, undefined, undefined, true)) return false
          stopRestTimer()
          setBackupMessage({ target: 'import', text: 'Backup imported.' })
          setConfirmDialog(null)
        },
      })
    } catch {
      void haptics.reject()
      setBackupMessage({ target: 'import', text: 'This is not a valid Fitness Hub backup.', error: true })
    }
  }

  useEffect(() => {
    if (backupParts && (screen.name !== 'settings' || backupParts.source !== committed)) setBackupParts(null)
  }, [screen.name, backupParts, committed])

  useEffect(() => {
    if (screen.name === 'settings' || backupBusy !== 'import') return
    backupRequest.current++
    cancelBackupRead()
    setBackupBusy(null)
  }, [screen.name, backupBusy])

  const restoredBackup = useEffectEvent((method: string, success: boolean, result?: BackupFileResult) => {
    if (result?.cancelled || (method !== 'open' && method !== 'save')) return
    if (screen.name === 'main') navigate({ name: 'settings' })
    if (method === 'open') {
      if (success && typeof result?.contents === 'string' && !draftRef.current && !dialogOpenRef.current) {
        prepareBackupImport(result.contents)
      } else {
        setBackupMessage({ target: 'import', text: 'Could not open that file. Pick the backup again.', error: true })
      }
    } else {
      const verified = success && result?.saved && result.bytes && result.bytes > 0
      setBackupMessage({ target: 'export', text: verified ? 'Backup saved and verified.' :
        'Could not verify the file. Export again to Downloads.', error: !verified })
    }
  })
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let active = true
    let consumed = false
    // Android can replace the whole WebView while its document picker is in front.
    const listener = Promise.resolve().then(() => active ? CapacitorApp.addListener('appRestoredResult', event => {
      if (!active || consumed || event.pluginId !== 'BackupFiles') return
      consumed = true
      restoredBackup(event.methodName, event.success, event.data as BackupFileResult | undefined)
    }) : undefined).catch(() => undefined)
    return () => { active = false; void listener.then(handle => handle?.remove()) }
  }, [])

  const requestBackupImport = async () => {
    if (backupBusy !== null) return
    setBackupMessage(null)
    if (!hasNativeBackupFiles()) {
      backupInputRef.current?.click()
      return
    }

    const request = ++backupRequest.current
    setBackupBusy('import')
    try {
      const result = await openNativeBackupFile()
      if (request !== backupRequest.current || result.cancelled) return
      if (typeof result.contents !== 'string') throw new Error('Backup contents are missing')
      prepareBackupImport(result.contents)
    } catch {
      if (request !== backupRequest.current) return
      void haptics.reject()
      setBackupMessage({ target: 'import', text: 'Could not open the backup file.', error: true })
    } finally {
      if (request === backupRequest.current) setBackupBusy(null)
    }
  }

  const importData = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) {
      return
    }
    const request = ++backupRequest.current
    setBackupBusy('import')
    setBackupMessage(null)
    if (file.size > MAX_BACKUP_BYTES) {
      void haptics.reject()
      setBackupMessage({ target: 'import', text: 'Backup file is too large.', error: true })
      setBackupBusy(null)
      return
    }

    try {
      const contents = await file.text()
      if (request === backupRequest.current) prepareBackupImport(contents)
    } catch {
      if (request !== backupRequest.current) return
      void haptics.reject()
      setBackupMessage({ target: 'import', text: 'Could not read the backup file.', error: true })
    } finally {
      if (request === backupRequest.current) setBackupBusy(null)
    }
  }

  const resetData = () => {
    setConfirmDialog({
      title: 'Reset programs and history?',
      message: 'This deletes your programs and workout history and restores the starter plan. A protected copy is saved first.',
      confirmLabel: 'Reset',
      danger: true,
      onConfirm: async () => {
        if (await storeRecoveryCopy('before-reset') === 'error') {
          setConfirmDialog((current) => current
            ? { ...current, message: 'Recovery copy could not be saved. Nothing was reset.' }
            : current)
          return false
        }
        if (!await commitReplacement(buildInitialData(), undefined, undefined, true, true)) return false
        stopRestTimer()
        setConfirmDialog(null)
      },
    })
  }

  const testVibration = () => {
    void haptics.timerFinished(true).then((performed) => {
      setVibrationMessage(performed ? 'Alert started.' : 'Vibration is off or unavailable.')
    })
  }

  const returnToHome = () => {
    setWorkoutSummaryDialog(null)
    setScreenStack([])
    setScreenState({ name: 'main' })
    window.scrollTo({ top: 0 })
  }

  const confirmAction = async (action: () => boolean | void | Promise<boolean | void>) => {
    if (confirmBusyRef.current) return
    confirmBusyRef.current = true
    setConfirmBusy(true)
    try {
      const confirmed = await action()
      void (confirmed === false ? haptics.reject() : haptics.confirm())
    } finally {
      confirmBusyRef.current = false
      setConfirmBusy(false)
    }
  }

  const previousResultInfo = previousDialog && previousResultLabel(data, previousDialog)

  const renderScreen = () => {
    if (screen.name === 'global-history') {
      return renderHistory(sortedSessions, () => goBack({ name: 'main' }))
    }

    if (screen.name === 'progress-analysis') {
      return (
        <Page
          title={screen.exercise ? <span className="progress-title">{screen.exercise.name}</span> : 'Progress'}
          backLabel={screen.exercise ? 'Back to Progress' : 'Back to Home'}
          onBack={() => goBack(screen.exercise ? { name: 'progress-analysis' } : { name: 'main' })}
        >
          <ErrorBoundary fallback={<button type="button" onClick={() => window.history.back()}>Analysis unavailable. Go back</button>}>
            <ProgressAnalysisScreen
              templates={data.templates}
              sessions={data.sessions}
              completedSessionIds={completedSessionIds}
              programs={data.programs}
              activeProgramId={data.activeProgramId}
              dialog={progressDialog}
              onDialogChange={setProgressDialog}
              exerciseId={screen.exercise?.id}
              onOpenExercise={(id, name) => navigate({ name: 'progress-analysis', exercise: { id, name } })}
              onOpenWorkout={({ sessionId, groupId, variantId }) => {
                const session = data.sessions.find((item) => item.id === sessionId)
                if (session) openSession(session.workoutId, session.id, false, { groupId, variantId })
              }}
              onBackToWorkout={() => goBack({ name: 'main' })}
            />
          </ErrorBoundary>
        </Page>
      )
    }

    if (screen.name === 'programs') {
      return renderPrograms()
    }

    if (screen.name === 'program') {
      return renderProgram(screen.programId)
    }

    if (screen.name === 'settings') {
      return renderSettings()
    }

  if (screen.name === 'session') {
    const currentSession = data.sessions.find((session) => session.id === screen.sessionId)
    return (
      <>
        {currentSession ? (
          renderSession(currentSession)
        ) : (
          <Page title="Workout unavailable" onBack={() => goBack({ name: 'main' })}>
            <EmptyState text="This workout was deleted or replaced." />
          </Page>
        )}
        {weightDialog && (
          <Dialog title={weightDialog.increase ? 'Increase weight by' : 'Edit weight'}>
            <label className="ex-field">
              <span>{weightDialog.increase ? 'Increase (kg)' : 'Weight (kg)'}{weightDialog.perHand ? ' per hand' : ' total'}</span>
              <input
                className="number-input"
                inputMode="decimal"
                type="number"
                min="0"
                step="any"
                aria-invalid={Boolean(weightDialog.error)}
                aria-describedby={weightDialog.error ? 'weight-error' : undefined}
                value={weightDialog.value}
                onChange={(event) => setWeightDialog({ ...weightDialog, value: event.target.value, error: '' })}
              />
            </label>
            {weightDialog.error && <p className="auth-error" id="weight-error" role="alert">{weightDialog.error}</p>}
            <div className="dialog-actions">
              <button type="button" onClick={() => setWeightDialog(null)}>
                Cancel
              </button>
              <button className="primary-action" type="button" onClick={saveManualWeight}>
                Save
              </button>
            </div>
          </Dialog>
        )}
        {previousDialog && (
          <Dialog title="Last attempt">
            {previousResultInfo}
            {editError && <p className="auth-error" role="alert">{editError}</p>}
            <div className="choice-list">
              <button className="choice done" type="button" onClick={() => setPreviousResult('success')}>
                <Icon name="arrow-up" size={18} />
                <span>Done — increase today</span>
              </button>
              <button className="choice failed" type="button" onClick={() => setPreviousResult('failure')}>
                <Icon name="repeat" size={18} />
                <span>Failed — repeat today</span>
              </button>
              <button className="choice" type="button" onClick={() => setPreviousResult('missing')}>
                <Icon name="clock" size={18} />
                <span>{previousResultInfo ? 'Clear last result' : 'No attempt'}</span>
              </button>
            </div>
            <button className="choice-cancel" type="button" onClick={() => setPreviousDialog(null)}>
              Cancel
            </button>
          </Dialog>
        )}
        {renderAlternativePicker()}
      </>
    )
  }

    return renderMain()
  }

  return (
    <>
      {storageError && (
        <div className="storage-warning" role="alert">
          <span>{staleWorkoutTab() ? 'Another tab saved newer changes. Export any unsaved work before reopening.' :
            !workoutDataLoadedSafely() ? 'Some saved data could not be read. Sync is paused. Export what is readable or restore a backup.' :
            'This device could not save. Free some space and retry.'}</span>
          <div className="dialog-actions">
            {workoutDataLoadedSafely() && <button type="button" onClick={retryLocalSave}>{staleWorkoutTab() ? 'Reopen' : 'Retry'}</button>}
            <button type="button" onClick={() => void exportData()}>Save backup file</button>
          </div>
          {backupMessage?.target === 'export' && <span>{backupMessage.text}</span>}
        </div>
      )}
      {renderScreen()}
      {programDialog && (
        <Dialog title={programDialog.mode === 'create' ? 'New program' : 'Rename program'}>
          <label className="ex-field">
            <span>Name</span>
            <input
              className="number-input text-input"
              type="text"
              maxLength={80}
              value={programDialog.name}
              onChange={(event) => setProgramDialog({ ...programDialog, name: event.target.value, error: '' })}
            />
          </label>
          {programDialog.mode === 'create' && (
            <div className="ex-field">
              <span>Days</span>
              <div className="ex-segment program-day-count" role="group" aria-label="Program days">
                {Array.from({ length: MAX_PROGRAM_DAYS }, (_, index) => index + 1).map((days) => (
                  <button
                    className={programDialog.days === days ? 'sel' : undefined}
                    type="button"
                    key={days}
                    aria-pressed={programDialog.days === days}
                    onClick={() => {
                      if (programDialog.days === days) return
                      setProgramDialog({ ...programDialog, days, error: '' })
                      void haptics.selection()
                    }}
                  >
                    {days}
                  </button>
                ))}
              </div>
            </div>
          )}
          {programDialog.error && <p className="auth-error" role="alert">{programDialog.error}</p>}
          <div className="dialog-actions">
            <button type="button" onClick={() => setProgramDialog(null)}>Cancel</button>
            <button className="primary-action" type="button" onClick={submitProgramDialog}>
              {programDialog.mode === 'create' ? 'Create' : 'Save'}
            </button>
          </div>
        </Dialog>
      )}
      {recoveryDialog &&
        (() => {
          const copies = recoveryStore.copies
          const onlyProtectedHere = (copy: RecoverySnapshot) => !copy.owner && isProtectedRecoveryCopy(copy) &&
            confirmedCopies.get(copy.id) === copy.hash && !protectedInAccount.has(copy.id)
          const locationLabel = (copy: RecoverySnapshot) => {
            if (!cloudUser) return 'On this device'
            if (confirmedCopies.get(copy.id) === copy.hash) return 'In account'
            return copy.owner ? 'Pending sync' : 'Device only'
          }
          if (recoveryDialog.mode === 'list') {
            const statusClass = cloudUser ? recoverySyncStatus : 'device-only'
            const statusLabel = statusClass === 'error' ? 'Cloud sync paused'
              : statusClass === 'syncing' ? 'Syncing copies…'
                : statusClass === 'synced' ? 'Cloud synced'
                  : copies.length ? 'Saved on this device' : 'No copies yet'
            const usage = recoveryStorageUsage()
            const protectedCount = copies.filter(isProtectedRecoveryCopy).length
            const olderCount = copies.length - RECENT_RECOVERY_COUNT
            const minutes = new Set<number>()
            const repeated = new Set<number>()
            for (const copy of copies) {
              const minute = Math.floor(copy.createdAt / 60000)
              if (minutes.has(minute)) repeated.add(minute)
              minutes.add(minute)
            }
            const renderCopy = (copy: RecoverySnapshot) => (
              <button
                className="choice recovery-choice"
                type="button"
                key={copy.id}
                onClick={() => setRecoveryDialog({ mode: 'details', id: copy.id })}
              >
                <span className="recovery-choice-main">
                  <strong>{recoveryReasonLabel(copy.reason)}</strong>
                  <span className="recovery-choice-meta">
                    <small>{formatAbsolute(copy.createdAt, repeated.has(Math.floor(copy.createdAt / 60000)))}</small>
                  </span>
                  <span className="recovery-choice-flags">
                    <small>{locationLabel(copy)}</small>
                    {isProtectedRecoveryCopy(copy) ? <em>{onlyProtectedHere(copy) ? 'Protected here' : 'Protected'}</em> : <small>Replaced automatically</small>}
                  </span>
                </span>
                <Icon name="forward" size={18} />
              </button>
            )
            return (
              <Dialog title="Recovery copies">
                <p className="dialog-help">Device and account each keep up to 20 copies or 20 MB. Protected copies are extra and stay until deleted.</p>
                <div className="account-status recovery-status">
                  <span className={`sync-status ${statusClass}`} aria-live="polite">
                    <i aria-hidden="true" />
                    {statusLabel}
                  </span>
                  <small>{copies.length - protectedCount} rotating · {protectedCount} protected · {formatRecoveryBytes(usage.bytes)} on device</small>
                  {!cloudUser && <small>Sign in to sync across devices.</small>}
                  {statusClass === 'synced' && copies.some(c => locationLabel(c) === 'Device only') &&
                    <small>Device-only copies stay on this phone.</small>}
                  {statusClass === 'error' && <small>New copies stay on this device until sync resumes.</small>}
                  {usage.damaged > 0 && <span className="cloud-error" role="alert">
                    {usage.damaged} unreadable {usage.damaged === 1 ? 'copy' : 'copies'} kept separately on this device.
                  </span>}
                  {recoveryLocalError && (
                    <span className="cloud-error" role="alert">{recoveryStorageUsage().issue === 'full'
                      ? 'Recovery storage is full. Export important copies, then delete copies you no longer need.'
                      : 'Recovery storage is unavailable. Close other app tabs and reopen the app. Existing copies have been kept.'}</span>
                  )}
                  {recoveryIssues.length > 0 && statusClass === 'error' ? (
                    <details className="recovery-issues">
                      <summary tabIndex={0}>{recoveryIssues.length} account {recoveryIssues.length === 1 ? 'copy needs' : 'copies need'} verification</summary>
                      {recoveryIssues.map(({ copy, problem }) => (
                        <small key={copy.id}>
                          {Number.isFinite(new Date(copy.createdAt).getTime()) ? formatAbsolute(copy.createdAt, true) : 'Unknown date'} · {
                            problem === 'missing' ? 'Copy unavailable' : problem === 'changed' ? 'Changed during sync'
                              : problem === 'conflict' ? 'Device and account differ' : 'Contents could not be verified'}
                        </small>
                      ))}
                      <small>Account copies were left unchanged.</small>
                    </details>
                  ) : retryAt && statusClass === 'error' && !recoveryLocalError ? (
                    <RetryNotice at={retryAt} />
                  ) : recoveryError && !recoveryLocalError && (
                    <span className="cloud-error" role="alert">{recoveryError}</span>
                  )}
                  {statusClass === 'error' && !retryAt && (
                    <button className="choice" type="button" onClick={() => void syncRecoveryCopies()}>Retry sync</button>
                  )}
                </div>
                {recoveryMessage && <p className="dialog-help recovery-message" role="status">{recoveryMessage}</p>}
                <div className="choice-list">
                  <button className="choice recovery-create" type="button" onClick={createManualRecoveryCopy}>
                    <Icon name="plus" size={18} />
                    <span>Create copy now</span>
                  </button>
                  {copies.slice(0, RECENT_RECOVERY_COUNT).map(renderCopy)}
                  {olderCount > 0 && (
                    <button type="button" className="choice" aria-expanded={showOlderCopies}
                      onClick={() => setShowOlderCopies(expanded => !expanded)}>
                      {showOlderCopies ? 'Hide older copies' : `Older copies (${olderCount})`}
                    </button>
                  )}
                  {showOlderCopies && copies.slice(RECENT_RECOVERY_COUNT).map(renderCopy)}
                </div>
                {recoveryStore.copies.length === 0 && (
                  <p className="dialog-help recovery-empty">No recovery copies yet.</p>
                )}
                <button className="choice-cancel" type="button" onClick={() => setRecoveryDialog(null)}>
                  Close
                </button>
              </Dialog>
            )
          }

          const copy = recoveryStore.copies.find((candidate) => candidate.id === recoveryDialog.id)
          if (!copy) {
            return (
              <Dialog title="Recovery copy">
                <p className="dialog-help">This copy is no longer available.</p>
                <button className="choice-cancel" type="button" onClick={() => setRecoveryDialog({ mode: 'list' })}>
                  Back
                </button>
              </Dialog>
            )
          }

          const copyData = normalizeData(recoveryBackupData(copy))
          const historyCount = copyData.sessions.length
          const programCount = copyData.programs.length
          const alreadyCurrent = recoveryCopyIsCurrent(copy)
          return (
            <Dialog title="Recovery copy">
              <div className="recovery-detail">
                <strong>{recoveryReasonLabel(copy.reason)}</strong>
                <span>{formatAbsolute(copy.createdAt, true)} · {locationLabel(copy)}</span>
                <small>
                  {onlyProtectedHere(copy) ? 'Protected on this device. The account copy rotates automatically.'
                    : isProtectedRecoveryCopy(copy) ? 'Protected until deleted' : 'Replaced automatically'}
                </small>
                <small>
                  {programCount} {programCount === 1 ? 'program' : 'programs'} · {historyCount}{' '}
                  {historyCount === 1 ? 'workout' : 'workouts'}
                </small>
              </div>
              <p className="dialog-help">Current data is saved before restoring.</p>
              {!copy.owner && cloudUser && syncReadyRef.current && (confirmedCopies.get(copy.id) !== copy.hash || onlyProtectedHere(copy)) && (
                <button className="choice" type="button" onClick={async () => {
                  const account = cloudUser.id
                  const owned = { ...createRecoverySnapshot(recoveryBackupData(copy), copy.reason, {
                    id: createId(), now: Date.now(), retention: 'protected',
                  }), owner: account }
                  const saved = await applyRecoveryStore(current => cloudUserRef.current?.id === account
                    ? addRecoverySnapshot(current, owned).store : current, true)
                  setRecoveryMessage(saved ? 'Copy added to account backups on this device.' : 'Could not save an account copy.')
                }}>Copy to {cloudUser.email}</button>
              )}
              {!isProtectedRecoveryCopy(copy) && (
                <button className="choice" type="button" onClick={async () => {
                  const saved = await applyRecoveryStore(current => ({
                    ...current,
                    copies: current.copies.map(candidate => candidate.id === copy.id ? { ...candidate, retention: 'protected' } : candidate),
                  }), true)
                  if (saved && recoveryStoreRef.current.copies.some(c => c.id === copy.id && isProtectedRecoveryCopy(c))) setRecoveryMessage('Copy protected until deleted.')
                  else setRecoveryError('Could not protect this copy. Reopen the list and retry.')
                  void (saved ? haptics.confirm() : haptics.reject())
                }}>
                  <Icon name="plus" size={18} /><span>Keep this copy</span>
                </button>
              )}
              <button className="choice" type="button" disabled={backupBusy !== null} onClick={() => void exportData(recoveryBackupData(copy))}>
                <Icon name="download" size={18} /><span>Export this copy</span>
              </button>
              {recoveryMessage && <p className="dialog-help" role="status">{recoveryMessage}</p>}
              {recoveryError && <p className="cloud-error" role="alert">{recoveryError}</p>}
              <div className="dialog-actions">
                <button type="button" onClick={() => setRecoveryDialog({ mode: 'list' })}>
                  Back
                </button>
                <button
                  className="primary-action"
                  type="button"
                  disabled={alreadyCurrent}
                  onClick={() => restoreRecoveryCopy(copy)}
                >
                  {alreadyCurrent ? 'Already current' : 'Restore'}
                </button>
              </div>
              <button className="choice failed recovery-delete" type="button" onClick={() => confirmRecoveryCopyDeletion(copy)}>
                <Icon name="trash" size={18} />
                <span>Delete copy</span>
              </button>
            </Dialog>
          )
        })()}
      {authDialog && (
        <Dialog title={authDialog.mode === 'in' ? 'Sign in' : 'Create account'}>
          <label className="ex-field">
            <span>Email</span>
            <input
              className="number-input text-input"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={authDialog.email}
              onChange={(event) => setAuthDialog({ ...authDialog, email: event.target.value, error: '' })}
            />
          </label>
          <label className="ex-field">
            <span>Password</span>
            <PasswordInput
              autoComplete={authDialog.mode === 'in' ? 'current-password' : 'new-password'}
              value={authDialog.password}
              onChange={(value) => setAuthDialog({ ...authDialog, password: value, error: '' })}
            />
          </label>
          <div className="auth-links">
            <button
              className="auth-switch"
              disabled={authDialog.busy}
              type="button"
              onClick={() => {
                setAuthDialog({ ...authDialog, mode: authDialog.mode === 'in' ? 'up' : 'in', error: '', note: '' })
                void haptics.selection()
              }}
            >
              {authDialog.mode === 'in' ? 'Create account' : 'Sign in instead'}
            </button>
            {authDialog.mode === 'in' && (
              <button className="auth-switch" type="button" disabled={authDialog.busy} onClick={() => void sendPasswordReset()}>
                Forgot password?
              </button>
            )}
          </div>
          {authDialog.error && <p className="auth-error" role="alert">{authDialog.error}</p>}
          {authDialog.note && <p className="dialog-help">{authDialog.note}</p>}
          <div className="dialog-actions">
            <button type="button" disabled={authDialog.busy} onClick={() => { authGeneration.current++; setAuthDialog(null) }}>
              Cancel
            </button>
            <button className="primary-action" type="button" disabled={authDialog.busy} aria-busy={authDialog.busy} onClick={submitAuth}>
              {authDialog.busy ? (authDialog.mode === 'in' ? 'Signing in…' : 'Creating…') : authDialog.mode === 'in' ? 'Sign in' : 'Create account'}
            </button>
          </div>
        </Dialog>
      )}
      {accountDialogOpen && cloudUser && !passwordDialog && !syncConflict && (
        <Dialog title="Account">
          <p className="dialog-help">Signed in as {cloudUser.email}</p>
          <AccountStatus
            saving={phoneSaving} storageError={storageError}
            accountState={syncStatus} accountLabel={syncStatusLabel(syncStatus)}
            retryAt={retryAt} installedBuild={installedBuild}
            lastSync={lastSyncedAt === null ? null : formatRelative(lastSyncedAt)}
            lastSyncDate={lastSyncedAt === null ? null : formatAbsolute(lastSyncedAt, true)}
            lastFailure={storageError || recoveryLocalError ? 'Local storage' : recoveryIssues.length ? 'Verification' : lastFailure}
            pending={recoveryStore.copies.filter(c => c.owner === cloudUser.id && confirmedCopies.get(c.id) !== c.hash).length +
              Object.values(recoveryStore.pendingDeletes ?? {}).filter(owner => owner === cloudUser.id).length}
          >
            {syncStatus === 'error' && syncError && syncError !== 'Cloud busy.' && <span className="cloud-error">{syncError}</span>}
            {cloudActionError && <span className="cloud-error" role="alert">{cloudActionError}</span>}
            {recoveryLocalError && <small>{syncStatus === 'synced' ? 'Workouts synced. Device recovery storage needs attention.' : 'Device recovery storage needs attention.'}</small>}
            {recoveryError && recoveryError !== 'Cloud busy.' && <span className="cloud-error" role="alert">{recoverySyncStatus === 'error' && 'Recovery copies · '}{recoveryError}</span>}
            {accountRepair && <button className="choice" type="button" onClick={() => {
              const damaged = accountRepair
              const id = cloudUser.id
              setAccountDialogOpen(false)
              setConfirmDialog({
                title: 'Repair account data?', warning: true, confirmLabel: 'Save and repair',
                message: 'Keep the damaged original on this device first, then replace the account with this phone’s workouts.',
                onConfirm: async () => {
                  if (cloudUserRef.current?.id !== id || !await preserveDamagedAccount(id, damaged)) {
                    setConfirmDialog(c => c && { ...c, message: 'Could not keep the original. The account is unchanged.' })
                    return false
                  }
                  if (cloudUserRef.current?.id !== id) return false
                  repairVersion.current = { user: id, original: damaged }
                  setConfirmDialog(null)
                  setAccountDialogOpen(true)
                  retryCloudSync()
                },
              })
            }}>Repair account data</button>}
          </AccountStatus>
          <div className="choice-list">
            {!retryAt && <button className="choice" type="button" onClick={retryCloudSync} disabled={syncStatus === 'checking' || syncStatus === 'syncing'}>
              <Icon name="cloud" size={18} />
              <span>Sync</span>
            </button>}
            {(recoveryLocalError || recoverySyncStatus === 'error') && (
              <button className="choice" type="button" onClick={() => {
                setAccountDialogOpen(false)
                openRecoveryCopies()
              }}>
                <Icon name="history" size={18} /><span>Manage recovery copies</span>
              </button>
            )}
            <button
              className="choice"
              type="button"
              onClick={() => setPasswordDialog({ mode: 'change', value: '', error: '', busy: false })}
            >
              <Icon name="edit" size={18} />
              <span>Change password</span>
            </button>
            <button className="choice" type="button" disabled={cloudActionBusy} aria-busy={cloudActionBusy} onClick={() => void signOut()}>
              <Icon name="close" size={18} />
              <span>{cloudActionBusy ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
          <button className="choice-cancel" type="button" onClick={() => setAccountDialogOpen(false)}>
            Close
          </button>
        </Dialog>
      )}
      {apkDialogOpen &&
        (() => {
          const { native, build, ready, available: updateAvailable, upToDate, state, needsRefresh } = android
          const released = latestApk ? formatRelative(latestApk.publishedAt) : null
          const nativeUpdater = native && state.status !== 'unsupported' && installedBuild !== null
          const updateBusy = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'
          return (
            <Dialog title="Android app">
              <div className="account-status app-update-status">
                {updateAvailable ? (
                  <span className="sync-status update">
                    <i aria-hidden="true" />
                    {android.label}
                  </span>
                ) : upToDate ? (
                  <span className="sync-status synced">
                    <i aria-hidden="true" />
                    Up to date
                  </span>
                ) : native ? (
                  <span className="sync-status">
                    <i aria-hidden="true" />
                    Installed
                  </span>
                ) : (
                  <span className="sync-status">
                    <i aria-hidden="true" />
                    Download Android app
                  </span>
                )}
                <div className="app-build-list">
                  {native && installedBuild !== null && (
                    <p className="app-build-row">
                      <span>Installed build</span>
                      <strong>Build {installedBuild}</strong>
                    </p>
                  )}
                  <p className="app-build-row">
                    <span>Latest build</span>
                    <strong>{build !== null ? `Build ${build}` : 'Unavailable'}</strong>
                    {released && <small>Released {released}</small>}
                  </p>
                </div>
                {updateAvailable && !needsRefresh && latestApk?.notes && (
                  <p className="app-build-row">
                    <strong>What’s new</strong>
                    <span>{latestApk.notes}</span>
                  </p>
                )}
              </div>
              {updateAvailable && state.status === 'downloading' && (
                <DownloadProgress key={build} progress={state.progress} />
              )}
              {updateAvailable && currentWorkoutSession ? (
                <p className="dialog-help">Finish your workout before updating.</p>
              ) : needsRefresh && !updateBusy ? (
                <p className="dialog-help">Build {state.build} is newer than the release info. Check again before installing.</p>
              ) : updateAvailable && state.status === 'waiting' ? (
                <p className="dialog-help">The update will download on unmetered Wi-Fi. Downloading now may use mobile data.</p>
              ) : updateAvailable && state.detail ? (
                <p className={state.status === 'failed' ? 'auth-error' : 'dialog-help'} role={state.status === 'failed' ? 'alert' : 'status'}>
                  {state.detail}
                </p>
              ) : null}
              {updateAvailable && nativeUpdater && !updateBusy && releaseChecked && (
                <div className="choice-list">
                  <button
                    className="choice"
                    type="button"
                    disabled={Boolean(currentWorkoutSession) || recheckingRelease}
                    onClick={needsRefresh ? () => {
                      setRecheckingRelease(true)
                      void refreshVersionInfo(true, state.build).finally(() => setRecheckingRelease(false))
                    } : android.start}
                  >
                    <Icon name={needsRefresh ? 'cloud' : ready ? 'forward' : 'download'} size={18} />
                    <span>{recheckingRelease ? 'Checking…' : needsRefresh ? 'Check again' : ready ? 'Update now' : 'Download now'}</span>
                  </button>
                </div>
              )}
              {(!native || (!nativeUpdater && !upToDate && !currentWorkoutSession)) && (
                <div className="choice-list">
                  <a
                    className="choice"
                    href={APK_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    onClick={() => void haptics.confirm()}
                  >
                    <Icon name="download" size={18} />
                    <span>{native ? 'Download in browser' : build !== null ? `Download build ${build}` : 'Download'}</span>
                  </a>
                </div>
              )}
              <button className="choice-cancel" type="button" onClick={() => setApkDialogOpen(false)}>
                Close
              </button>
            </Dialog>
          )
        })()}
      {passwordDialog && (
        <Dialog title={passwordDialog.mode === 'recovery' ? 'Set a new password' : 'Change password'}>
          <label className="ex-field">
            <span>New password</span>
            <PasswordInput
              autoComplete="new-password"
              value={passwordDialog.value}
              onChange={(value) => setPasswordDialog({ ...passwordDialog, value, error: '' })}
            />
          </label>
          {passwordDialog.error && <p className="auth-error" role="alert">{passwordDialog.error}</p>}
          <div className="dialog-actions">
            <button type="button" disabled={passwordDialog.busy} onClick={() => { authGeneration.current++; setPasswordDialog(null) }}>
              Cancel
            </button>
            <button className="primary-action" type="button" disabled={passwordDialog.busy} aria-busy={passwordDialog.busy} onClick={() => void submitPassword()}>
              {passwordDialog.busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </Dialog>
      )}
      {syncConflict && syncConflict.remoteUpdatedAt === null && (
        <Dialog title="Copy workouts to this account?" focusContainer>
          <p className="dialog-help">These workouts were saved under another account. This account is empty.</p>
          <p className="dialog-help">Copying uploads this device’s workouts and programs to {cloudUser?.email}. Cancel to keep them on this device without uploading.</p>
          <div className="choice-list">
            <button className="choice" type="button" onClick={() => resolveSyncConflict('device')}>Copy to this account</button>
            <button className="choice" type="button" onClick={() => void cancelSyncConflict()}>Cancel and sign out</button>
          </div>
        </Dialog>
      )}
      {syncConflict && syncConflict.remoteUpdatedAt !== null && (
        <Dialog title="Choose data" focusContainer>
          <p className="dialog-help">The copy you choose replaces the other one. A recovery copy is saved first.</p>
          <div className="choice-list">
            <button className="choice sync-copy" type="button" onClick={() => void resolveSyncConflict('account')}>
              <span>Use account data<small className="copy-summary">{syncCopyTime(syncConflict.remoteUpdatedAt)}</small></span>
            </button>
            <button className="choice sync-copy" type="button" onClick={() => void resolveSyncConflict('device')}>
              <span>Use this device’s data<small className="copy-summary">{syncCopyTime(syncConflict.localUpdatedAt)}</small></span>
            </button>
          </div>
          <button className="choice-cancel" type="button" onClick={() => void cancelSyncConflict()}>
            Cancel and sign out
          </button>
        </Dialog>
      )}
      {workoutSummaryDialog && !durationDialog &&
        (() => {
          const session = data.sessions.find((candidate) => candidate.id === workoutSummaryDialog.sessionId)
          if (!session) return null
          const total = sessionSlots(session).length
          const doneCount = countDone(session)
          const duration = recordedWorkoutDuration(session)
          const complete = workoutSummaryDialog.kind === 'complete'

          return (
            <Dialog title={complete ? 'Workout complete' : 'Ended early'}>
              <div className={`workout-summary-mark ${workoutSummaryDialog.kind}`} aria-hidden="true">
                <span className="workout-summary-icon">
                  <Icon name={complete ? 'check' : 'flag'} size={28} />
                </span>
              </div>
              <p className="workout-summary-copy">
                <span>{doneCount}/{total} logged</span>
                <span aria-hidden="true">·</span>
                <button
                  className="workout-summary-duration"
                  type="button"
                  aria-label="Edit duration"
                  onClick={() => openDurationEditor(session)}
                >
                  <span>{duration === null ? 'Set duration' : formatWorkoutDuration(duration)}</span>
                  <Icon name="edit" size={16} />
                </button>
              </p>
              <div className="dialog-actions">
                <button type="button" onClick={() => setWorkoutSummaryDialog(null)}>
                  {complete ? 'Stay' : 'Review workout'}
                </button>
                <button className="primary-action" type="button" onClick={returnToHome}>
                  Home
                </button>
              </div>
            </Dialog>
          )
        })()}
      {historyOptionsSession && (
        <Dialog title={getSessionWorkout(historyOptionsSession).name}>
          <div className="dialog-session-meta">
            <p>{formatHistorySessionLine(historyOptionsSession, showHistoryProgram)}</p>
            <small>{formatWorkoutAge(historyOptionsSession.createdAt)}</small>
          </div>
          <div className="choice-list">
            <button
              className="choice"
              type="button"
              onClick={() => {
                setHistoryOptionsSessionId(null)
                openSession(historyOptionsSession.workoutId, historyOptionsSession.id, historyOptionsSession.id === currentWorkoutSession?.id)
              }}
            >
              <Icon name="forward" size={18} />
              <span>{historyOptionsSession.id === currentWorkoutSession?.id ? 'Resume workout' : 'View workout'}</span>
            </button>
            {historyOptionsSession.finishedAt !== undefined && historyOptionsSession.finishedAt > historyOptionsSession.createdAt && (
              <button className="choice" type="button" onClick={() => openDurationEditor(historyOptionsSession)}>
                <Icon name="clock" size={18} />
                <span>Edit duration</span>
              </button>
            )}
            <button
              className="choice failed"
              type="button"
              onClick={() => {
                setHistoryOptionsSessionId(null)
                deleteSession(historyOptionsSession.id)
              }}
            >
              <Icon name="trash" size={18} />
              <span>Delete workout</span>
            </button>
          </div>
          <button className="choice-cancel" type="button" onClick={() => setHistoryOptionsSessionId(null)}>
            Cancel
          </button>
        </Dialog>
      )}
      {durationDialog && (
        <DurationEditor
          dialog={durationDialog}
          onChange={setDurationDialog}
          onCancel={() => setDurationDialog(null)}
          onSave={saveDuration}
        />
      )}
      {confirmDialog && (
        <Dialog title={confirmDialog.title}>
          <p className="dialog-help">{confirmDialog.message}</p>
          <div className="dialog-actions">
            <button
              disabled={confirmBusy}
              type="button"
              onClick={() => {
                if (confirmBusyRef.current) return
                const onCancel = confirmDialog.onCancel
                setConfirmDialog(null)
                onCancel?.()
              }}
            >
              {confirmDialog.cancelLabel ?? 'Cancel'}
            </button>
            <button
              className={
                confirmDialog.danger
                  ? 'danger-action'
                  : confirmDialog.warning
                    ? 'warning-action'
                    : 'primary-action'
              }
              type="button"
              disabled={confirmBusy}
              onClick={() => void confirmAction(confirmDialog.onConfirm)}
            >
              {confirmBusy ? 'Saving…' : confirmDialog.confirmLabel}
            </button>
          </div>
          {confirmDialog.onDiscardEmpty && (
            <button type="button" className="choice-cancel" disabled={confirmBusy}
              onClick={() => confirmDialog.onDiscardEmpty && void confirmAction(confirmDialog.onDiscardEmpty)}>
              Discard empty workout
            </button>
          )}
        </Dialog>
      )}
    </>
  )
}

function RestCountdown({ ref, endsAt, duration }: {
  ref: Ref<(seconds: number) => void>
  endsAt: number
  duration: number
}) {
  const [seconds, setSeconds] = useState(() => restSecondsRemaining(endsAt, Date.now()))
  useImperativeHandle(ref, () => setSeconds, [])
  const fraction = Math.max(0, Math.min(1, seconds / Math.max(1, duration)))
  return (
    <>
      <strong>{formatTimer(seconds)}</strong>
      <span className="ws-dock-bar" aria-hidden="true">
        <i style={{ transform: `scaleX(${fraction})` }} />
      </span>
    </>
  )
}

function Page({
  title,
  headerDetail,
  backLabel = 'Back',
  onBack,
  children,
}: {
  title: ReactNode
  headerDetail?: ReactNode
  backLabel?: string
  onBack: () => void
  children: ReactNode
}) {
  return (
    <main className="page">
      <header className={headerDetail ? 'page-head with-detail' : 'page-head'}>
        <button className="ws-back" type="button" aria-label={backLabel} onClick={onBack}>
          <Icon name="back" />
        </button>
        <h1>{title}</h1>
        {headerDetail}
      </header>
      {children}
    </main>
  )
}

function EmptyState({ text }: { text: string }) {
  return <p className="empty-state">{text}</p>
}

function exceedsBackupLimit(data: AppData) {
  return backupByteLength(JSON.stringify(data)) > MAX_BACKUP_BYTES
}

function localWorkoutOwner() {
  const owner = workoutOwner()
  return owner === undefined ? getStored(SYNCED_ACCOUNT_KEY) : owner
}

function workoutBelongsTo(accountId: string) {
  return localWorkoutOwner() === accountId && getStored(SYNCED_ACCOUNT_KEY) === accountId
}

function sameWorkouts(a: AppData, b: AppData) {
  const relevant = ({ scrollBySession: _scroll, expandedBySession: _expanded, ...workouts }: AppData) => canonicalRecoveryJson(workouts)
  return relevant(a) === relevant(b)
}

function firstInWorkout(workout: WorkoutTemplate, a: string, b: string) {
  return workout.groups.find(group => group.id === a || group.id === b)
}

function syncCopyTime(timestamp: number) {
  return timestamp > 0 ? `Updated ${formatAbsolute(timestamp, true)}` : 'Update time unknown'
}

function previousResultLabel(data: AppData, dialog: PreviousDialog) {
  const session = data.sessions.find(s => s.id === dialog.sessionId)
  if (!session) return null
  const target = findPreviousTarget(data, dialog.workoutId, session, dialog.groupId, dialog.variantId)
  const prior = data.sessions.find(s => s.id === target.sessionId)
  if (!prior) return null
  const result = prior.groupEntries[dialog.groupId].entries[dialog.variantId].result
  return <p className="dialog-help">{formatAbsolute(prior.createdAt)} · {result === 'success' ? 'Done' : 'Failed'}. Changing this updates History.</p>
}

// A single transition for results, swaps and edits. A past session never follows later template changes.
function transitionSession(data: AppData, id: string, now = Date.now()): AppData {
  const session = data.sessions.find(s => s.id === id)
  const template = data.templates.find(t => t.id === session?.workoutId)
  if (!session || !template || session.endedEarly) return data
  const visible = displayedGroups(template.groups)
  const done = visible.length > 0 && visible.every(({ group }) =>
    session.groupEntries[group.id]?.entries[group.activeVariantId]?.result)
  const updated = {
    ...session, workoutSnapshot: snapshotWorkoutForSession(template, session),
    finishedAt: done ? session.finishedAt ?? workoutFinishTime(session.createdAt, now) : undefined,
  }
  return {
    ...data, sessions: data.sessions.map(candidate => candidate.id === id ? updated : candidate),
    currentSessionByWorkout: done ? {} : { [session.workoutId]: id },
  }
}

function nextWeightFor(data: AppData, workoutId: WorkoutId, variant: ExerciseVariant, before = Date.now()) {
  return variant.plannedWeight ?? getLatestWeight(data, workoutId, variant.id, before) ?? variant.weight
}

function buildInitialData(): AppData {
  const variantPrefs: Record<string, string> = {}
  const baselineResults: Record<string, PreviousResult> = {}

  defaultWorkouts.forEach((workout) => {
    workout.groups.forEach((group) => {
      variantPrefs[group.id] = group.activeVariantId
      group.variants.forEach((variant) => {
        baselineResults[variant.id] = variant.lastResult
      })
    })
  })

  const templates = cloneWorkouts()
  const programState = normalizeProgramState(undefined, templates, undefined)
  return {
    sessions: [],
    variantPrefs,
    templates,
    programs: programState.programs,
    activeProgramId: programState.activeProgramId,
    baselineResults,
    expandedBySession: {},
    scrollBySession: {},
    currentSessionByWorkout: {},
    restSeconds: DEFAULT_REST_SECONDS,
  }
}

function loadData(): AppData {
  try {
    const value = readWorkoutData()
    if (value === null) return buildInitialData()
    const result = normalizeData(value)
    if (!isRecord(value) || !Array.isArray(value.sessions) || !isValidBackup(value) ||
        !isValidBackup(result) || value.sessions.length !== result.sessions.length) flagDamagedWorkout()
    return result
  } catch {
    flagDamagedWorkout()
    return buildInitialData()
  }
}

// Always start on the main menu. A cold start (force-stop / closed from recents) reloads the
// page and lands here; minimizing the app keeps the running React state, so the current screen is
// preserved on resume without persisting it.
function loadScreen(): Screen {
  return { name: 'main' }
}

function normalizeData(value: unknown): AppData {
  const base = buildInitialData()
  if (!isRecord(value)) {
    return base
  }

  const partial = value as Partial<AppData>
  const defaultRest = clampRestValue(
    typeof partial.restSeconds === 'number' && partial.restSeconds > 0 ? partial.restSeconds : DEFAULT_REST_SECONDS,
  )

  const templates = normalizeTemplates(value, defaultRest)
  const programState = normalizeProgramState(partial.programs, templates, partial.activeProgramId)
  const sessions = migrateSessionPrograms(
    recoverValidSessions(
      partial.sessions,
      new Set(templates.map((template) => template.id)),
    ) as WorkoutSession[],
    templates,
    programState.programs,
  )
  const rawVariantPrefs = isRecord(partial.variantPrefs) ? partial.variantPrefs : {}
  const rawBaselineResults = isRecord(partial.baselineResults) ? partial.baselineResults : {}
  const variantPrefs: Record<string, string> = {}
  const baselineResults: Record<string, PreviousResult> = {}
  for (const template of templates) {
    for (const group of template.groups) {
      const preferred = rawVariantPrefs[group.id]
      variantPrefs[group.id] =
        typeof preferred === 'string' && group.variants.some((variant) => variant.id === preferred)
          ? preferred
          : group.activeVariantId
      for (const variant of group.variants) {
        const baseline = rawBaselineResults[variant.id]
        baselineResults[variant.id] =
          baseline === 'success' || baseline === 'failure' || baseline === 'missing'
            ? baseline
            : variant.lastResult
      }
    }
  }
  const sessionById = new Map(sessions.map((session) => [session.id, session]))
  const templateIds = new Set(templates.map((template) => template.id))
  const currentSession = Object.entries(
    isRecord(partial.currentSessionByWorkout) ? partial.currentSessionByWorkout : {},
  )
    .flatMap(([workoutId, sessionId]) => {
      if (typeof sessionId !== 'string' || !templateIds.has(workoutId)) return []
      const session = sessionById.get(sessionId)
      return session && session.workoutId === workoutId && session.finishedAt === undefined ? [session] : []
    })
    .sort((a, b) => b.createdAt - a.createdAt)[0]
  const sessionIds = new Set(sessions.map((session) => session.id))
  const expandedBySession = Object.fromEntries(
    Object.entries(isRecord(partial.expandedBySession) ? partial.expandedBySession : {})
      .filter(([sessionId, groupId]) => sessionIds.has(sessionId) && typeof groupId === 'string'),
  ) as Record<string, string>
  const scrollBySession = Object.fromEntries(
    Object.entries(isRecord(partial.scrollBySession) ? partial.scrollBySession : {})
      .filter(([, value]) => typeof value === 'number' && Number.isFinite(value) && value >= 0),
  ) as Record<string, number>

  return {
    sessions,
    variantPrefs,
    templates,
    programs: programState.programs,
    activeProgramId: programState.activeProgramId,
    baselineResults,
    expandedBySession,
    scrollBySession,
    currentSessionByWorkout: currentSession ? { [currentSession.workoutId]: currentSession.id } : {},
    restSeconds: defaultRest,
  }
}

function normalizeTemplates(value: unknown, defaultRest: number): WorkoutTemplate[] {
  const legacy = value as { templates?: unknown; variantOverrides?: Record<string, Partial<ExerciseVariant>> }
  const repairedTemplates = repairTemplateLinks(legacy.templates)
  let templates: WorkoutTemplate[]
  if (isValidTemplates(repairedTemplates)) {
    templates = repairedTemplates as WorkoutTemplate[]
  } else {
    templates = cloneWorkouts()
    const overrides = legacy.variantOverrides
    if (overrides && typeof overrides === 'object') {
      templates.forEach((template) =>
        template.groups.forEach((group) =>
          group.variants.forEach((variant) => {
            const override = overrides[variant.id]
            if (override) {
              Object.assign(variant, override)
            }
          }),
        ),
      )
    }
  }

  // Migrate in per-exercise rest for saves that predate it.
  return templates.map((template) => ({
    ...template,
    groups: template.groups.map((group) => ({
      ...group,
      restSeconds: clampRestValue(
        typeof group.restSeconds === 'number' && group.restSeconds > 0 ? group.restSeconds : defaultRest,
      ),
    })),
  }))
}

function createSession(workoutId: WorkoutId, data: AppData, sessionId: string): WorkoutSession {
  const workout = getWorkout(workoutId)
  const createdAt = Date.now()
  const program = programForWorkout(data.programs, workoutId) ?? data.programs[0]
  const groupEntries: Record<string, SessionGroup> = {}

  workout.groups.forEach((group) => {
    const activeVariantId = data.variantPrefs[group.id] ?? group.activeVariantId
    const entries: Record<string, SessionExercise> = {}

    group.variants.forEach((variant) => {
      entries[variant.id] = createSessionEntry(data, workoutId, variant, createdAt)
    })

    groupEntries[group.id] = {
      activeVariantId,
      entries,
    }
  })

  return {
    id: sessionId,
    workoutId,
    programId: program.id,
    programName: program.name,
    workoutName: workout.name,
    workoutSnapshot: snapshotWorkoutForSession(workout, { workoutId, groupEntries }),
    createdAt,
    groupEntries,
  }
}

function createSessionEntry(data: AppData, workoutId: WorkoutId, variant: ExerciseVariant, before?: number): SessionExercise {
  return {
    weight: nextWeightFor(data, workoutId, variant, before),
    setup: variant.setup,
    sets: variant.sets,
    reps: variant.reps,
    perHand: variant.perHand,
  }
}

type ProgramDialog =
  | { mode: 'create'; name: string; days: number; error: string }
  | { mode: 'rename'; programId: string; name: string; error: string }


let templatesRef: WorkoutTemplate[] = defaultWorkouts
let currentSessionIdsRef = new Set<string>()

function cloneWorkouts(): WorkoutTemplate[] {
  return cloneWorkoutData(defaultWorkouts)
}

function getWorkout(workoutId: WorkoutId) {
  return templatesRef.find((workout) => workout.id === workoutId) ?? templatesRef[0]
}

function getSessionWorkout(session: WorkoutSession) {
  return currentSessionIdsRef.has(session.id)
    ? getWorkout(session.workoutId)
    : session.workoutSnapshot ?? getWorkout(session.workoutId)
}

function getVariant(group: ExerciseGroup, variantId: string) {
  return group.variants.find((candidate) => candidate.id === variantId) ?? group.variants[0]
}

// The single exercise a group holds (groups are single-exercise now).
function soleVariant(group: ExerciseGroup) {
  return group.variants[0]
}

// The slots shown on the workout (doing) screen: each linked pair collapses to one slot at its
// topmost member's position, showing the visible member (with its partner for the Swap button);
// hidden standalone exercises are dropped.
function displayedGroups(groups: ExerciseGroup[]): { group: ExerciseGroup; partner?: ExerciseGroup }[] {
  const seenLinks = new Set<string>()
  const slots: { group: ExerciseGroup; partner?: ExerciseGroup }[] = []
  for (const group of groups) {
    if (group.linkId) {
      if (seenLinks.has(group.linkId)) {
        continue
      }
      seenLinks.add(group.linkId)
      const members = groups.filter((candidate) => candidate.linkId === group.linkId)
      const visible = members.find((candidate) => !candidate.hidden) ?? members[0]
      slots.push({ group: visible, partner: members.find((candidate) => candidate.id !== visible.id) })
    } else if (!group.hidden) {
      slots.push({ group })
    }
  }
  return slots
}

function ensureSessionGroup(session: WorkoutSession, group: ExerciseGroup, data: AppData): SessionGroup {
  const existing = session.groupEntries[group.id]
  if (existing) {
    return existing
  }

  const entries: Record<string, SessionExercise> = {}
  group.variants.forEach((variant) => {
    entries[variant.id] = createSessionEntry(data, session.workoutId, variant, session.createdAt)
  })

  return {
    activeVariantId: data.variantPrefs[group.id] ?? group.activeVariantId,
    entries,
  }
}

function getEntry(session: WorkoutSession, groupId: string, variantId: string): SessionExercise {
  return session.groupEntries[groupId]?.entries[variantId] ?? { weight: 0 }
}

function getExerciseSetup(entry: SessionExercise, variant: ExerciseVariant) {
  return entry.setup ?? variant.setup
}

function getExerciseSets(entry: SessionExercise, variant: ExerciseVariant) {
  return entry.sets ?? variant.sets
}

function getExerciseReps(entry: SessionExercise, variant: ExerciseVariant) {
  return entry.reps ?? variant.reps
}

function updateSessionEntry(
  session: WorkoutSession,
  groupId: string,
  variantId: string,
  entry: SessionExercise,
): WorkoutSession {
  const groupEntry = session.groupEntries[groupId] ?? {
    activeVariantId: variantId,
    entries: {},
  }

  return {
    ...session,
    groupEntries: {
      ...session.groupEntries,
      [groupId]: {
        ...groupEntry,
        entries: {
          ...groupEntry.entries,
          [variantId]: entry,
        },
      },
    },
  }
}

// The countdown rerenders every second. Reuse the index until the session array changes.
const historyIndexes = new WeakMap<WorkoutSession[], Map<string, WorkoutSession[]>>()
function historyFor(data: AppData, workoutId: string) {
  let index = historyIndexes.get(data.sessions)
  if (!index) {
    index = new Map<string, WorkoutSession[]>()
    for (const session of data.sessions) {
      if (!index.has(session.workoutId)) index.set(session.workoutId, [])
      index.get(session.workoutId)!.push(session)
    }
    for (const sessions of index.values()) sessions.sort((a,b) => b.createdAt - a.createdAt)
    historyIndexes.set(data.sessions, index)
  }
  return index.get(workoutId) ?? []
}

function getLatestWeight(data: AppData, workoutId: WorkoutId, variantId: string, before: number) {
  for (const session of historyFor(data, workoutId)) {
    if (session.createdAt >= before) continue
    for (const group of Object.values(session.groupEntries)) {
      if (group.entries[variantId]?.result) return group.entries[variantId].weight
    }
  }
  return null
}

const streakCache = new WeakMap<WorkoutSession[], Map<string, ReturnType<typeof resultStreak>>>()

function getPreviousResultStreak(
  data: AppData,
  workoutId: WorkoutId,
  session: WorkoutSession,
  groupId: string,
  variantId: string,
) {
  const key = JSON.stringify([session.id, groupId, variantId, data.baselineResults[variantId]])
  const cache = streakCache.get(data.sessions) ?? new Map<string, ReturnType<typeof resultStreak>>()
  if (cache.has(key)) return cache.get(key)!
  const results: ResultStatus[] = []
  for (const candidate of historyFor(data, workoutId)) {
    if (candidate.createdAt >= session.createdAt) continue
    const logged = candidate.groupEntries[groupId]?.entries[variantId]?.result
    if (!logged) continue
    if (results.length && results[0] !== logged) break
    results.push(logged)
  }
  const baseline = data.baselineResults[variantId]

  const result = resultStreak(results, baseline === 'missing' ? undefined : baseline)
  cache.set(key, result)
  streakCache.set(data.sessions, cache)
  return result
}

function findPreviousTarget(
  data: AppData,
  workoutId: WorkoutId,
  session: WorkoutSession,
  groupId: string,
  variantId: string,
) {
  // Reach back to the last session where THIS variant was actually performed (has a logged result),
  // not merely one where an entry exists — every variant gets a carried-forward entry each session, so
  // matching on the entry alone would always return the immediately-previous session. This is what
  // makes a swap show its own real last result, even if that was many sessions ago.
  const previous = historyFor(data, workoutId).find(candidate =>
    candidate.createdAt < session.createdAt && candidate.groupEntries[groupId]?.entries[variantId]?.result)

  return previous ? { sessionId: previous.id } : { sessionId: null }
}

// Older workouts could hide an already recorded result by swapping or hiding its row.
// Reconstruct those rows for viewing without changing the saved plan or snapshot.
function historySlots(session: WorkoutSession): ReturnType<typeof displayedGroups> {
  const groups = getSessionWorkout(session).groups
  const logged = (group: ExerciseGroup) => session.groupEntries[group.id]?.entries[group.activeVariantId]?.result
  if (!groups.some(group => group.hidden && logged(group))) return displayedGroups(groups)
  return groups.flatMap(group => {
    if (logged(group)) return [{ group }]
    if (group.hidden || (group.linkId && groups.some(g => g.linkId === group.linkId && logged(g)))) return []
    return [{ group }]
  })
}

function hasLoggedResult(session: WorkoutSession) {
  return Object.values(session.groupEntries).some(group => Object.values(group.entries).some(entry => entry.result))
}

function sessionSlots(session: WorkoutSession) {
  return currentSessionIdsRef.has(session.id) ? displayedGroups(getSessionWorkout(session).groups) : historySlots(session)
}

function countDone(session: WorkoutSession, slots = sessionSlots(session)) {
  let count = 0
  for (const { group } of slots) {
    if (session.groupEntries[group.id]?.entries[group.activeVariantId]?.result) count++
  }
  return count
}

// A session is completed when every displayed exercise has a logged result (done or failed).
function isSessionFinished(session: WorkoutSession) {
  const slots = sessionSlots(session)
  return slots.length > 0 && countDone(session, slots) === slots.length
}

type SessionHistoryStatus = 'done' | 'ended-early' | 'unfinished'

function sessionHistoryStatus(session: WorkoutSession, finished = isSessionFinished(session)): SessionHistoryStatus {
  if (finished) {
    return 'done'
  }
  return session.endedEarly ? 'ended-early' : 'unfinished'
}

function sessionStatusLabel(status: SessionHistoryStatus) {
  if (status === 'done') return 'Completed'
  if (status === 'ended-early') return 'Ended early'
  return 'Unfinished'
}

function isSessionClosed(session: WorkoutSession) {
  return session.finishedAt !== undefined || sessionHistoryStatus(session) !== 'unfinished'
}

type DaySession = { status: SessionHistoryStatus; sessionId: string; createdAt: number }
type DayCell = { key: string; date: Date; label: string; weekdayLabel: string; sessions: DaySession[] }

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

// Today first (top left). Same-day sessions run newest first, matching the list and tap target.
function buildTrackerDays(sessions: WorkoutSession[], today: Date): DayCell[] {
  const byDay = new Map<string, DaySession[]>()
  for (const session of sessions) {
    const key = dayKey(session.createdAt)
    const arr = byDay.get(key) ?? []
    arr.push({
      status: sessionHistoryStatus(session),
      sessionId: session.id,
      createdAt: session.createdAt,
    })
    byDay.set(key, arr)
  }

  const days: DayCell[] = []
  const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  for (let i = 0; i < HISTORY_DAYS; i += 1) {
    const date = new Date(today)
    date.setDate(today.getDate() - i)
    const key = dayKey(date.getTime())
    const label = i === 0 ? 'Today' : dayLabel.format(date)
    const daySessions = (byDay.get(key) ?? []).sort((a, b) => b.createdAt - a.createdAt)
    days.push({ key, date, label, weekdayLabel: WEEKDAY_LABELS[date.getDay()], sessions: daySessions })
  }
  return days
}

function dayKey(timestamp: number) {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function getNextPendingGroupId(session: WorkoutSession, currentGroupId: string) {
  // Advance only through the slots actually shown on the workout screen (visible members of linked
  // pairs, no hidden exercises), in display order.
  const slots = displayedGroups(getSessionWorkout(session).groups)
  const pending = slots.filter(({ group }) => !session.groupEntries[group.id]?.entries[group.activeVariantId]?.result)
  const ids = new Set(pending.map(({ group }) => group.id))
  return nextPendingId(slots.map(({ group }) => group.id), currentGroupId, id => !ids.has(id)) ?? pending[0]?.group.id
}

function guidanceClass(previous: PreviousResult) {
  if (previous === 'success') {
    return 'increase'
  }

  if (previous === 'failure') {
    return 'repeat'
  }

  return 'none'
}

function resultLabel(result: ResultStatus | undefined) {
  if (result === 'success') {
    return 'Done'
  }

  if (result === 'failure') {
    return 'Failed'
  }

  return 'Not marked'
}

function syncStatusLabel(status: SyncStatus) {
  if (status === 'checking') {
    return 'Checking…'
  }
  if (status === 'syncing') {
    return 'Syncing…'
  }
  if (status === 'synced') {
    return 'Synced'
  }
  if (status === 'error') {
    return 'Sync paused'
  }
  if (status === 'conflict') {
    return 'Choose data'
  }
  return 'Offline'
}

function formatRecoveryBytes(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Cloud connection failed.'
}

function createId() {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function removeKey<T>(record: Record<string, T>, key: string) {
  const next = { ...record }
  delete next[key]
  return next
}

function roundWeight(value: number) {
  return parseWeight(value) ?? 0
}

function formatWeight(value: number) {
  return `${Number.isInteger(value) ? value.toFixed(0) : value} kg`
}

function formatSetup(setup: string) {
  return setup.trim() || '—'
}

function formatTarget(sets: number, reps: number) {
  return `${sets}×${reps}`
}

function formatTimer(seconds: number) {
  return formatTimerDuration(seconds)
}

function formatRelative(timestamp: number) {
  const diff = Date.now() - timestamp
  const mins = Math.floor(diff / 60000)
  if (mins < 1) {
    return 'just now'
  }
  if (mins < 60) {
    return plural(mins, 'minute')
  }
  const hours = Math.floor(mins / 60)
  if (hours < 24) {
    return plural(hours, 'hour')
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return plural(days, 'day')
  }
  const months = Math.floor(days / 30)
  if (days < 365) {
    return plural(months, 'month')
  }
  return plural(Math.floor(days / 365), 'year')
}

function plural(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}

function formatWorkoutAge(timestamp: number) {
  return timestamp > Date.now() ? 'Future date' : formatRelative(timestamp)
}

function formatHistorySessionLine(session: WorkoutSession, includeProgram = false, formatDate = formatAbsolute) {
  const recordedDuration = recordedWorkoutDuration(session)
  const duration = recordedDuration === null ? '' : ` · ${formatWorkoutDuration(recordedDuration)}`
  const program = includeProgram ? `${session.programName} · ` : ''
  return `${program}${formatDate(session.createdAt)}${duration}`
}

function recordedWorkoutDuration(session: WorkoutSession) {
  return recordedWorkoutDurationMilliseconds(session.createdAt, session.finishedAt)
}

// Full weekday + date for the home header — e.g. "Tuesday 2 July".
function formatMenuDate() {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(Date.now())
}

// Weekday, day, month and time — e.g. "Tue 24 Jun, 19:40". Shown alongside the relative label.
function formatAbsolute(timestamp: number, includeSeconds = false) {
  return absoluteDateFormatter(new Date(timestamp).getFullYear() !== new Date().getFullYear(), includeSeconds)(timestamp)
}

function absoluteDateFormatter(includeYear: boolean, includeSeconds = false) {
  return new Intl.DateTimeFormat(undefined, {
    year: includeYear ? 'numeric' : undefined,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: includeSeconds ? '2-digit' : undefined,
  }).format
}

export default App
