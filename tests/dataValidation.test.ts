import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isValidBackup,
  isValidPrograms,
  isValidSessions,
  isValidTemplates,
  recoverValidSessions,
  repairTemplateLinks,
} from '../src/dataValidation.ts'

function variant(id: string) {
  return {
    id,
    name: id,
    category: 'CHEST',
    setup: '',
    sets: 3,
    reps: 10,
    weight: 20,
    perHand: false,
    lastResult: 'missing',
  }
}

function template(id: string) {
  const exercise = variant(`${id}-exercise`)
  return {
    id,
    name: id === 'workout-b' ? 'Workout B' : 'Workout A',
    groups: [{ id: exercise.id, activeVariantId: exercise.id, variants: [exercise] }],
  }
}

test('a legacy backup with valid sessions and no templates is accepted', () => {
  assert.equal(isValidBackup({ sessions: [] }), true)
  assert.equal(isValidBackup({ sessions: [], variantOverrides: { exercise: { weight: 22.5 } } }), true)
  assert.equal(isValidBackup({ sessions: [], variantOverrides: { exercise: { weight: 'heavy' } } }), false)
  assert.equal(isValidBackup({ sessions: [], variantOverrides: { exercise: { sets: 1000 } } }), false)
  assert.equal(isValidBackup({ sessions: [], variantOverrides: { exercise: { note: 'x'.repeat(241) } } }), false)
  assert.equal(isValidBackup({ sessions: [], variantOverrides: { exercise: { unexpected: true } } }), false)
})

test('one to many editable workout templates can be structurally valid', () => {
  const templates = [template('workout-a'), template('workout-b')]
  assert.equal(isValidTemplates(templates), true)
  assert.equal(isValidTemplates([template('workout-a')]), true)

  const broken = structuredClone(templates)
  broken[0].groups[0].activeVariantId = 'missing-variant'
  assert.equal(isValidTemplates(broken), false)
})

test('programs cover every current workout exactly once and keep one to seven days', () => {
  const templates = [template('workout-a'), template('workout-b')]
  const programs = [{
    id: 'program-1',
    name: 'Current program',
    workoutIds: ['workout-a', 'workout-b'],
    createdAt: 100,
  }]
  assert.equal(isValidPrograms(programs, templates), true)
  assert.equal(isValidBackup({ sessions: [], templates, programs, activeProgramId: 'program-1' }), true)
  assert.equal(isValidBackup({ sessions: [], templates, programs, activeProgramId: 'missing' }), false)
  assert.equal(isValidPrograms([{ ...programs[0], workoutIds: ['workout-a'] }], templates), false)
  assert.equal(isValidPrograms([
    programs[0],
    { id: 'program-2', name: 'Other', workoutIds: ['workout-a'], createdAt: 200 },
  ], templates), false)
})

test('malformed template data cannot be imported', () => {
  assert.equal(isValidBackup({ sessions: [], templates: [{ id: 'workout-a' }] }), false)
})

test('swap-pair flags must be well-typed when present', () => {
  const templates = [template('workout-a'), template('workout-b')]
  const linked = structuredClone(templates)
  const partner = structuredClone(linked[0].groups[0])
  partner.id = 'pair-partner'
  partner.activeVariantId = 'pair-partner'
  partner.variants[0].id = 'pair-partner'
  Object.assign(linked[0].groups[0], { hidden: false, linkId: 'pair-1' })
  Object.assign(partner, { hidden: true, linkId: 'pair-1' })
  linked[0].groups.push(partner)
  assert.equal(isValidTemplates(linked), true)

  const badHidden = structuredClone(templates)
  Object.assign(badHidden[0].groups[0], { hidden: 'yes' })
  assert.equal(isValidTemplates(badHidden), false)

  const badLink = structuredClone(templates)
  Object.assign(badLink[0].groups[0], { linkId: 42 })
  assert.equal(isValidTemplates(badLink), false)

  const orphaned = structuredClone(templates)
  Object.assign(orphaned[0].groups[0], { linkId: 'orphan', hidden: true })
  assert.equal(isValidTemplates(orphaned), false)

  const bothVisible = structuredClone(linked)
  bothVisible[0].groups[1].hidden = false
  assert.equal(isValidTemplates(bothVisible), false)
})

test('increase-stage fields must be well-typed when present', () => {
  const entry = (extra: object) => [
    {
      id: 'session-1',
      workoutId: 'workout-a',
      createdAt: Date.now(),
      groupEntries: {
        exercise: { activeVariantId: 'exercise', entries: { exercise: { weight: 20, ...extra } } },
      },
    },
  ]

  assert.equal(isValidSessions(entry({ increaseResolved: true, increaseDelta: 2.5 })), true)
  assert.equal(isValidSessions(entry({ increaseResolved: 'yes' })), false)
  assert.equal(isValidSessions(entry({ increaseDelta: -2.5 })), false)
})

test('new optional fields must be well-typed when present', () => {
  // Variant note
  const templates = [template('workout-a'), template('workout-b')]
  const noted = structuredClone(templates)
  Object.assign(noted[0].groups[0].variants[0], { note: 'grip felt off' })
  assert.equal(isValidTemplates(noted), true)
  const badNote = structuredClone(templates)
  Object.assign(badNote[0].groups[0].variants[0], { note: 42 })
  assert.equal(isValidTemplates(badNote), false)

  // Session finishedAt
  const session = {
    id: 'session-1',
    workoutId: 'workout-a',
    createdAt: 100,
    finishedAt: 200,
    groupEntries: {},
  }
  assert.equal(isValidSessions([session]), true)
  assert.equal(isValidSessions([{ ...session, endedEarly: true }]), true)
  assert.equal(isValidSessions([{ ...session, finishedAt: 'noon' }]), false)
  assert.equal(isValidSessions([{ ...session, endedEarly: false }]), false)
  assert.equal(isValidSessions([{ ...session, finishedAt: undefined, endedEarly: true }]), false)
})

test('session entries reject invalid weights and result values', () => {
  const validSession = {
    id: 'session-1',
    workoutId: 'workout-a',
    createdAt: Date.now(),
    groupEntries: {
      exercise: {
        activeVariantId: 'exercise',
        entries: { exercise: { weight: 20, result: 'success' } },
      },
    },
  }

  assert.equal(isValidSessions([validSession]), true)
  assert.equal(isValidSessions([{ ...validSession, groupEntries: { exercise: { activeVariantId: 'exercise', entries: { exercise: { weight: -1 } } } } }]), false)
  assert.equal(
    isValidSessions([{ ...validSession, groupEntries: { exercise: { activeVariantId: 'exercise', entries: { exercise: { weight: 20, perHand: 'yes' } } } } }]),
    false,
  )
  assert.equal(isValidSessions([{ ...validSession, createdAt: -1 }]), false)
  assert.equal(isValidSessions([{ ...validSession, finishedAt: validSession.createdAt - 1 }]), false)
  assert.equal(isValidSessions([{ ...validSession, groupEntries: { exercise: { activeVariantId: 'missing', entries: { exercise: { weight: 20 } } } } }]), false)
  assert.equal(isValidSessions([{ ...validSession, groupEntries: { exercise: { activeVariantId: 'exercise', entries: { exercise: { weight: 20, setup: 'x'.repeat(121) } } } } }]), false)
  assert.equal(isValidSessions([{ ...validSession, groupEntries: { exercise: { activeVariantId: 'exercise', entries: { exercise: { weight: 20, reps: 1000 } } } } }]), false)
  assert.equal(isValidSessions([validSession, structuredClone(validSession)]), false)
  assert.deepEqual(
    recoverValidSessions([
      validSession,
      { ...validSession, id: 'broken', createdAt: -1 },
      structuredClone(validSession),
      { ...validSession, id: 'session-2' },
    ]).map((session) => (session as { id: string }).id),
    ['session-1', 'session-2'],
  )
  assert.deepEqual(
    recoverValidSessions([
      validSession,
      { ...validSession, id: 'orphan', workoutId: 'missing-workout' },
    ], new Set(['workout-a'])).map((session) => (session as { id: string }).id),
    ['session-1'],
  )
})

test('app-wide ids must be unique across editable templates', () => {
  const templates = [template('workout-a'), template('workout-b')]
  templates[1].groups[0].id = templates[0].groups[0].id
  assert.equal(isValidTemplates(templates), false)
})

test('orphaned local swap links are repaired without weakening backup validation', () => {
  const templates = [template('workout-a'), template('workout-b')]
  Object.assign(templates[0].groups[0], { linkId: 'orphan', hidden: true })
  assert.equal(isValidTemplates(templates), false)

  const repaired = repairTemplateLinks(templates)
  assert.equal(isValidTemplates(repaired), true)
  assert.deepEqual((repaired as typeof templates)[0].groups[0], {
    ...template('workout-a').groups[0],
    hidden: false,
  })
})

test('a session exercise must belong to its own recorded group', () => {
  const snapshot = template('workout-a')
  const group = snapshot.groups[0].id
  const session = {
    id: 'one', workoutId: snapshot.id, createdAt: 123, workoutSnapshot: snapshot,
    groupEntries: { [group]: { activeVariantId: 'other', entries: { other: { weight: 20 } } } },
  }
  assert.equal(isValidBackup({ sessions: [session] }), false)
  assert.equal(isValidBackup({ sessions: [{ ...session, groupEntries: {
    [group]: { activeVariantId: group, entries: { [group]: { weight: 0 } } },
  } }] }), true)
})
