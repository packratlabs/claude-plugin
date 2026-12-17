import { type TestBody, expect, mock, test } from 'claude-code/testing'

import { type Goal, type GoalList, type Measure, outcomeMark, pullTally, shownValue, sparkline, targetText, trendMark, weekOf, worstMeasure } from '../hooks/goals'

const now = Date.parse('2026-12-16T18:00:00Z')
const measure = (over: Partial<Measure>): Measure => ({
  id: 'gms_1', kind: 'success', what: 'Searchers who click a result', target: 'value >= 0.75', add: null, readable: true,
  weeks: [{ week: '2026-11-23', value: 0.5, seen: 25 }, { week: '2026-11-30', value: 0.55, seen: 28 }, { week: '2026-12-07', value: 0.67, seen: 39 }],
  latest: 0.67, trend: 'moving', met: false, ...over,
})
const goal = (over: Partial<Goal>): Goal => ({
  goal: 'cb-search', id: 'gol_1', name: 'Search finds what a member typed', for: 'Members who know what they want', status: 'active',
  reason: null, decision_rule: 'under 30% return by Jan 4: stop widening reach', focus: true, pull_count: 14, last_pull_at: '2026-12-08T18:54:00Z',
  measures: [
    measure({}),
    measure({ id: 'gms_2', kind: 'return', target: 'value >= 0.3', latest: 0.16, trend: 'flat', weeks: [{ week: '2026-12-07', value: 0.16, seen: 30 }] }),
    measure({ id: 'gms_3', kind: 'guardrail', what: 'p95 of GET /search in seconds', target: 'value < 6', latest: 5.9, trend: 'met' }),
  ],
  ...over,
})
const list: GoalList = {
  app: 'colorbook/production',
  goals: [
    goal({}),
    goal({
      goal: 'cb-roundup', id: 'gol_2', name: 'The weekly Roundup brings members back', focus: false, pull_count: 3, last_pull_at: '2026-11-20T10:00:00Z',
      decision_rule: null, measures: [measure({ id: 'gms_4', kind: 'return', trend: 'unread', latest: null, weeks: [], add: 'The roundup.edition span attribute' })],
    }),
  ],
}

test('a sparkline scales the weeks it has, and a week that saw nothing is a dot', () => {
  expect(sparkline([{ week: 'a', value: 10, seen: 3 }, { week: 'b', value: 50, seen: 3 }, { week: 'c', value: null, seen: 0 }, { week: 'd', value: 30, seen: 3 }])).toBe('▁█·▅')
  expect(sparkline([{ week: 'a', value: 0.2, seen: 3 }, { week: 'b', value: 0.2, seen: 3 }])).toBe('▄▄')
  expect(sparkline([])).toBe('')
})

test('a share reads as a percent and a target as a condition with its sign', () => {
  expect(shownValue(0.668)).toBe('67%')
  expect(shownValue(5.94)).toBe('5.9')
  expect(shownValue(569)).toBe('569')
  expect(shownValue(null)).toBe('–')
  expect(targetText('value >= 0.75')).toBe('target ≥ 75%')
  expect(targetText('value < 6')).toBe('target < 6')
  expect(targetText('value BETWEEN 2 AND 5')).toBe('target value BETWEEN 2 AND 5')
})

test('a trend and an outcome each say themselves by mark and word, not by colour alone', () => {
  expect([trendMark(measure({ trend: 'moving' })), trendMark(measure({ trend: 'flat' })), trendMark(measure({ trend: 'met' })), trendMark(measure({ trend: 'unread' }))].map(mark => `${mark.glyph} ${mark.word}`))
    .toEqual(['▲ moving', '✕ flat', '✓ met', '? unread'])
  expect(['moved', 'not_moved', 'cannot_tell', null].map(result => outcomeMark({ number: 1, title: '', live_at: null, state: null, measure: null, outcome: null, outcome_result: result as never }).glyph))
    .toEqual(['▲', '✕', '?', '…'])
})

test('a goal on one line says its worst measure, and its pull requests with the last one', () => {
  expect(worstMeasure(goal({}))?.kind).toBe('return')
  expect(worstMeasure(goal({ measures: [] }))).toBeNull()
  expect(pullTally(goal({}))).toBe('14 PRs · last Dec 8')
  expect(pullTally({ pull_count: 1 })).toBe('1 PR')
  expect(weekOf(now)).toBe('Dec 14')
  expect(weekOf(Date.parse('2026-12-14T00:30:00Z'))).toBe('Dec 14')
})

const answer = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
type Pressable = { press: (target: { key: string }) => Promise<void> }

function packrat(on: Parameters<TestBody>[1], goals: GoalList, asked: string[] = []) {
  on('session.root', async () => ({ value: '/repo' }))
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    asked.push(argv)
    if (argv.startsWith('gh repo view')) return answer('acme/colorbook\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json')) return answer(JSON.stringify({ app: 'colorbook/production', org: 'org_a', period: '30d', issues: [] }))
    if (argv.includes(' queue list --json')) return answer(JSON.stringify({ app: 'colorbook/production', waiting: [], taken: [] }))
    if (argv.includes(' goals list --json')) return answer(JSON.stringify(goals))
    if (argv.includes(' goals show cb-search --json')) {
      return answer(JSON.stringify({ ...goals.goals[0], pulls: [
        { number: 663, title: 'Read garment phrases correctly in search', live_at: '2026-12-08T18:54:00Z', state: 'pending', measure: 'success', outcome: 'Retyped searches fall from 40% to under 30% within two weeks.', outcome_result: null },
        { number: 646, title: 'Add an admin page that lists searches', live_at: '2026-12-01T10:00:00Z', state: 'confirmed', measure: 'success', outcome: 'Searchers who click rise to 60%.', outcome_result: 'moved' },
      ] }))
    }
    throw new Error(`unexpected ${argv}`)
  })
}

const opened = async ($: Parameters<TestBody>[0], clock: { settle: () => Promise<void> }) => {
  await $.command.run({ command: 'packrat', args: 'goals', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()
  return $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 100, placement: 'dock' } as never })
}

test('/packrat goals opens each goal in focus with its measures, and folds the others to one line', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  const asked: string[] = []
  packrat(on, list, asked)

  const pane = await opened($, clock)
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('"Goals"')
  expect(drawn).toContain(' · colorbook/production · week of Dec 14')
  expect(drawn).toContain('‹ Inbox')
  expect(drawn).toContain('◆ focus')
  expect(drawn).toContain('Success')
  expect(drawn).toContain('target ≥ 75%')
  expect(drawn).toContain('▲ moving')
  expect(drawn).toContain('✕ flat')
  expect(drawn).toContain('✓ met')
  expect(drawn).toContain('Rule: under 30% return by Jan 4: stop widening reach')
  expect(drawn).toContain('The weekly Roundup brings members back')
  expect(drawn).toContain('3 PRs · last Nov 20')
  expect(drawn).toContain('? unread')
  expect(drawn).not.toContain('roundup.edition')
  expect(asked.some(argv => argv.includes(' goals list --json'))).toBe(true)

  await (pane as unknown as Pressable).press({ key: 'goal-cb-roundup' })
  await clock.settle()
  const roundup = JSON.stringify(await pane.drawn())
  expect(roundup).toContain('add: The roundup.edition span attribute')

  await (pane as unknown as Pressable).press({ key: 'goal-cb-search' })
  await clock.settle()
  expect(JSON.stringify(await pane.drawn())).not.toContain('Rule: under 30%')
})

test("p lists the selected goal's pull requests with whether each outcome moved", async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  const asked: string[] = []
  packrat(on, list, asked)

  const pane = await opened($, clock)
  await (pane as unknown as Pressable).press({ key: 'goal-pulls' })
  await clock.settle()
  const drawn = JSON.stringify(await pane.drawn())
  expect(asked.some(argv => argv.endsWith('goals show cb-search --json --app colorbook/production'))).toBe(true)
  expect(drawn).toContain('Read garment phrases correctly in search')
  expect(drawn).toContain('success · waiting')
  expect(drawn).toContain('success · moved')
  expect(drawn).toContain('"…"')
  expect(drawn).toContain('"▲"')

  await (pane as unknown as Pressable).press({ key: 'goal-pulls' })
  await clock.settle()
  expect(JSON.stringify(await pane.drawn())).not.toContain('Read garment phrases correctly in search')
})

test('an app with no goals says how one is made, and b goes back to the Inbox', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  packrat(on, { app: 'colorbook/production', goals: [] })

  const pane = await opened($, clock)
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('No goals yet.')
  expect(drawn).toContain("The next pull request's checks will propose one, or add one with packrat goals add.")

  await (pane as unknown as Pressable).press({ key: 'back' })
  await clock.settle()
  expect(JSON.stringify(await pane.drawn())).toContain('All clear.')
})
