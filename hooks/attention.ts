// What needs the person now, worked out as the morning digest does (Morning::Brief): open issues rated high or
// critical, failed pull requests no agent holds whose issue is, and what a loop ended and left for a person (a fix to
// review, or a decision on an issue rated high or critical). Everything else stays below the surface. No `$`, so tests drive it directly.

import type { Issue, PullAnswer, Tone } from './logic'

export type QueueItem = {
  number: number
  title: string
  app: string
  issues: { id: string; link: string; status: string }[] | null
  failed_checks: { expected?: string | null; instead?: string | null; outcome?: string | null }[] | null
}

// What works the queue (GET /queue's `loop`): the webhook, a /packrat:loop session on a computer, or none. Absent from a
// CLI or API older than it.
export type Loop = {
  kind: 'webhook' | 'local' | 'none'
  state?: 'waiting' | 'working' | 'stopped'
  machine?: string | null
  item?: string | null
  seen_at?: string | null
  sent_at?: string | null
}

export type QueueList = { app: string; waiting: QueueItem[] | null; taken: QueueItem[] | null; loop?: Loop | null }

// The one command that starts a loop, in a terminal tab of its own, in the repository.
export const START_LOOP = 'claude --worktree packloop "/packrat:loop"'

// What the Inbox says of the loop: one line while one runs, or how to start one when it stopped or none runs and
// something waits for it. Null says nothing.
export type LoopLine = { running: boolean; text: string; command: string | null }

export function loopLine(loop: Loop | null | undefined, waiting: number, now: number): LoopLine | null {
  if (!loop) return null
  const on = loop.machine ? ` on ${loop.machine}` : ''
  if (loop.kind === 'webhook') return { running: true, text: 'A cloud session starts for each item.', command: null }
  if (loop.kind === 'local' && loop.state === 'working' && loop.item) return { running: true, text: `A loop${on} is working on ${loop.item}.`, command: null }
  if (loop.kind === 'local' && loop.state === 'waiting') return { running: true, text: `A loop${on} is waiting.`, command: null }
  if (waiting === 0) return null
  const start = 'run this in a terminal tab of its own, in the repository:'
  if (loop.kind === 'local' && loop.seen_at) {
    return { running: false, text: `The loop${on} stopped ${ago(now - Date.parse(loop.seen_at))}. To start it again, ${start}`, command: START_LOOP }
  }
  return { running: false, text: `No loop is running. To start one, ${start}`, command: START_LOOP }
}

function ago(ms: number) {
  const minutes = Math.floor(ms / 60_000)
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`
  if (minutes < 60) return say(Math.max(minutes, 1), 'minute')
  if (minutes < 48 * 60) return say(Math.floor(minutes / 60), 'hour')
  return say(Math.floor(minutes / (24 * 60)), 'day')
}

export type Severity = 'critical' | 'high' | null
export type Kind = 'fix' | 'decision' | 'pull' | 'issue'

export type Item = {
  key: string
  kind: Kind
  severity: Severity
  // What the row says first: "Fix ready", "Your decision", "Didn't work", or the issue's id.
  lead: string
  title: string
  line: string
  // The line "Fix with Claude" or "Add to prompt" puts in the prompt, as the mail's paste box does.
  paste: string | null
  pull: number | null
  issue: string | null
  // The fix a loop opened, as GitHub numbers it.
  fix: number | null
}

export type Level = 'clear' | 'attention' | 'critical'

const HIGH = ['critical', 'high']
// A loop's ending is listed for a week, as the digest's "From Packrat's loops" is.
export const LOOPS_FOR_MS = 7 * 24 * 60 * 60 * 1000

const isHigh = (severity: string | null | undefined): severity is 'critical' | 'high' => HIGH.includes(severity ?? '')

// "PR #401 worked in part: Let an org …" is the issue of #401; the pane names the pull request once.
const pullTitle = (issueTitle: string) => issueTitle.replace(/^PR #\d+\s+(?:did not work|worked in part)\s*:\s*/i, '')

export function plainFailure(check: { expected?: string | null; instead?: string | null; outcome?: string | null } | undefined) {
  if (!check) return ''
  if (check.expected && check.instead) return `Expected ${lower(check.expected)} Instead, ${lower(check.instead)}`
  return check.outcome ?? ''
}

const lower = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text)

const fixNumber = (fix: string | null | undefined) => {
  const found = /^#?(\d+)$/.exec((fix ?? '').trim())
  return found ? Number(found[1]) : null
}

export type Inputs = {
  issues: readonly Issue[]
  queue: QueueList | null
  // `packrat pr show --json` for each pull request an open issue belongs to, by number.
  pulls: ReadonlyMap<number, PullAnswer>
  // Fix pull requests GitHub says were merged or closed, which need no review.
  closedFixes: ReadonlySet<number>
  service: string
  now: number
}

export function attention({ issues, queue, pulls, closedFixes, service, now }: Inputs): Item[] {
  const open = issues.filter(issue => issue.status === 'unresolved')
  const byId = new Map(open.map(issue => [issue.id, issue]))
  const severityOf = (ids: readonly string[]): Severity => {
    const found = ids.map(id => byId.get(id)?.severity).filter(isHigh)
    return found.includes('critical') ? 'critical' : found.length > 0 ? 'high' : null
  }
  const items: Item[] = []
  const covered = new Set<string>()

  for (const [number, answer] of pulls) {
    const ending = answer.queue?.ending
    if (!answer.queue?.ended_at || (ending !== 'fix' && ending !== 'needs_human')) continue
    const ids = (answer.issues ?? []).filter(link => link.link !== 'fixes').map(link => link.id)
    const severity = severityOf(ids)
    const recent = now - Date.parse(answer.queue.ended_at) <= LOOPS_FOR_MS
    const own = open.find(issue => issue.pull === number)
    const about = own?.id ?? ids[0] ?? null
    const title = answer.deploys[0]?.title || (own ? pullTitle(own.title) : `PR #${number}`)
    if (ending === 'fix') {
      const fix = fixNumber(answer.queue.fix)
      if (!recent || fix === null || closedFixes.has(fix)) continue
      items.push({ key: `fix-${number}`, kind: 'fix', severity, lead: 'Fix ready', title: `PR #${number} ${title}`, line: answer.queue.note ?? '', paste: null, pull: number, issue: own?.id ?? null, fix })
    } else {
      // A decision follows its issue's rating, as every other item does, so Not now takes it out.
      if (answer.settled || severity === null) continue
      items.push({ key: `decision-${number}`, kind: 'decision', severity, lead: 'Your decision', title: `PR #${number} ${title}`, line: answer.queue.note ?? '', paste: `Help me decide what to do about PR #${number} in ${service} with Packrat`, pull: number, issue: about, fix: null })
    }
    ids.forEach(id => covered.add(id))
  }

  for (const pull of queue?.waiting ?? []) {
    const ids = (pull.issues ?? []).map(link => link.id)
    const severity = severityOf(ids)
    if (severity === null || items.some(item => item.pull === pull.number)) continue
    items.push({ key: `pull-${pull.number}`, kind: 'pull', severity, lead: "Didn't work", title: `PR #${pull.number} ${pull.title}`, line: plainFailure(pull.failed_checks?.[0]), paste: `Fix PR #${pull.number} in ${service} with Packrat`, pull: pull.number, issue: ids[0] ?? null, fix: null })
    ids.forEach(id => covered.add(id))
  }

  for (const issue of open) {
    if (!isHigh(issue.severity) || covered.has(issue.id)) continue
    items.push({ key: `issue-${issue.id}`, kind: 'issue', severity: issue.severity, lead: issue.id, title: issue.title.replace(/\s+/g, ' '), line: issue.summary ?? '', paste: `Fix ${issue.id} with Packrat`, pull: issue.pull ?? null, issue: issue.id, fix: null })
  }

  const rank = (item: Item) => [item.severity === 'critical' ? 0 : item.severity === 'high' ? 1 : 2, ['fix', 'decision', 'pull', 'issue'].indexOf(item.kind)]
  return items.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)]
    return x[0]! - y[0]! || x[1]! - y[1]!
  })
}

export function level(items: readonly Item[]): Level {
  if (items.some(item => item.severity === 'critical')) return 'critical'
  return items.length > 0 ? 'attention' : 'clear'
}

// The pulse beside the prompt. Its shape carries the state as well as its colour, for a reader who cannot tell red
// from green: hollow when clear, solid when something needs you, a triangle when it is critical. Only a state that
// needs the person moves.
export const PULSE: Record<Level, { tone: Tone; frames: string[]; stepMs: number }> = {
  clear: { tone: 'success', frames: ['○'], stepMs: 0 },
  attention: { tone: 'warning', frames: ['●', '◉'], stepMs: 900 },
  critical: { tone: 'error', frames: ['▲', '△'], stepMs: 400 },
}

export function pulseFrame(state: Level, now: number) {
  const pulse = PULSE[state]
  return pulse.stepMs === 0 ? pulse.frames[0]! : pulse.frames[Math.floor(now / pulse.stepMs) % pulse.frames.length]!
}

// The issues whose pull request the pane reads for a loop's ending: an open issue a pull request opened.
export const pullsToRead = (issues: readonly Issue[]) => [...new Set(issues.filter(issue => issue.status === 'unresolved' && issue.pull).map(issue => issue.pull as number))]

// The empty Inbox: Packrat asleep on the job, with its z's drifting up a step every two seconds.
export const RAT = [
  '         .-"""-.',
  '    ()  /       \\',
  '  =(-.-)         )',
  '   `-^-\'--.__.--\'~~~~~~~~~',
]

// Awake, in a repository Packrat does not watch yet.
export const AWAKE_RAT = RAT.map(line => line.replace('(-.-)', '(o.o)'))

export const RAT_WIDTH = Math.max(...RAT.map(line => line.length))

// Offline: its tail is the cable, and it has come out of the wall.
export const UNPLUGGED_RAT = [...AWAKE_RAT.slice(0, 2), AWAKE_RAT[2]!.replace('(o.o)', '(o.O)'), '   `-^-\'--.__.--\'~~~=[  ]|']

// What the CLI, or Go's resolver under it, says when the network is gone rather than when Packrat refused.
const OFFLINE = /no such host|error connecting to|network is unreachable|connection refused|i\/o timeout|TLS handshake timeout|dial tcp/i

export const isOffline = (said: string) => OFFLINE.test(said)

const SNORES: [number, string][][] = [
  [[2, 'z']],
  [[1, 'z'], [2, 'z']],
  [[0, 'Z'], [1, 'z']],
  [[0, 'Z']],
]
const SNORE_MS = 2_000

// The three rows above the rat, each its column of z's at this moment.
export function snore(now: number) {
  const rows = ['', '', '']
  for (const [row, z] of SNORES[Math.floor(now / SNORE_MS) % SNORES.length]!) rows[row] = ' '.repeat(6 + (2 - row) * 2) + z
  return rows
}
