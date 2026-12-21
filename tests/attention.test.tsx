import { expect, mock, test } from 'claude-code/testing'

import { type QueueList, RAT_WIDTH, START_LOOP, UNPLUGGED_RAT, attention, isOffline, level, loopLine, pulseFrame, pullsToRead } from '../hooks/attention'
import type { Issue, PullAnswer } from '../hooks/logic'

const now = Date.parse('2026-12-06T18:00:00Z')
const issue = (over: Partial<Issue>): Issue => ({
  id: 'PACKRAT-1', kind: 'detected', title: 'A thing broke', culprit: null, status: 'unresolved', substatus: null,
  severity: null, summary: 'What broke.', events: 0, users: 0, last_seen: null, ...over,
})
const pull = (over: Partial<PullAnswer>): PullAnswer => ({ app: 'packrat/production', pull: 324, state: 'partly', deploys: [], checks: [], ...over })
const none = { issues: [], queue: null, pulls: new Map<number, PullAnswer>(), closedFixes: new Set<number>(), service: 'packrat', now }

test('nothing rated high or critical, and nothing a loop left, is all clear', async () => {
  const items = attention({ ...none, issues: [issue({ severity: 'low' }), issue({ id: 'PACKRAT-2', severity: null }), issue({ id: 'PACKRAT-3', severity: 'high', status: 'resolved' })] })
  expect(items).toEqual([])
  expect(level(items)).toBe('clear')
})

test('an open high issue needs you, and a critical one makes the pulse critical', async () => {
  const high = attention({ ...none, issues: [issue({ severity: 'high' })] })
  expect(high.map(item => [item.kind, item.paste])).toEqual([['issue', 'Fix PACKRAT-1 with Packrat']])
  expect(level(high)).toBe('attention')
  expect(level(attention({ ...none, issues: [issue({ severity: 'high' }), issue({ id: 'PACKRAT-2', severity: 'critical' })] }))).toBe('critical')
})

test('a failed pull request no agent holds needs you only when its issue is rated high, and stands in for that issue', async () => {
  const queue: QueueList = {
    app: 'packrat/production', taken: [],
    waiting: [
      { number: 401, title: 'Turn off comments', app: 'packrat/production', issues: [{ id: 'PACKRAT-146', link: 'opened', status: 'unresolved' }], failed_checks: [{ expected: 'Comments stop.', instead: 'They kept coming.' }] },
      { number: 402, title: 'Something small', app: 'packrat/production', issues: [{ id: 'PACKRAT-147', link: 'opened', status: 'unresolved' }], failed_checks: [] },
    ],
  }
  const items = attention({ ...none, queue, issues: [issue({ id: 'PACKRAT-146', severity: 'high', pull: 401 }), issue({ id: 'PACKRAT-147', severity: 'low', pull: 402 })] })
  expect(items.map(item => item.key)).toEqual(['pull-401'])
  expect(items[0]!.line).toBe('Expected comments stop. Instead, they kept coming.')
  expect(items[0]!.paste).toBe('Fix PR #401 in packrat with Packrat')
})

test("a loop's fix waits for review a week until GitHub closes it, and a decision while its issue is rated high", async () => {
  const ended = new Date(now - 2 * 3600_000).toISOString()
  const pulls = new Map<number, PullAnswer>([
    [268, pull({ pull: 268, issues: [{ id: 'PACKRAT-90', link: 'opened', status: 'unresolved' }], queue: { taken_at: ended, ended_at: ended, ending: 'fix', note: 'A quoted phrase resolved an issue.', fix: '#335' } })],
    [324, pull({ issues: [{ id: 'PACKRAT-91', link: 'opened', status: 'unresolved' }], queue: { taken_at: ended, ended_at: ended, ending: 'needs_human', note: 'Decide the threads.', fix: null } })],
  ])
  const issues = [issue({ id: 'PACKRAT-90', title: 'PR #268 did not work: Resolve issues a deploy fixes', severity: 'low', pull: 268 }), issue({ id: 'PACKRAT-91', severity: 'high', pull: 324 })]
  const items = attention({ ...none, issues, pulls })
  expect(items.map(item => [item.kind, item.title])).toEqual([['decision', 'PR #324 A thing broke'], ['fix', 'PR #268 Resolve issues a deploy fixes']])
  expect(items[1]!.fix).toBe(335)
  expect(level(items)).toBe('attention')
  expect(attention({ ...none, issues, pulls, closedFixes: new Set([335]) }).map(item => item.kind)).toEqual(['decision'])
  expect(attention({ ...none, issues, pulls, now: now + 8 * 24 * 3600_000 }).map(item => item.kind)).toEqual(['decision'])
  expect(pullsToRead(issues)).toEqual([268, 324])
})

test('each state has its own shape, and only a state that needs you moves', async () => {
  const at = [0, 400, 900, 1800, 2700]
  expect(new Set(at.map(t => pulseFrame('clear', t)))).toEqual(new Set(['○']))
  expect(new Set(at.map(t => pulseFrame('attention', t)))).toEqual(new Set(['●', '◉']))
  expect(new Set(at.map(t => pulseFrame('critical', t)))).toEqual(new Set(['▲', '△']))
})

const answer = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the pulse beside the prompt is a solid packrat dot, toggles the pane when clicked, for a high issue, and the pane lists only it', async ($, on) => {
  const opened: string[] = []
  const closed: string[] = []
  let isShown = false
  on('ui.open', async (_, e) => (opened.push(e.id), (isShown = true), { value: { isPlaced: true as const } }))
  on('ui.close', async (_, e) => (closed.push(e.id), (isShown = false), { value: undefined }))
  on('ui.panes', async () => ({ value: isShown ? [{ id: 'packrat', title: 'Packrat', isShown, isFocused: isShown, isPlaced: true }] : [] }))
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  on('session.root', async () => ({ value: '/repo' }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json')) {
      return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [
        issue({ id: 'PACKRAT-40', severity: 'high', title: 'Summaries run out of turns' }),
        issue({ id: 'PACKRAT-41', severity: 'low', title: 'A low one' }),
      ] }))
    }
    if (argv.includes(' queue list --json')) return answer(JSON.stringify({ app: 'packrat/production', waiting: [], taken: [] }))
    throw new Error(`unexpected ${argv}`)
  })
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const beside = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'BesidePrompt', props: { maxColumns: 30, floatRows: 4, floatColumns: 80, isWorking: false } as never })
  const cell = JSON.stringify(await beside.drawn())
  expect(cell).toContain('"glyph":"●"')
  expect(cell).toContain('"label":"packrat"')
  expect(cell).toContain('warning')
  opened.length = 0
  await beside.pointer({ type: 'down', x: 0, y: 0, button: 'left' })
  expect(closed).toEqual(['packrat'])
  expect(opened).toEqual([])
  await beside.pointer({ type: 'down', x: 0, y: 0, button: 'left' })
  expect(opened).toEqual(['packrat'])

  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('Summaries run out of turns')
  expect(drawn).not.toContain('A low one')
  expect(drawn).toContain('Fix with Claude')
})

test('with nothing to do the pulse is a still green dot and the pane says all clear', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  on('session.root', async () => ({ value: '/repo' }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json')) return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [issue({ severity: 'low' })] }))
    if (argv.includes(' queue list --json')) return answer(JSON.stringify({ app: 'packrat/production', waiting: [], taken: [] }))
    throw new Error(`unexpected ${argv}`)
  })
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const cell = JSON.stringify(await (await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'BesidePrompt', props: { maxColumns: 20, floatRows: 4, floatColumns: 80, isWorking: false } as never })).drawn())
  expect(cell).toContain('success')
  expect(cell).toContain('packrat')
  expect(cell).toContain('"glyph":"○"')
  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  expect(JSON.stringify(await pane.drawn())).toContain('All clear')
})

test('a decision on an issue rated low stays out of the Inbox, so Not now takes one out', async () => {
  const ended = new Date(now - 2 * 3600_000).toISOString()
  const pulls = new Map<number, PullAnswer>([
    [450, pull({ pull: 450, issues: [{ id: 'PACKRAT-214', link: 'opened', status: 'unresolved' }], queue: { taken_at: ended, ended_at: ended, ending: 'needs_human', note: 'Your choice.', fix: null } })],
  ])
  expect(attention({ ...none, issues: [issue({ id: 'PACKRAT-214', severity: 'high', pull: 450 })], pulls }).map(item => [item.kind, item.issue])).toEqual([['decision', 'PACKRAT-214']])
  expect(attention({ ...none, issues: [issue({ id: 'PACKRAT-214', severity: 'low', pull: 450 })], pulls })).toEqual([])
})

test('Not now sets the issue low through the CLI and takes the row out of the Inbox', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  on('session.root', async () => ({ value: '/repo' }))
  const ran: string[] = []
  let low = false
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    ran.push(argv)
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues priority PACKRAT-40 low --app packrat/production')) return (low = true, answer('Marked PACKRAT-40 low priority.\n'))
    if (argv.includes(' issues --json')) {
      return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [
        issue({ id: 'PACKRAT-40', severity: low ? 'low' : 'high', title: 'Summaries run out of turns' }),
      ] }))
    }
    if (argv.includes(' queue list --json')) return answer(JSON.stringify({ app: 'packrat/production', waiting: [], taken: [] }))
    throw new Error(`unexpected ${argv}`)
  })
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  expect(JSON.stringify(await pane.drawn())).toContain('Not now')
  await (pane as unknown as { press: (target: { key: string }) => Promise<void> }).press({ key: 'not-now-issue-PACKRAT-40' })
  await clock.settle()

  expect(ran.some(argv => argv.includes('issues priority PACKRAT-40 low'))).toBe(true)
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).not.toContain('Summaries run out of turns')
  expect(drawn).toContain('All clear.')
})

test('a lost network is told apart from Packrat refusing', () => {
  expect(isOffline('asking https://query.packrat.sh: Get "https://query.packrat.sh/issues": dial tcp: lookup query.packrat.sh: no such host')).toBe(true)
  expect(isOffline('error connecting to api.github.com')).toBe(true)
  expect(isOffline('https://query.packrat.sh answered 500: no reason given')).toBe(false)
  expect(Math.max(...UNPLUGGED_RAT.map(line => line.length))).toBe(RAT_WIDTH)
})

test('the loop line says a running loop, and how to start one only when it stopped or none runs and something waits', () => {
  expect(loopLine(undefined, 1, now)).toBe(null)
  expect(loopLine({ kind: 'local', state: 'waiting', machine: 'derek-mbp' }, 0, now)).toEqual({ running: true, text: 'A loop on derek-mbp is waiting.', command: null })
  expect(loopLine({ kind: 'local', state: 'working', machine: 'derek-mbp', item: 'PACKRAT-32' }, 0, now)?.text).toBe('A loop on derek-mbp is working on PACKRAT-32.')
  expect(loopLine({ kind: 'webhook', sent_at: null }, 2, now)?.text).toBe('A cloud session starts for each item.')
  expect(loopLine({ kind: 'none' }, 0, now)).toBe(null)
  expect(loopLine({ kind: 'none' }, 1, now)).toEqual({ running: false, text: 'No loop is running. To start one, run this in a terminal tab of its own, in the repository:', command: START_LOOP })
  const stopped = loopLine({ kind: 'local', state: 'stopped', machine: 'derek-mbp', seen_at: '2026-12-06T16:00:00Z' }, 1, now)
  expect(stopped?.text).toBe('The loop on derek-mbp stopped 2 hours ago. To start it again, run this in a terminal tab of its own, in the repository:')
  expect(START_LOOP).toBe('claude --worktree packloop "/packrat:loop"')
})

test('a waiting loop puts ↻ after packrat beside the prompt and a line beside the sleeping rat', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  on('session.root', async () => ({ value: '/repo' }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json')) return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [] }))
    if (argv.includes(' queue list --json')) {
      return answer(JSON.stringify({ app: 'packrat/production', waiting: [], taken: [], loop: { kind: 'local', state: 'waiting', machine: 'derek-mbp', seen_at: '2026-12-06T17:59:00Z' } }))
    }
    throw new Error(`unexpected ${argv}`)
  })
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const cell = JSON.stringify(await (await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'BesidePrompt', props: { maxColumns: 20, floatRows: 4, floatColumns: 80, isWorking: false } as never })).drawn())
  expect(cell).toContain('"label":"packrat ↻"')
  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('All clear')
  expect(drawn).toContain('↻ A loop on derek-mbp is waiting.')
  expect(drawn).not.toContain('claude --worktree')
})

test('with an item waiting and no loop, the Inbox gives the command that starts one, and the pulse has no ↻', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  on('session.root', async () => ({ value: '/repo' }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json')) {
      return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [issue({ id: 'PACKRAT-32', severity: 'high', title: 'Slow flush runs' })] }))
    }
    if (argv.includes(' queue list --json')) {
      return answer(JSON.stringify({ app: 'packrat/production', waiting: [{ kind: 'issue', id: 'PACKRAT-32', title: 'Slow flush runs' }], taken: [], loop: { kind: 'none' } }))
    }
    throw new Error(`unexpected ${argv}`)
  })
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const cell = JSON.stringify(await (await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'BesidePrompt', props: { maxColumns: 20, floatRows: 4, floatColumns: 80, isWorking: false } as never })).drawn())
  expect(cell).toContain('"label":"packrat"')
  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('Slow flush runs')
  expect(drawn).toContain('No loop is running.')
  expect(drawn).toContain('claude --worktree packloop \\"/packrat:loop\\"')
})

test('a refresh that finds no network draws only the unplugged rat, not the last all clear beneath it', async ($, on) => {
  const clock = mock.clock(on, { now })
  mock.env(on, { HOME: '/home/dev' })
  let offline = false
  on('session.root', async () => ({ value: '/repo' }))
  on('process.run', async (_$, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('gh repo view')) return answer('packratlabs/packrat\n')
    if (argv.startsWith('gh pr list')) return answer('[]')
    if (argv.includes(' issues --json') && offline) {
      return { value: { exitCode: 1, stdout: '', stderr: 'dial tcp: lookup query.packrat.sh: no such host', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv.includes(' issues --json')) return answer(JSON.stringify({ app: 'packrat/production', org: 'org_abc', period: '30d', issues: [] }))
    if (argv.includes(' queue list --json')) return answer(JSON.stringify({ app: 'packrat/production', waiting: [], taken: [] }))
    throw new Error(`unexpected ${argv}`)
  })
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  await $.command.run({ command: 'packrat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  await clock.settle()

  const pane = await $.ui.mount({ plugin: 'packrat', surface: 'terminal', component: 'Pane', requestId: 'packrat', props: { title: 'Packrat', isFocused: true, bodyColumns: 72, placement: 'dock' } as never })
  expect(JSON.stringify(await pane.drawn())).toContain('All clear')

  offline = true
  await clock.advance(2 * 60_000)
  await pane.drawn()
  await clock.settle()
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).toContain('No internet, it seems.')
  expect(drawn).not.toContain('All clear')
})
