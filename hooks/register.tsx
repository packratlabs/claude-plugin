import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

import {
  type Check,
  type IssueLink,
  type IssueList,
  type Merged,
  type Pr,
  type PullAnswer,
  VERDICTS,
  WHEN_WIDTH,
  ago,
  checkGlyph,
  checkName,
  checkWhen,
  createdPull,
  wrap,
  deployed,
  checkUrl,
  fit,
  NO_CHECKS,
  NEW_CHIP,
  rereadAfter,
  issueDetails,
  issueSummary,
  issueTally,
  fixedBy,
  isClosed,
  issueLinkParts,
  shownVerdict,
  stalled,
  issueMention,
  issueUrl,
  linkedIssueUrl,
  linkedPullUrl,
  severityMark,
  summary,
  toPr,
  verdict,
  verificationUrl,
  verifies,
  waitingLine,
} from './logic'
import { type Goal, type GoalList, type GoalPull, type Measure, KIND_WIDTH, kindName, outcomeMark, pullTally, shownGoals, shownValue, sparkline, targetText, trendMark, weekOf, worstMeasure } from './goals'
import { type Item, type LoopLine, type QueueList, AWAKE_RAT, PULSE, RAT, RAT_WIDTH, UNPLUGGED_RAT, attention, isOffline, level, loopLine, pullsToRead, pulseFrame, snore } from './attention'

type Api = Parameters<Hook<'session.start'>>[0]

const PANE = 'packrat'
const POLL_MS = 60_000
const ISSUES_LISTED = 25
// After the name of a check the day-after review failed, as the site shows a Review chip.
const REVIEW = ' review'
// Module state, as pr-monitor keeps it: a reload starts it over and the next poll fills it again.
let root = ''
let repo: string | null = null
let cli = 'packrat'
let limit = 12
let site = 'https://packrat.sh'
let prs: Pr[] = []
// The pull requests this session opened that no deploy has shipped yet. Only these are shown before their deploy:
// a team's open pull requests would fill the pane. Kept in the session's state, which a reload of the plugin leaves.
const created = atom({ plugin: 'packrat', key: 'created' } as const, [], { shape: 'created-1' })
const DECLARE_ASKS = 5
const DECLARE_WAIT_MS = 2_000
let waiting: Pr[] = []
let checkedAt = 0
let isRefreshing = false
let lastError: string | null = null
// The CLI exits 3 when no app is connected to the repository, which the pane shows as a step to take, not an error.
const NOT_CONNECTED = 3
let unconnected = false
const openPulls = new Set<number>()
type Tab = 'attention' | 'pulls' | 'issues' | 'goals'
let tab: Tab = 'attention'
const TABS: [Tab, string][] = [['attention', 'Inbox'], ['pulls', 'PR Verifications'], ['issues', 'Issues'], ['goals', 'Goals']]
// What needs the person, read from the session's start so the pulse beside the prompt is always current. Production
// changes on five-minute clocks, so the pulse asks no more often than that while the pane is closed.
const WATCH_MS = 5 * 60_000
const ATTENTION_ISSUES = 100
const LOOP_READS = 15
let items: Item[] | null = null
// What the Inbox says of the loop that works the queue (loopLine), read with the Inbox.
let loopShown: LoopLine | null = null
let attentionAt = 0
let attentionError: string | null = null
let isReadingAttention = false
let watching = false
let watchedApp: { app: string; org: string } | null = null
const closedFixes = new Set<number>()
let drawnFrame = ''
let issues: IssueList | null = null
let issuesCheckedAt = 0
let isRefreshingIssues = false
let issuesError: string | null = null
let pulling: Promise<void> | null = null
let caughtUpAt = 0
const openIssues = new Set<string>()
let goals: GoalList | null = null
let goalsCheckedAt = 0
let isRefreshingGoals = false
let goalsError: string | null = null
// A goal in focus is open until the person closes it; any other is closed until they open it.
const openGoals = new Set<string>()
const closedGoals = new Set<string>()
// The goal the person last opened or closed, whose pull requests p lists.
let selectedGoal: string | null = null
let pullsOf: string | null = null
const goalPulls = new Map<string, GoalPull[]>()
const GOAL_PULLS_SHOWN = 8
// The checks of an open pull request whose results were new when it was opened or arrived while it was open, so their
// chips stay until it is closed.
const freshChecks = new Map<number, Set<string>>()
// Answers that will not change soon, so each poll asks Packrat only about the pull requests still in play.
const kept = new Map<number, { answer: PullAnswer; until: number }>()
// The last answer for each pull request, drawn when a later read fails.
const lastRead = new Map<number, PullAnswer>()
let isStarted = false
let isStarting = false
let pluginOptions: Parameters<Register>[1] = {}
let checkedRepo = false
let logPath: string | null = null
let lastLogged = ''

// The pane shows only its latest error, and Claude Code keeps none of them, so each one also goes to a file.
async function log($: Api, line: string) {
  if (line === lastLogged) return
  lastLogged = line
  try {
    logPath ??= `${(await $.env.get('HOME')) ?? '.'}/.config/packrat/pane.log`
    const before = await $.fs.read(logPath).catch(() => '')
    const stamp = new Date(await $.clock.now()).toISOString()
    await $.fs.write(logPath, [...before.split('\n').filter(Boolean).slice(-499), `${stamp} ${repo ?? '-'} ${line}`].join('\n') + '\n')
  } catch {
    // A log that cannot be written must not take the pane down with it.
  }
}

const OFFLINE_HINT = 'Trying again soon, or press r.'

function fail($: Api, message: string) {
  lastError = message
  void log($, message)
}


async function detectRepo($: Api) {
  if (checkedRepo) return
  root = await $.session.root()
  const found = await $.process.run(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd: root, timeoutMs: 20_000 })
  repo = found.exitCode === 0 && found.stdout.trim() !== '' ? found.stdout.trim() : null
  checkedRepo = true
}

async function readPull($: Api, number: number): Promise<PullAnswer | null> {
  // process.run throws on a timeout or a process that fails to start, which would otherwise abort the whole refresh.
  const shown = await $.process.run([cli, 'pr', 'show', String(number), '--json'], { cwd: root, timeoutMs: 30_000 }).catch((error: unknown) => {
    fail($, `packrat pr show ${number}: ${String(error)}`)
    return null
  })
  if (shown === null) return lastRead.get(number) ?? null
  if (shown.exitCode === NOT_CONNECTED) {
    unconnected = true
    return null
  }
  if (shown.exitCode !== 0) {
    fail($, `packrat pr show ${number}: ${shown.stderr.trim().split('\n')[0] ?? `exit ${shown.exitCode}`}`)
    return lastRead.get(number) ?? null
  }
  const answer = JSON.parse(shown.stdout) as PullAnswer
  lastRead.set(number, answer)
  // packrat before 0.1.2 printed no state, so every pull request would read as not verified.
  if (!('state' in answer)) fail($, 'This packrat CLI is too old to show verdicts. Run packrat update.')
  return answer
}

// Marks a row seen as the person opens it. A CLI without `seen` fails, which costs a log line and nothing else.
async function markSeen($: Api, kind: 'pr' | 'issues', id: string) {
  const ran = await $.process.run([cli, kind, 'seen', id], { cwd: root, timeoutMs: 30_000 })
  if (ran.exitCode !== 0) {
    void log($, `packrat ${kind} seen ${id}: ${ran.stderr.trim().split('\n')[0] ?? `exit ${ran.exitCode}`}`)
    return
  }
  if (kind === 'pr') {
    const number = Number(id)
    const read = (pr: Pr) => ({ ...pr, unread: false, checks: pr.checks.map(check => ({ ...check, new: false })) })
    prs = prs.map(pr => (pr.number === number ? read(pr) : pr))
    const held = kept.get(number)
    if (held) held.answer = { ...held.answer, unread: false, checks: held.answer.checks.map(check => ({ ...check, new: false })) }
  } else if (issues) {
    issues = { ...issues, issues: issues.issues.map(issue => (issue.id === id ? { ...issue, unread: false } : issue)) }
  }
  $.ui.invalidate('ui.render')
}

function openPull($: Api, number: number) {
  openPulls.add(number)
  const pr = prs.find(row => row.number === number)
  freshChecks.set(number, new Set(pr?.checks.filter(check => check.new).map(check => check.id) ?? []))
  if (pr?.unread) void markSeen($, 'pr', String(number))
}

function closePull(number: number) {
  openPulls.delete(number)
  freshChecks.delete(number)
}

function refresh($: Api) {
  pulling ??= refreshPulls($).finally(() => {
    pulling = null
  })
  return pulling
}

// One question while the repository is not connected, rather than one for each merged pull request.
async function isConnected($: Api) {
  const asked = await $.process.run([cli, 'issues', '--json', '--limit', '1'], { cwd: root, timeoutMs: 30_000 })
  unconnected = asked.exitCode === NOT_CONNECTED
  return !unconnected
}

async function refreshPulls($: Api) {
  if (repo === null || isRefreshing) return
  isRefreshing = true
  $.ui.invalidate('ui.render')
  try {
    if (unconnected && !(await isConnected($))) {
      checkedAt = await $.clock.now()
      return
    }
    const listed = await $.process.run(
      ['gh', 'pr', 'list', '--state', 'merged', '--limit', String(limit), '--json', 'number,title,url,mergedAt'],
      { cwd: root, timeoutMs: 30_000 },
    ).catch(async (error: unknown) => {
      // gh stalls now and then (a network hiccup, gh refreshing its token), so the next poll's read is the retry, and
      // the pane says so only once the list it shows is two polls old.
      const said = stalled('gh pr list', error)
      const age = (await $.clock.now()) - checkedAt
      if (checkedAt > 0 && age < 2 * POLL_MS) void log($, said)
      else fail($, checkedAt > 0 ? `${said}. This list is from ${ago(age)} ago; the pane tries again each minute.` : said)
      return null
    })
    if (listed === null) return
    if (listed.exitCode !== 0) {
      fail($, `gh pr list: ${listed.stderr.trim().split('\n')[0] ?? `exit ${listed.exitCode}`}`)
      return
    }
    lastError = null
    const merged = JSON.parse(listed.stdout) as Merged[]
    if (merged.length === 0 && !(await isConnected($))) {
      checkedAt = await $.clock.now()
      return
    }
    const now = await $.clock.now()
    const answers = await Promise.all(
      merged.map(async pr => {
        const held = kept.get(pr.number)
        if (held && now < held.until) return held.answer
        const answer = await readPull($, pr.number)
        const wait = rereadAfter(pr, answer, now)
        if (answer && wait > 0) kept.set(pr.number, { answer, until: now + wait })
        else kept.delete(pr.number)
        return answer
      }),
    )
    if (unconnected) {
      prs = []
      checkedAt = await $.clock.now()
      return
    }
    prs = deployed(merged.map((pr, i) => toPr(pr, answers[i] ?? null)))
    const shipped = new Set(prs.map(pr => pr.number))
    if ((await read($, created)).some(pr => shipped.has(pr.number))) await update($, created, list => list.filter(pr => !shipped.has(pr.number)))
    const opened = await read($, created)
    const declared = await Promise.all(opened.map(pr => readPull($, pr.number)))
    waiting = opened.map((pr, i) => toPr(pr, declared[i] ?? null))
    checkedAt = await $.clock.now()
    // A change that arrives while the person has the row open, they see.
    for (const pr of prs) {
      if (!pr.unread || !openPulls.has(pr.number)) continue
      const fresh = freshChecks.get(pr.number) ?? new Set<string>()
      for (const check of pr.checks) if (check.new) fresh.add(check.id)
      freshChecks.set(pr.number, fresh)
      void markSeen($, 'pr', String(pr.number))
    }
  } catch (error) {
    fail($, `refresh failed: ${String(error)}`)
  } finally {
    isRefreshing = false
    $.ui.invalidate('ui.render')
  }
}

// The app comes from the pull requests' answers, because the Packrat that answers may be older than ?repo= on /issues.
const knownApp = () => prs.find(pr => pr.app !== null)?.app ?? null

async function refreshIssues($: Api) {
  if (repo === null || isRefreshingIssues) return
  isRefreshingIssues = true
  $.ui.invalidate('ui.render')
  try {
    if (knownApp() === null) await (pulling ?? refresh($))
    const app = knownApp()
    const argv = [cli, 'issues', '--json', '--limit', String(ISSUES_LISTED)]
    if (app) argv.push('--app', app)
    const listed = await $.process.run(argv, { cwd: root, timeoutMs: 30_000 })
    unconnected = listed.exitCode === NOT_CONNECTED
    if (unconnected) {
      issues = null
      issuesError = null
      return
    }
    if (listed.exitCode !== 0) {
      const said = listed.stderr.trim().split('\n')[0] ?? `exit ${listed.exitCode}`
      issuesError = said.includes('is not a packrat command') ? 'This packrat CLI is too old to list issues. Run packrat update.' : `packrat issues: ${said}`
      void log($, issuesError)
      return
    }
    issues = JSON.parse(listed.stdout) as IssueList
    issuesError = null
    for (const issue of issues.issues) if (issue.unread && openIssues.has(issue.id)) void markSeen($, 'issues', issue.id)
    issuesCheckedAt = await $.clock.now()
  } catch (error) {
    issuesError = `issues refresh failed: ${String(error)}`
    void log($, issuesError)
  } finally {
    isRefreshingIssues = false
    $.ui.invalidate('ui.render')
  }
}

// The app's goals, for the Goals view. Asked for the Inbox's app when it is known, which is the production app goals
// belong to.
async function refreshGoals($: Api) {
  if (repo === null || isRefreshingGoals) return
  isRefreshingGoals = true
  $.ui.invalidate('ui.render')
  try {
    const app = watchedApp?.app ?? knownApp()
    const listed = await run($, [cli, 'goals', 'list', '--json', ...(app ? ['--app', app] : [])])
    unconnected = listed.exitCode === NOT_CONNECTED
    if (unconnected) {
      goals = null
      goalsError = null
      return
    }
    if (listed.exitCode !== 0) {
      const said = listed.stderr.trim().split('\n')[0] ?? `exit ${listed.exitCode}`
      goalsError = said.includes('is not a packrat command') ? 'This packrat CLI is too old to list goals. Run packrat update.' : `packrat goals list: ${said}`
      void log($, goalsError)
      return
    }
    goals = JSON.parse(listed.stdout) as GoalList
    goalsError = null
    goalsCheckedAt = await $.clock.now()
    if (pullsOf !== null) void readGoalPulls($, pullsOf)
  } catch (error) {
    goalsError = `goals refresh failed: ${String(error)}`
    void log($, goalsError)
  } finally {
    isRefreshingGoals = false
    $.ui.invalidate('ui.render')
  }
}

async function readGoalPulls($: Api, key: string) {
  const shown = await run($, [cli, 'goals', 'show', key, '--json', ...(goals?.app ? ['--app', goals.app] : [])])
  if (shown.exitCode !== 0) {
    goalsError = `packrat goals show ${key}: ${shown.stderr.trim().split('\n')[0] ?? `exit ${shown.exitCode}`}`
    void log($, goalsError)
  } else {
    goalPulls.set(key, (JSON.parse(shown.stdout) as Goal).pulls ?? [])
  }
  $.ui.invalidate('ui.render')
}

async function run($: Api, argv: string[]) {
  return $.process.run(argv, { cwd: root, timeoutMs: 30_000 }).catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: String(error) }))
}

// The same things the morning digest lists, for this repository's production app. A read that fails keeps the last
// answer, so the pulse does not flicker to clear on a network hiccup.
async function refreshAttention($: Api) {
  if (repo === null || isReadingAttention) return
  isReadingAttention = true
  $.ui.invalidate('ui.render')
  try {
    const listed = await run($, [cli, 'issues', '--json', '--limit', String(ATTENTION_ISSUES), '--period', '30d'])
    if (listed.exitCode === NOT_CONNECTED) {
      unconnected = true
      items = null
      return
    }
    if (listed.exitCode !== 0) {
      attentionError = `packrat issues: ${listed.stderr.trim().split('\n')[0] ?? `exit ${listed.exitCode}`}`
      void log($, attentionError)
      return
    }
    unconnected = false
    const list = JSON.parse(listed.stdout) as IssueList
    watchedApp = { app: list.app, org: list.org ?? '' }
    const queued = await run($, [cli, 'queue', 'list', '--json', '--app', list.app])
    const queue = queued.exitCode === 0 ? (JSON.parse(queued.stdout) as QueueList) : null
    if (queue === null) void log($, `packrat queue list: ${queued.stderr.trim().split('\n')[0] ?? `exit ${queued.exitCode}`}`)
    const numbers = pullsToRead(list.issues).slice(0, LOOP_READS)
    const answers = await Promise.all(numbers.map(n => readPull($, n)))
    const pulls = new Map(numbers.flatMap((n, i) => (answers[i] ? [[n, answers[i]!] as const] : [])))
    for (const answer of pulls.values()) {
      const fix = /^#?(\d+)$/.exec(answer.queue?.ending === 'fix' ? (answer.queue.fix ?? '').trim() : '')?.[1]
      if (!fix || closedFixes.has(Number(fix))) continue
      const viewed = await run($, ['gh', 'pr', 'view', fix, '--json', 'state', '-q', '.state'])
      if (viewed.exitCode === 0 && viewed.stdout.trim() !== 'OPEN') closedFixes.add(Number(fix))
    }
    items = attention({ issues: list.issues, queue, pulls, closedFixes, service: list.app.split('/')[0] ?? list.app, now: await $.clock.now() })
    loopShown = queue && loopLine(queue.loop, queue.waiting?.length ?? 0, await $.clock.now())
    attentionError = null
    attentionAt = await $.clock.now()
  } catch (error) {
    attentionError = `reading what needs you failed: ${String(error)}`
    void log($, attentionError)
  } finally {
    isReadingAttention = false
    $.ui.invalidate('ui.render')
  }
}

// Not now, as the mails' button: the person's own priority, low, for the whole org. The row leaves at once and comes
// back with the error if Packrat refused; otherwise the Inbox is read again so the pulse follows.
async function notNow($: Api, item: Item) {
  if (item.issue === null || watchedApp === null || items === null) return
  const before = items
  items = items.filter(each => each.key !== item.key)
  $.ui.invalidate('ui.render')
  const ran = await run($, [cli, 'issues', 'priority', item.issue, 'low', '--app', watchedApp.app])
  if (ran.exitCode === 0) return void (await refreshAttention($))
  items = before
  attentionError = /specify only flags/.test(ran.stderr)
    ? 'Not now needs packrat 0.1.60 or later. Run packrat update.'
    : `packrat issues priority: ${ran.stderr.trim().split('\n')[0] ?? `exit ${ran.exitCode}`}`
  void log($, attentionError)
  $.ui.invalidate('ui.render')
}

// Started with the session, so the pulse is there before anyone opens the pane. A directory that is not a repository
// Packrat reads asks one question of gh and one of Packrat, and draws no pulse.
async function watch($: Api) {
  if (watching) return
  watching = true
  try {
    cli = String(pluginOptions.cli ?? '').trim() || `${$.plugin.root}/bin/packrat`
    site = String(pluginOptions.site ?? '').trim() || (await $.env.get('PACKRAT_URL')) || 'https://packrat.sh'
    await detectRepo($)
    if (repo === null) return
    await refreshAttention($)
    if (items === null && unconnected) return
    $.clock.every(WATCH_MS, () => void refreshAttention($))
    // Redraws only when the pulse's frame changes; a clear pulse never moves.
    $.clock.every(200, async () => {
      if (items === null) return
      const frame = pulseFrame(level(items), await $.clock.now())
      if (frame !== drawnFrame) {
        drawnFrame = frame
        $.ui.invalidate('ui.render')
      }
    })
  } catch (error) {
    void log($, `watching failed: ${String(error)}`)
  }
}

const refreshShown = ($: Api) => (tab === 'issues' ? refreshIssues($) : tab === 'attention' ? refreshAttention($) : tab === 'goals' ? refreshGoals($) : refresh($))

// A pane behind another tab, or closed, asks Packrat nothing; it reads again when it is drawn.
async function isShown($: Api) {
  try {
    return (await $.ui.panes()).some(pane => pane.id === PANE && pane.isShown)
  } catch {
    return true
  }
}

async function show($: Api, next: typeof tab) {
  tab = next
  $.ui.invalidate('ui.render')
  if (next === 'issues' && (issues === null || (await $.clock.now()) - issuesCheckedAt >= POLL_MS)) void refreshIssues($)
  if (next === 'attention' && (items === null || (await $.clock.now()) - attentionAt >= POLL_MS)) void refreshAttention($)
  if (next === 'goals' && (goals === null || (await $.clock.now()) - goalsCheckedAt >= POLL_MS)) void refreshGoals($)
}

// Run by /packrat, and by an open pane that draws after a reload (/reload-plugins or an update), which starts the
// module's state over and stops its clocks.
async function start($: Api) {
  if (isStarted || isStarting) return
  isStarting = true
  try {
    cli = String(pluginOptions.cli ?? '').trim() || `${$.plugin.root}/bin/packrat`
    site = String(pluginOptions.site ?? '').trim() || (await $.env.get('PACKRAT_URL')) || 'https://packrat.sh'
    await detectRepo($)
    if (repo === null) return
    $.clock.every(POLL_MS, async () => {
      if (await isShown($)) void refreshShown($)
    })
    $.clock.every(1_000, async () => {
      if (await isShown($)) $.ui.invalidate('ui.render')
    })
    isStarted = true
    void refresh($)
  } finally {
    isStarting = false
    $.ui.invalidate('ui.render')
  }
}

// Opens the pane on a pull request `gh pr create` just opened, when Packrat verifies its repository. Nothing is
// started for a repository it does not: one question to the CLI, and no pane.
async function showCreated($: Api, command: string, output: string) {
  try {
    const found = createdPull(command, output)
    if (found === null) return
    const here = await $.session.root()
    const packrat = String(pluginOptions.cli ?? '').trim() || `${$.plugin.root}/bin/packrat`
    // The plugin's command hook declares the checks after this runs, so a new app is asked again until it has.
    for (let asked = 1; ; asked++) {
      const shown = await $.process.run([packrat, 'pr', 'show', String(found.number), '--json'], { cwd: here, timeoutMs: 30_000 })
      if (shown.exitCode !== 0) return
      if (verifies(JSON.parse(shown.stdout) as PullAnswer)) break
      if (asked === DECLARE_ASKS) return
      await $.clock.sleep(DECLARE_WAIT_MS)
    }
    await start($)
    if (repo?.toLowerCase() !== found.repo.toLowerCase()) return
    const viewed = await $.process.run(['gh', 'pr', 'view', String(found.number), '--json', 'title', '-q', '.title'], { cwd: root, timeoutMs: 20_000 })
    const opened: Merged = { number: found.number, title: viewed.exitCode === 0 ? viewed.stdout.trim() : '', url: found.url, mergedAt: '' }
    await update($, created, list => [...list.filter(pr => pr.number !== opened.number), opened])
    tab = 'pulls'
    // Not focused: the person is in the chat, and did not ask for this.
    await $.ui.open({ id: PANE, title: 'Packrat' })
    await refresh($)
    // The plugin's command hook declares the checks after this runs, so the row is read once more for their count.
    await refresh($)
  } catch (error) {
    void log($, `showing a new pull request failed: ${String(error)}`)
  }
}

export const register: Register = (on, options) => {
  pluginOptions = options
  limit = Math.min(30, Math.max(3, Number(options.pulls ?? 12)))

  // Nothing runs until /packrat: a session that never opens the pane asks GitHub and Packrat nothing.
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'packrat', description: 'Show your Packrat inbox, how pull requests did, issues and goals', argumentHint: '[inbox|pulls|issues|goals]' })
    void watch($)

    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true) void showCreated($, e.command, ran.result.stdout)

    return ran
  })

  on('command.run', { command: 'packrat' }, async ($, e) => {
    try {
      await start($)
      if (repo === null) return { text: 'Packrat: this directory is not a GitHub repository that gh can see.' }
      const next: Tab = /^\s*issues?\b/i.test(e.args) ? 'issues' : /^\s*(pulls?|prs?)\b/i.test(e.args) ? 'pulls' : /^\s*goals?\b/i.test(e.args) ? 'goals' : 'attention'
      await $.ui.open({ id: PANE, title: 'Packrat', focus: true })
      await show($, next)
      if (next === 'pulls') void refresh($)
      void watch($)

      return { text: `Opened ${TABS.find(([key]) => key === next)![1]} for ${repo}.` }
    } catch (error) {
      void log($, `open failed: ${String(error)}`)
      return { text: `Packrat could not open PR Verifications: ${String(error)}` }
    }
  })

  // The pulse: green and still when nothing needs you, amber and breathing when something does, red and quicker for a
  // critical issue, with ↻ after the name while a loop works the queue. Nothing at all in a repository Packrat does not read.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (items === null || unconnected) return next(e)
    const state = level(items)
    const pulse = PULSE[state]
    const reach = e.props.floatColumns
    if (reach < 1) return next(e)
    const elements = $.ui.resolve(e)
    if (!('Client' in elements)) return next(e)
    const { Box, Client } = elements
    const name = loopShown?.running ? 'packrat ↻' : 'packrat'
    const label = reach >= name.length + 2 ? name : reach >= 'packrat'.length + 2 ? 'packrat' : ''
    const width = label ? label.length + 2 : 1
    const props = { glyph: pulseFrame(state, await $.clock.now()), label, tone: pulse.tone }
    // A cell narrows the prompt over its whole height, so the pulse floats out of an empty one onto the footer row.
    return (
      <Box width={0} height={1}>
        <Box position="absolute" right={0} top={0} width={width} height={1}>
          <Client key="pulse" module="./pulse.tsx" props={props} width={width} height={1} />
        </Box>
      </Box>
    )
  })

  on('ui.fault', async ($, e, next) => {
    void log($, `${e.component} client failed (${e.phase}): ${e.reason}`)
    return next(e)
  })

  on('ui.message', async ($, e, next) => {
    if (e.element !== 'pulse' || (e.data as { open?: boolean } | null)?.open !== true) return next(e)
    try {
      await $.ui.open({ id: PANE, title: 'Packrat', focus: true })
      await show($, 'attention')
    } catch (error) {
      void log($, `opening from the pulse failed: ${String(error)}`)
    }
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    // A throw here leaves the pane blank, so it is drawn as an error and logged instead. A tree the engine refuses
    // (a `<>`, which is a Box, inside a Text) blanks it too, after this returns: the pane test mounts it to catch that.
    try {
      const width = Math.max(20, e.props.bodyColumns)

      // An error the pane draws: the unplugged rat when the network is gone, since nothing is wrong with Packrat or the repository.
      const problem = (said: string) => {
        if (!isOffline(said)) return <Text color="error" wrap="wrap">{said}</Text>
        const beside = width >= RAT_WIDTH + 4 + OFFLINE_HINT.length
        return (
          <Box flexDirection="column" marginTop={1}>
            {width >= RAT_WIDTH && UNPLUGGED_RAT.map((line, i) => (
              <Text key={`unplugged-${i}`}>
                <Text dimColor>{beside ? line.padEnd(RAT_WIDTH + 4) : line}</Text>
                {beside && i === 1 && <Text bold>No internet, it seems.</Text>}
                {beside && i === 2 && <Text dimColor>{OFFLINE_HINT}</Text>}
              </Text>
            ))}
            {!beside && (
              <Box flexDirection="column" marginTop={width >= RAT_WIDTH ? 1 : 0}>
                <Text bold>No internet, it seems.</Text>
                <Text dimColor wrap="wrap">{OFFLINE_HINT}</Text>
              </Box>
            )}
          </Box>
        )
      }
      const now = await $.clock.now()

      if (!checkedRepo) void start($)
      const shownAt = tab === 'issues' ? issuesCheckedAt : tab === 'attention' ? attentionAt : tab === 'goals' ? goalsCheckedAt : checkedAt
      if (isStarted && shownAt > 0 && now - shownAt >= POLL_MS && now - caughtUpAt >= POLL_MS) {
        caughtUpAt = now
        void refreshShown($)
      }
      if (repo === null) return <Text dimColor>{checkedRepo ? 'Not in a GitHub repository gh can see.' : 'Reading Packrat…'}</Text>

      const chip = <Text backgroundColor="suggestion" color="inverseText" bold>{NEW_CHIP}</Text>

      const toggle = (n: number) => {
        if (openPulls.has(n)) closePull(n)
        else openPull($, n)
        $.ui.invalidate('ui.render')
      }
      const ask = (n: number) => void $.prompt.fill({ text: `/packrat:ask how did PR ${n} do`, mode: 'replace' })
      const openPr = (url: string) => void $.process.run(['open', url], { timeoutMs: 10_000 })
      // A pull request named on another's row opens its own row when the pane lists it, and its page when not.
      const showPull = (from: Pr, n: number) => {
        if (prs.some(pr => pr.number === n)) {
          openPull($, n)
          $.ui.invalidate('ui.render')
        } else openPr(linkedPullUrl(from, n, site))
      }

      // Opening a check's page is reading it, so its `new` chip goes without waiting for the row to close.
      const openCheck = (pr: Pr, check: Check, url: string) => {
        freshChecks.get(pr.number)?.delete(check.id)
        openPr(url)
        $.ui.invalidate('ui.render')
      }

      // An issue a pull request is linked to, its id and the other pull request as links.
      const linkLine = (pr: Pr, link: IssueLink, rail: string) => (
        <Box key={`link-${pr.number}-${link.link}-${link.id}`} flexDirection="row">
          <Text dimColor>{rail}</Text>
          {issueLinkParts(link).map((part, i) => {
            if ('text' in part) return <Text key={`t-${i}`} dimColor>{part.text}</Text>
            if ('issue' in part) {
              const url = linkedIssueUrl(pr, part.issue, site)
              return <Button key={`i-${i}`} plain onPress={() => url && openPr(url)}><Text color="suggestion">{part.issue}</Text></Button>
            }
            return <Button key={`p-${i}`} plain onPress={() => showPull(pr, part.pull)}><Text color="suggestion">#{part.pull}</Text></Button>
          })}
        </Box>
      )

      // An open pull request's checks hang off a rail that ends at its buttons, so the block reads as one thing.
      // A thing the day-after review found is a failed check named by what should be true, marked as the review's, with
      // what it found under it.
      const checkLines = (pr: Pr) =>
        pr.checks.map(check => {
          const mark = checkGlyph(check)
          const when = checkWhen(check, now)
          const found = check.source === 'day_after' && check.result === 'failed'
          const isNew = check.new === true || (freshChecks.get(pr.number)?.has(check.id) ?? false)
          const room = Math.max(10, width - 6 - WHEN_WIDTH - (found ? REVIEW.length : 0) - (isNew ? NEW_CHIP.length + 1 : 0))
          const url = checkUrl(pr, check, site)
          const name = <Text>{fit(checkName(check), room)}</Text>
          return (
            <Box key={`check-row-${check.id}`} flexDirection="column">
              <Box flexDirection="row">
                <Text><Text dimColor>│ </Text><Text color={mark.tone}>{mark.glyph}</Text> {isNew && chip}{isNew ? ' ' : ''}</Text>
                {url ? <Button key={`check-${check.id}`} plain onPress={() => openCheck(pr, check, url)}>{name}</Button> : name}
                <Text>{found && <Text dimColor>{REVIEW}</Text>} <Text dimColor>{when}</Text></Text>
              </Box>
              {found && check.outcome && !pr.settled && (
                <Text>
                  <Text dimColor>│ </Text>  {fit(check.outcome, Math.max(10, width - 6))}
                </Text>
              )}
              {pr.issues.filter(link => link.check === check.id).map(link => linkLine(pr, link, '│   ↳ '))}
            </Box>
          )
        })

      // The issues no check of its own opened: the one its verdict opened, and the ones it fixes.
      const otherLinks = (pr: Pr) =>
        pr.issues.filter(link => !link.check || !pr.checks.some(check => check.id === link.check)).map(link => linkLine(pr, link, '│ '))

      const notWatching = ["Packrat isn't watching", 'this repository yet.']
      const setUpBeside = width >= RAT_WIDTH + 4 + notWatching[0]!.length
      const setUp = (
        <Box flexDirection="column" marginTop={1}>
          {width >= RAT_WIDTH && AWAKE_RAT.map((line, i) => (
            <Text key={`awake-${i}`}>
              <Text dimColor>{setUpBeside ? line.padEnd(RAT_WIDTH + 4) : line}</Text>
              {setUpBeside && i >= 1 && i <= 2 && <Text>{notWatching[i - 1]}</Text>}
            </Text>
          ))}
          {!setUpBeside && <Box marginTop={width >= RAT_WIDTH ? 1 : 0}><Text wrap="wrap">{notWatching.join(' ')}</Text></Box>}
          <Box marginTop={1}>
            <Button key="set-up" label="Set up Packrat" onPress={() => void $.prompt.fill({ text: 'Set up Packrat in this app', mode: 'replace' })} />
          </Box>
        </Box>
      )

      const pullsBody = unconnected ? setUp : (
        <Box flexDirection="column">
          <Text>
            {summary(prs).map((part, i) => (
              <Text color={part.tone}>{i > 0 ? '  ' : ''}{part.text}</Text>
            ))}
            {prs.length === 0 && waiting.length === 0 && <Text dimColor>{isRefreshing ? 'Reading Packrat…' : 'No deployed pull requests yet.'}</Text>}
          </Text>
          {lastError !== null && problem(lastError)}

          <Box marginTop={1} />
          {waiting.map(pr => (
            <Box key={`waiting-${pr.number}`} flexDirection="column" marginBottom={1}>
              <Text><Text color={VERDICTS.pending.tone}>{VERDICTS.pending.glyph}</Text> <Text bold>#{pr.number} {fit(pr.title, width - 8).trimEnd()}</Text></Text>
              <Text dimColor>└ {waitingLine(pr)}</Text>
            </Box>
          ))}
          {prs.map(pr => {
            const v = VERDICTS[shownVerdict(pr)]
            const quiet = shownVerdict(pr) === 'worked' || isClosed(pr)
            const fixers = fixedBy(pr)
            const titleWidth = width - 8 - String(pr.number).length - (pr.unread ? NEW_CHIP.length + 1 : 0)
            const isOpen = openPulls.has(pr.number)
            return (
              <Box key={`row-${pr.number}`} flexDirection="column">
                <Button key={`pr-${pr.number}`} plain onPress={() => toggle(pr.number)}>
                  <Text color={isClosed(pr) ? 'subtle' : v.tone}>{v.glyph}</Text> <Text bold={pr.unread} dimColor={!isOpen && !pr.unread && quiet}>#{pr.number}</Text> {pr.unread && chip}{pr.unread ? ' ' : ''}<Text bold={pr.unread} dimColor={!isOpen && !pr.unread && quiet}>{fit(pr.title, titleWidth + String(pr.number).length).trimEnd()}</Text>
                </Button>
                {isOpen && (
                  <Box flexDirection="column" marginBottom={1}>
                    {fixers && (
                      <Box key={`fixed-${pr.number}`} flexDirection="row">
                        <Text dimColor>│ Didn't work · fixed by </Text>
                        {fixers.flatMap((number, i) => [
                          ...(i > 0 ? [<Text key={`comma-${number}`} dimColor>, </Text>] : []),
                          <Button key={`fixer-${pr.number}-${number}`} plain onPress={() => showPull(pr, number)}><Text color="suggestion">#{number}</Text></Button>,
                        ])}
                      </Box>
                    )}
                    {pr.checks.length === 0 && <Text dimColor>│ {NO_CHECKS}</Text>}
                    {checkLines(pr)}
                    {otherLinks(pr)}
                    <Box flexDirection="row" gap={1}>
                      <Text dimColor>└</Text>
                      <Button key={`ask-${pr.number}`} label="Ask" dimColor onPress={() => ask(pr.number)} />
                      <Button key={`open-${pr.number}`} label="View PR" dimColor onPress={() => openPr(verificationUrl(pr, site))} />
                      {pr.deployedAt !== null && <Text dimColor>deployed {ago(now - pr.deployedAt)} ago</Text>}
                    </Box>
                  </Box>
                )}
              </Box>
            )
          })}
        </Box>
      )

      const toggleIssue = (id: string) => {
        if (openIssues.has(id)) openIssues.delete(id)
        else {
          openIssues.add(id)
          if (listed.find(issue => issue.id === id)?.unread) void markSeen($, 'issues', id)
        }
        $.ui.invalidate('ui.render')
      }
      const addIssue = async (id: string) => void $.prompt.fill(issueMention(id, await $.prompt.read()))
      const listed = issues?.issues ?? []
      const env = knownApp()?.split('/')[1] ?? 'production'

      const issuesBody = unconnected ? setUp : (
        <Box flexDirection="column">
          <Text>
            {issueSummary(listed).map((part, i) => (
              <Text color={part.tone}>{i > 0 ? '  ' : ''}{part.text}</Text>
            ))}
            {issues !== null && listed.length === 0 && <Text dimColor>No unresolved issues.</Text>}
            {issues === null && <Text dimColor>{issuesError === null ? 'Reading Packrat…' : ''}</Text>}
          </Text>
          {issuesError !== null && problem(issuesError)}

          <Box marginTop={1} />
          {listed.map(issue => {
            const mark = severityMark(issue)
            const isAi = issue.kind === 'detected'
            const tally = issueTally(issue)
            const titleWidth = Math.max(10, width - tally.length - (isAi ? 3 : 0) - 6 - (issue.unread ? NEW_CHIP.length + 1 : 0))
            const url = issues && issueUrl(issue, { app: issues.app, org: issues.org || (prs.find(pr => pr.org !== null)?.org ?? undefined) }, env, site)
            return (
              <Box key={`issue-row-${issue.id}`} flexDirection="column">
                <Button key={`issue-${issue.id}`} plain onPress={() => toggleIssue(issue.id)}>
                  <Text color={mark.tone}>{mark.glyph}</Text> {issue.unread && chip}{issue.unread ? ' ' : ''}{isAi && <Text color="suggestion">AI </Text>}
                  <Text bold={issue.unread === true}>{fit(issue.title.replace(/\s+/g, ' '), titleWidth)}</Text> <Text dimColor>{tally}</Text>
                </Button>
                {openIssues.has(issue.id) && (
                  <Box flexDirection="column" marginBottom={1}>
                    {issueDetails(issue).flatMap(detail => wrap(detail, width - 2)).map((line, i) => (
                      <Text key={`issue-${issue.id}-line-${i}`}><Text dimColor>│ </Text>{line}</Text>
                    ))}
                    <Box flexDirection="row" gap={1}>
                      <Text dimColor>└</Text>
                      <Text dimColor>{issue.id}</Text>
                      <Button key={`add-issue-${issue.id}`} label="Add to prompt" dimColor onPress={() => void addIssue(issue.id)} />
                      {url && <Button key={`open-issue-${issue.id}`} label="View issue" dimColor onPress={() => openPr(url)} />}
                    </Box>
                  </Box>
                )}
              </Box>
            )
          })}
        </Box>
      )

      const state = items === null ? null : level(items)
      const pulse = state && PULSE[state]
      const watchedUrl = (path: string) => {
        const [service, env] = watchedApp?.app.split('/') ?? []
        if (!watchedApp?.org || !service || !env) return null
        return `${site.replace(/\/+$/, '')}/orgs/${watchedApp.org}/apps/${encodeURIComponent(service)}/${encodeURIComponent(env)}/${path}`
      }
      const fill = (text: string) => void $.prompt.fill({ text, mode: 'replace' })
      const SEVERITY_WORD = { critical: 'critical', high: 'high' } as const

      const itemBlock = (item: Item) => {
        const view = item.pull !== null && item.kind !== 'issue' ? watchedUrl(`pulls/${item.pull}`) : item.issue ? watchedUrl(`issues/${encodeURIComponent(item.issue)}`) : null
        const lines = wrap(item.line, width - 2)
        const shown = lines.length > 3 ? [...lines.slice(0, 2), fit(lines[2]!, width - 3).trimEnd() + '…'] : lines
        return (
          <Box key={`need-${item.key}`} flexDirection="column" marginBottom={1}>
            <Text>
              {item.severity && <Text color={item.severity === 'critical' ? 'error' : 'warning'}>▲ {SEVERITY_WORD[item.severity]}</Text>}
              {item.severity && <Text dimColor> · </Text>}
              <Text dimColor>{item.lead}</Text>
            </Text>
            <Text bold>{fit(item.title, width).trimEnd()}</Text>
            {shown.map((line, i) => <Text key={`need-${item.key}-${i}`}><Text dimColor>│ </Text>{line}</Text>)}
            <Box flexDirection="row" gap={1}>
              <Text dimColor>└</Text>
              {item.kind === 'fix' && item.fix !== null && <Button key={`review-${item.key}`} label={`Review #${item.fix}`} onPress={() => openPr(`https://github.com/${repo}/pull/${item.fix}`)} />}
              {item.kind === 'decision' && item.paste && <Button key={`add-${item.key}`} label="Add to prompt" onPress={() => fill(item.paste!)} />}
              {(item.kind === 'pull' || item.kind === 'issue') && item.paste && <Button key={`fixit-${item.key}`} label="Fix with Claude" onPress={() => fill(item.paste!)} />}
              {item.kind !== 'fix' && item.issue && <Button key={`not-now-${item.key}`} label="Not now" dimColor onPress={() => void notNow($, item)} />}
              {view && <Button key={`view-${item.key}`} label="View" dimColor onPress={() => openPr(view)} />}
            </Box>
          </Box>
        )
      }

      const watched = prs.filter(pr => verdict(pr.state) === 'pending').length
      const watchingLine = watched > 0 ? `Watching ${watched} pull request${watched === 1 ? '' : 's'}.` : 'Packrat is watching.'
      const besideRat = width >= RAT_WIDTH + 4 + Math.max('All clear.'.length, watchingLine.length)
      // A running loop is said with the sleeping rat when all is clear, and otherwise under a rule below what needs you,
      // which is the only place that says how to start one.
      const loopText = loopShown && (loopShown.running ? `↻ ${loopShown.text}` : loopShown.text)
      const loopWithRat = items?.length === 0 && loopShown?.running === true
      // Beside the rat, folded to the column it leaves, from the rat's last row down.
      const loopBeside = loopWithRat && besideRat && loopShown
        ? wrap(loopShown.text, width - RAT_WIDTH - 6).map((line, i) => `${i === 0 ? '↻' : ' '} ${line}`)
        : []
      const ratRows = [...RAT, ...Array<string>(Math.max(0, 3 + loopBeside.length - RAT.length)).fill('')]
      const loopFooter = loopShown && !loopWithRat && (
        <Box flexDirection="column" marginTop={items?.length === 0 ? 1 : 0}>
          <Text dimColor>{'─'.repeat(width)}</Text>
          <Text dimColor wrap="wrap">{loopText}</Text>
          {loopShown.command && <Box marginTop={1} marginLeft={2}><Text>{loopShown.command}</Text></Box>}
        </Box>
      )
      const attentionBody = unconnected ? setUp : (
        <Box flexDirection="column">
          {attentionError !== null && problem(attentionError)}
          {items === null && attentionError === null && <Text dimColor>Reading Packrat…</Text>}
          {/* The last answer is kept through a failed refresh, and "All clear" is what that refresh could not say. */}
          {items !== null && items.length === 0 && attentionError === null && (
            <Box flexDirection="column" marginTop={1}>
              {/* Beside the rat when the pane is wide enough, under it when not, and alone when even the rat does not fit. */}
              {width >= RAT_WIDTH && snore(now).map((row, i) => <Text key={`snore-${i}`} color="suggestion" dimColor>{row || ' '}</Text>)}
              {width >= RAT_WIDTH && (besideRat ? ratRows : RAT).map((line, i) => (
                <Text key={`rat-${i}`}>
                  <Text dimColor>{besideRat ? line.padEnd(RAT_WIDTH + 4) : line}</Text>
                  {besideRat && i === 1 && <Text bold>All clear.</Text>}
                  {besideRat && i === 2 && <Text dimColor>{watchingLine}</Text>}
                  {besideRat && i >= 3 && loopBeside[i - 3] && <Text dimColor>{loopBeside[i - 3]}</Text>}
                </Text>
              ))}
              {!besideRat && (
                <Box flexDirection="column" marginTop={width >= RAT_WIDTH ? 1 : 0}>
                  <Text bold>All clear.</Text>
                  <Text dimColor wrap="wrap">{watchingLine}</Text>
                  {loopWithRat && <Text dimColor wrap="wrap">{loopText}</Text>}
                </Box>
              )}
            </Box>
          )}
          {items !== null && items.length > 0 && <Box marginTop={1} />}
          {items?.map(itemBlock)}
          {items !== null && loopFooter}
        </Box>
      )

      const shownGoalList = goals ? shownGoals(goals) : []
      const isGoalOpen = (goal: Goal) => openGoals.has(goal.goal) || (goal.focus && !closedGoals.has(goal.goal))
      const toggleGoal = (goal: Goal) => {
        selectedGoal = goal.goal
        if (isGoalOpen(goal)) {
          openGoals.delete(goal.goal)
          closedGoals.add(goal.goal)
        } else {
          openGoals.add(goal.goal)
          closedGoals.delete(goal.goal)
        }
        $.ui.invalidate('ui.render')
      }
      // p lists the pull requests of the goal last opened or closed, or of the first goal, and closes the list again.
      const listGoalPulls = () => {
        const key = selectedGoal ?? shownGoalList[0]?.goal
        const goal = shownGoalList.find(each => each.goal === key)
        if (!goal) return
        selectedGoal = goal.goal
        if (pullsOf === goal.goal) pullsOf = null
        else {
          pullsOf = goal.goal
          openGoals.add(goal.goal)
          closedGoals.delete(goal.goal)
          void readGoalPulls($, goal.goal)
        }
        $.ui.invalidate('ui.render')
      }

      const targetWidth = (goal: Goal) => Math.max(0, ...goal.measures.map(measure => targetText(measure.target).length))
      const sparkWidth = (goal: Goal) => Math.max(0, ...goal.measures.map(measure => measure.weeks.length))
      const tallyWidth = Math.max(0, ...shownGoalList.map(goal => pullTally(goal).length))
      const measureLine = (goal: Goal, measure: Measure) => (rail: string) => {
        const mark = trendMark(measure)
        const lead = `${kindName(measure.kind).padEnd(KIND_WIDTH + 1)}`
        const spark = sparkline(measure.weeks).padEnd(sparkWidth(goal))
        const value = shownValue(measure.latest).padStart(5)
        const target = targetText(measure.target).padEnd(targetWidth(goal))
        const said = `${mark.glyph} ${mark.word}`
        const used = 4 + lead.length + spark.length + 1 + value.length + 2 + target.length + 2 + said.length
        const add = measure.trend === 'unread' && measure.add ? fit(`add: ${measure.add}`, Math.max(0, width - used - 2)).trimEnd() : ''
        return (
          <Text key={`measure-${measure.id}`}>
            <Text dimColor>  {rail} </Text>{lead}<Text color={mark.tone}>{spark}</Text> {value}  <Text dimColor>{target}</Text>  <Text color={mark.tone}>{said}</Text>
            {add && <Text dimColor>  {add}</Text>}
          </Text>
        )
      }
      const pullTail = (pull: GoalPull) => `${pull.measure ? `${pull.measure} · ` : ''}${outcomeMark(pull).word}`
      const pullLine = (tailWidth: number) => (pull: GoalPull) => (rail: string) => {
        const mark = outcomeMark(pull)
        const tail = pullTail(pull).padEnd(tailWidth)
        const room = Math.max(10, width - 8 - String(pull.number).length - tail.length - 2)
        return (
          <Box key={`goal-pull-${pull.number}`} flexDirection="row">
            <Text dimColor>  {rail} </Text>
            <Button key={`goal-pull-${pull.number}`} plain onPress={() => ask(pull.number)}>
              <Text color={mark.tone}>{mark.glyph}</Text> #{pull.number} {fit(pull.title, room)} <Text dimColor>{tail}</Text>
            </Button>
          </Box>
        )
      }
      const goalLines = (goal: Goal) => {
        const lines: ((rail: string) => JSX.Element)[] = goal.measures.map(measure => measureLine(goal, measure))
        if (goal.measures.length === 0) lines.push(rail => <Text key={`no-measures-${goal.goal}`} dimColor>  {rail} No measures yet.</Text>)
        if (pullsOf === goal.goal) {
          const pulls = goalPulls.get(goal.goal)
          if (pulls === undefined) lines.push(rail => <Text key={`goal-pulls-${goal.goal}`} dimColor>  {rail} Reading pull requests…</Text>)
          else if (pulls.length === 0) lines.push(rail => <Text key={`goal-pulls-${goal.goal}`} dimColor>  {rail} No pull requests yet.</Text>)
          else {
            const shown = pulls.slice(0, GOAL_PULLS_SHOWN)
            lines.push(...shown.map(pullLine(Math.max(...shown.map(pull => pullTail(pull).length)))))
            const more = pulls.length - GOAL_PULLS_SHOWN
            if (more > 0) lines.push(rail => <Text key={`goal-pulls-more-${goal.goal}`} dimColor>  {rail} {more} more · packrat goals show {goal.goal}</Text>)
          }
        }
        if (goal.decision_rule) lines.push(rail => <Text key={`rule-${goal.goal}`} dimColor>  {rail} {fit(`Rule: ${goal.decision_rule}`, Math.max(10, width - 4)).trimEnd()}</Text>)
        return lines.map((line, i) => line(i === lines.length - 1 ? '└' : '│'))
      }
      // What a goal's row says after its pull requests: in focus, and for a closed one how its worst measure goes.
      const goalState = (goal: Goal) => {
        const worst = isGoalOpen(goal) ? null : worstMeasure(goal)
        const mark = worst && trendMark(worst)
        const said = goal.status === 'met' ? '✓ met' : goal.status === 'dropped' ? 'dropped' : mark ? `${mark.glyph} ${mark.word}` : ''
        return { mark, said, focus: goal.focus ? '◆ focus' : '' }
      }
      const stateWidth = Math.max(0, ...shownGoalList.map(goal => [goalState(goal).focus, goalState(goal).said].filter(Boolean).join('  ').length))
      const goalBlock = (goal: Goal) => {
        const isOpen = isGoalOpen(goal)
        const tally = pullTally(goal).padStart(tallyWidth)
        const { mark, said, focus } = goalState(goal)
        const room = Math.max(10, width - 2 - tally.length - 2 - (stateWidth ? stateWidth + 2 : 0))
        const quiet = goal.status !== 'active'
        return (
          <Box key={`goal-row-${goal.goal}`} flexDirection="column" marginBottom={isOpen ? 1 : 0}>
            <Button key={`goal-${goal.goal}`} plain onPress={() => toggleGoal(goal)}>
              <Text color={selectedGoal === goal.goal ? 'suggestion' : 'subtle'}>{isOpen ? '▾' : '▸'}</Text> <Text bold={isOpen} dimColor={quiet}>{fit(goal.name, room)}</Text> <Text dimColor>{tally}</Text>
              {focus && <Text color="warning">  {focus}</Text>}
              {said && <Text color={goal.status === 'met' ? 'success' : mark && !quiet ? mark.tone : 'subtle'}>  {said}</Text>}
            </Button>
            {isOpen && goalLines(goal)}
          </Box>
        )
      }
      const upkeep = goals?.upkeep

      const goalsBody = unconnected ? setUp : (
        <Box flexDirection="column">
          {goalsError !== null && problem(goalsError)}
          {goals === null && goalsError === null && <Text dimColor>Reading Packrat…</Text>}
          {goals !== null && shownGoalList.length === 0 && (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>No goals yet.</Text>
              <Text dimColor wrap="wrap">The next pull request's checks will propose one, or add one with packrat goals add.</Text>
            </Box>
          )}
          {shownGoalList.length > 0 && <Box marginTop={1} />}
          {shownGoalList.map(goalBlock)}
          {upkeep && upkeep.pull_count > 0 && <Text dimColor>  Upkeep · {pullTally(upkeep)}</Text>}
          {shownGoalList.length > 0 && (
            <Box marginTop={1} flexDirection="row" gap={2}>
              <Text dimColor>↵ open goal</Text>
              <Button key="goal-pulls" plain hotkey="p" onPress={listGoalPulls}><Text dimColor>its pull requests</Text></Button>
            </Box>
          )}
        </Box>
      )

      // The pane is the Inbox. PR Verifications and Issues open with /packrat pulls and /packrat issues, and lead back.
      const app = knownApp() ?? repo ?? ''
      const viewName = TABS.find(([key]) => key === tab)![1]
      const inboxCount = items && items.length > 0 ? ` (${items.length})` : ''
      const headerWidth = tab === 'attention' ? 2 + 'Inbox'.length + inboxCount.length : 'b: ‹ Inbox'.length + 5 + viewName.length
      const back = <Button key="back" plain hotkey="b" onPress={() => void show($, 'attention')}><Text dimColor>‹ Inbox</Text></Button>
      // The Goals view says which week its measures run to, and puts the way back on the right.
      const week = ` · week of ${weekOf(now)}`
      const goalsApp = ` · ${goals?.app ?? app}`
      const goalsTitle = 2 + 'Goals'.length + goalsApp.length + week.length + 1 + 'b: ‹ Inbox'.length <= width ? goalsApp + week : week
      const goalsHeaderWidth = 2 + 'Goals'.length + goalsTitle.length
      const isBusy = tab === 'issues' ? isRefreshingIssues : tab === 'attention' ? isReadingAttention : tab === 'goals' ? isRefreshingGoals : isRefreshing

      return (
        <Box flexDirection="column">
          <Box flexDirection="row">
            {tab === 'goals' ? (
              <Box flexDirection="row">
                <Text>
                  <Text>○ </Text>
                  <Text bold>Goals</Text>
                  <Text dimColor>{goalsTitle}</Text>
                </Text>
                {width - goalsHeaderWidth - 'b: ‹ Inbox'.length >= 1 && <Text>{' '.repeat(width - goalsHeaderWidth - 'b: ‹ Inbox'.length)}</Text>}
                {back}
              </Box>
            ) : tab === 'attention' ? (
              <Text>
                {pulse ? <Text color={pulse.tone}>{pulseFrame(state!, now)} </Text> : <Text>  </Text>}
                <Text bold>Inbox</Text>
                <Text dimColor>{inboxCount}</Text>
              </Text>
            ) : (
              <Box flexDirection="row">
                {back}
                <Text dimColor> · </Text>
                <Text bold>{viewName}</Text>
              </Box>
            )}
            {tab !== 'goals' && width - headerWidth - 1 >= app.length && <Text dimColor wrap="truncate-end">{' '.repeat(width - headerWidth - app.length)}{app}</Text>}
          </Box>
          <Text dimColor>{'─'.repeat(width)}</Text>
          {tab === 'issues' ? issuesBody : tab === 'attention' ? attentionBody : tab === 'goals' ? goalsBody : pullsBody}
          {!unconnected && (
            <Box marginTop={1} flexDirection="row" gap={1}>
              <Button key="refresh" label="Refresh" hotkey="r" onPress={() => {
                kept.clear()
                void refreshShown($)
              }} />
              <Text dimColor>{isBusy ? 'checking…' : `checked ${shownAt > 0 ? ago(now - shownAt) : '–'} ago`}</Text>
            </Box>
          )}
        </Box>
      )
    } catch (error) {
      void log($, `render failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      return <Text color="error">Packrat could not draw this pane: {String(error)}. See ~/.config/packrat/pane.log.</Text>
    }
  })
}
