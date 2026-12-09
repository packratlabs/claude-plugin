// What the pane shows, worked out from `gh pr list` and `packrat pr show --json`. No `$`, so tests drive it directly.

export type Run = { at: string; result: string; evidence: string }

export type Check = {
  id: string
  title: string | null
  what: string
  due_at: string
  // When it will run: the first hourly look after it is due. Older servers do not send it.
  runs_at?: string | null
  closed_at: string | null
  result: string | null
  // Why a failed check did not stop the deploy working; the site shows that check as excused.
  accepted?: string | null
  source: string | null
  // What a closed check found; for one of the day-after review's, what it found that the declared checks did not test.
  outcome?: string | null
  runs: Run[] | null
  // A rule check runs every five minutes until due_at, the end of its window. Older servers send none of these.
  kind?: string | null
  seen?: number | null
  min_seen?: number | null
  // 'failed' or 'broken' while it waits for the analyst to review it.
  review?: string | null
  // Its result arrived since the person last opened its pull request. Only a person's own key gets it.
  new?: boolean
}

export type Deploy = { deployed_at: string; verdict: string | null; title?: string | null }

// An issue a pull request opened, found already open, or fixes. Older servers send none.
export type IssueLink = { id: string; link: 'opened' | 'found' | 'fixes' | 'did not fix'; status: string; fixed_by?: number; check?: string; from?: number }

// analysed is false for an app Packrat does not verify, which a new app is until production reports: its first pull
// request is verified all the same, and says so by the checks it declared.
export type PullAnswer = { app: string; org?: string; pull: number; state: string | null; analysed?: boolean; deploys: Deploy[]; checks: Check[]; declared?: unknown[]; settled?: boolean; issues?: IssueLink[]; unread?: boolean; queue?: LoopRun | null }

// What a loop did with a failed pull request (Loop::Ending): absent until one takes it.
export type LoopRun = { taken_at: string; ended_at: string | null; ending: string | null; note: string | null; fix: string | null }

export type Merged = { number: number; title: string; url: string; mergedAt: string }

// settled is a pull request that did not work with nothing it opened still open: a record, not something to do.
export type Pr = Merged & { app: string | null; org: string | null; state: string | null; deployedAt: number | null; checks: Check[]; declared: number; settled: boolean; issues: IssueLink[]; unread: boolean }

export type Verdict = 'worked' | 'didnt' | 'partly' | 'pending' | 'none'
export type Tone = 'success' | 'error' | 'warning' | 'suggestion' | 'subtle'

export const VERDICTS: Record<Verdict, { glyph: string; tone: Tone; label: string }> = {
  didnt: { glyph: '✗', tone: 'error', label: "didn't work" },
  partly: { glyph: '◐', tone: 'warning', label: 'partly' },
  pending: { glyph: '◷', tone: 'suggestion', label: 'pending' },
  worked: { glyph: '✓', tone: 'success', label: 'worked' },
  none: { glyph: '–', tone: 'subtle', label: 'not verified' },
}

// Analyst::Pulls states, folded into the pane's five.
export function verdict(state: string | null): Verdict {
  switch (state) {
    case 'confirmed':
    case 'fixed':
      return 'worked'
    case 'refuted':
      return 'didnt'
    case 'partly':
      return 'partly'
    case 'pending':
      return 'pending'
    default:
      return 'none'
  }
}

export const LIVE_MS = 60 * 60 * 1000

// How long the pane keeps a settled answer before asking again. Not forever: a later deploy can fix a pull request
// that did not work, or ship it again.
export const SETTLED_MS = 15 * 60 * 1000
const UNSHIPPED_MS = 24 * 60 * 60 * 1000

// An answer that will not change within the minute: a verdict with no check open, or a pull request merged a day
// ago that no deploy has shipped.
export function isSettled(merged: Merged, answer: PullAnswer | null, now: number) {
  if (answer === null) return false
  if (answer.deploys.length === 0) return now - Date.parse(merged.mergedAt) > UNSHIPPED_MS
  return verdict(answer.state) !== 'pending' && answer.checks.every(check => check.closed_at !== null)
}

// A pending pull request past its first hour changes only when a look runs, about once an hour.
export const PENDING_MS = 5 * 60 * 1000

// How long the pane keeps an answer before asking Packrat again: not at all in a deploy's first hour, when the first
// look is minutes away.
export function rereadAfter(merged: Merged, answer: PullAnswer | null, now: number) {
  if (answer === null) return 0
  if (isSettled(merged, answer, now)) return SETTLED_MS
  const first = answer.deploys.map(d => Date.parse(d.deployed_at)).filter(t => !Number.isNaN(t)).sort((a, b) => a - b)[0]
  if (first === undefined || now - first < LIVE_MS) return 0
  return PENDING_MS
}

export type Counts = { failed: number; excused: number; pending: number; passed: number; inconclusive: number }

export const isExcused = (check: Check) => check.result === 'failed' && !!check.accepted

// Closed before checks had results, or withdrawn by a developer.
const isClosedUnjudged = (check: Check) => check.closed_at !== null && (check.result === null || check.result === '')

export function counts(checks: readonly Check[]): Counts {
  const out = { failed: 0, excused: 0, pending: 0, passed: 0, inconclusive: 0 }
  for (const check of checks) {
    if (isClosedUnjudged(check)) continue
    if (isExcused(check)) out.excused += 1
    else if (check.result === 'failed') out.failed += 1
    else if (check.result === 'passed') out.passed += 1
    else if (check.result === 'inconclusive') out.inconclusive += 1
    else out.pending += 1
  }
  return out
}

// A pull request that did not work, whose every issue another pull request then fixed: the pull requests that fixed
// them. The pane counts it as worked and says what fixed it when it is opened.
export function fixedBy(pr: Pr): number[] | null {
  if (!pr.settled) return null
  const own = pr.issues.filter(link => link.link !== 'fixes')
  if (own.length === 0 || !own.every(link => link.fixed_by)) return null
  return [...new Set(own.map(link => link.fixed_by as number))]
}

// The verdict the pane shows: worked for one fixed later.
export const shownVerdict = (pr: Pr): Verdict => (fixedBy(pr) ? 'worked' : verdict(pr.state))

// Settled with an issue closed by hand rather than fixed by a pull request: a record, nothing to do.
export const isClosed = (pr: Pr) => pr.settled && !fixedBy(pr)

export function summary(prs: readonly Pr[]) {
  const parts: { text: string; tone: Tone }[] = []
  for (const v of ['didnt', 'partly', 'pending', 'worked'] as const) {
    const n = prs.filter(pr => shownVerdict(pr) === v && !isClosed(pr)).length
    if (n > 0) parts.push({ text: `${VERDICTS[v].glyph} ${n} ${VERDICTS[v].label}`, tone: VERDICTS[v].tone })
  }
  const closed = prs.filter(isClosed).length
  if (closed > 0) parts.push({ text: `${VERDICTS.didnt.glyph} ${closed} closed`, tone: 'subtle' })
  // An archived pull request has the same glyph, but only one no check settled is counted.
  const unverified = prs.filter(pr => pr.state === 'not_observable').length
  if (unverified > 0) parts.push({ text: `${VERDICTS.none.glyph} ${unverified} ${VERDICTS.none.label}`, tone: VERDICTS.none.tone })
  return parts
}

export function toPr(merged: Merged, answer: PullAnswer | null): Pr {
  const first = answer?.deploys.map(d => Date.parse(d.deployed_at)).filter(t => !Number.isNaN(t)).sort((a, b) => a - b)[0]
  return { ...merged, app: answer?.app ?? null, org: answer?.org ?? null, state: answer?.state ?? null, deployedAt: first ?? null, checks: answer?.checks ?? [], declared: answer?.declared?.length ?? 0, settled: answer?.settled ?? false, issues: answer?.issues ?? [], unread: answer?.unread ?? false }
}

// One line about an issue, in parts the pane draws as text and links, with a verb so it reads one way:
// "opened COLORBOOK-271 · fixed by #596" on the pull request that broke it, "fixes COLORBOOK-271 from #593" on the fix.
export type LinkPart = { text: string } | { issue: string } | { pull: number }

export function issueLinkParts(link: IssueLink): LinkPart[] {
  if (link.link === 'fixes') return [{ text: 'fixes ' }, { issue: link.id }, ...(link.from ? [{ text: ' from ' }, { pull: link.from }] : [])]
  const head: LinkPart[] = [{ text: `${link.link} ` }, { issue: link.id }]
  if (link.fixed_by) return [...head, { text: ' · fixed by ' }, { pull: link.fixed_by }]
  return link.status === 'unresolved' ? head : [...head, { text: ` · ${link.status}` }]
}

// An issue's page on the site, from the app the pull request was read from.
export function linkedIssueUrl(pr: Pr, id: string, site: string) {
  const [service, env] = pr.app?.split('/') ?? []
  if (pr.org === null || service === undefined || env === undefined) return null
  return `${site.replace(/\/+$/, '')}/orgs/${pr.org}/apps/${encodeURIComponent(service)}/${encodeURIComponent(env)}/issues/${encodeURIComponent(id)}`
}

// Another pull request's verification page, in the same app.
export const linkedPullUrl = (pr: Pr, number: number, site: string) => verificationUrl({ ...pr, number, url: pr.url.replace(/\d+$/, String(number)) }, site)

// Packrat has a page for a pull request only once a recorded deploy shipped it; until then it has nothing to verify.
export const deployed = (prs: readonly Pr[]) => prs.filter(pr => pr.deployedAt !== null)

const CREATE = /(^|[;&|(\n])\s*gh\s+pr\s+create(\s|$)/
const WEB = /\s(--web|-w)(\s|$)/
const PULL_URL = /https:\/\/github\.com\/([^/\s"]+\/[^/\s"]+)\/pull\/(\d+)/g

// The pull request a `gh pr create` just opened, read from what the command printed. The last URL is the new one:
// gh prints it at the end, after any it quoted from the body.
export const verifies = (answer: PullAnswer) => answer.analysed !== false || (answer.declared?.length ?? 0) > 0

export function createdPull(command: string, output: string): { repo: string; number: number; url: string } | null {
  if (!CREATE.test(command) || WEB.test(command)) return null
  const found = [...output.matchAll(PULL_URL)].at(-1)
  return found ? { repo: found[1]!, number: Number(found[2]), url: found[0] } : null
}

// What a pull request that has not deployed says under its title.
export function waitingLine(pr: Pr) {
  // Before its deploy a pull request's checks are only declared: they become checks when the deploy is recorded.
  const count = pr.checks.length || pr.declared
  return `waiting for deploy${count === 0 ? '' : ` · ${count} ${count === 1 ? 'check' : 'checks'}`}`
}

// A check with no title is named by its first sentence, after the pull request and commit it opens with.
export function checkName(check: Check) {
  if (check.title) return check.title
  const what = check.what.replace(/\s+/g, ' ').trim().replace(/^(?:PR\s*)?#\d+\s*(?:\([0-9a-f]{7,40}\)\s*)?[,;:–—-]?\s*/i, '')
  const name = (/^.+?(?:[.:](?=\s)|$)/.exec(what)?.[0] ?? '').replace(/[.:]$/, '').trim()
  return name ? name[0]!.toUpperCase() + name.slice(1) : check.id
}

export function checkGlyph(check: Check): { glyph: string; tone: Tone } {
  if (isExcused(check)) return { glyph: '⊘', tone: 'subtle' }
  // A rule check that failed is open until the analyst reviews it, and is shown as pending until then.
  if (check.kind && check.closed_at === null) return { glyph: VERDICTS.pending.glyph, tone: VERDICTS.pending.tone }
  if (isClosedUnjudged(check)) return { glyph: '•', tone: 'subtle' }
  switch (check.result) {
    case 'passed':
      return { glyph: '✓', tone: 'success' }
    case 'failed':
      return { glyph: '✗', tone: 'error' }
    case 'inconclusive':
      return { glyph: '?', tone: 'warning' }
    default:
      return { glyph: VERDICTS.pending.glyph, tone: VERDICTS.pending.tone }
  }
}

// The day a closed check last ran, or when an open one runs.
export function checkWhen(check: Check, now: number) {
  if (check.closed_at === null) return due(check, now)
  const runs = check.runs ?? []
  return day(runs[runs.length - 1]?.at ?? check.closed_at)
}

export function lastEvidence(check: Check) {
  const runs = check.runs ?? []
  return runs[runs.length - 1]?.evidence ?? null
}

// process.run's timeout reads `$.process.run(gh) aborted: still running after 30000ms`, which names no command.
export function stalled(command: string, error: unknown) {
  const ms = /still running after (\d+)ms/.exec(String(error))?.[1]
  return ms ? `${command} did not finish in ${Number(ms) / 1000}s` : `${command}: ${String(error)}`
}

export function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

// Coarser the further off it is: minutes within the hour, hours and minutes within six, then hours alone.
export function until(ms: number) {
  const m = Math.max(1, Math.ceil(ms / 60_000))
  if (m < 60) return `${m}m`
  if (m < 6 * 60) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
  return `${Math.round(m / 60)}h`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function day(iso: string) {
  const t = new Date(iso)
  return `${t.getDate()} ${MONTHS[t.getMonth()]}`
}

export function due(check: Check, now: number) {
  if (check.kind) return progress(check)
  const runs = check.runs_at ?? check.due_at
  const at = Date.parse(runs)
  if (Number.isNaN(at)) return ''
  if (at <= now) return 'next look'
  if (at - now < 24 * 3600 * 1000) return `in ${until(at - now)}`
  return day(runs)
}

// An open rule check says nothing beside its pending glyph, unless it waits for review.
export function progress(check: Check) {
  return check.review ? 'to review' : ''
}

// The widest a check's time can be: 'in 14h 04m'.
export const WHEN_WIDTH = 10

export function fit(text: string, width: number) {
  if (width <= 1) return ''
  return text.length > width ? text.slice(0, width - 1) + '…' : text.padEnd(width)
}

// The pull request's page on the site, or GitHub's when the org or app is not known.
export function verificationUrl(pr: Pr, site: string) {
  const [service, env] = pr.app?.split('/') ?? []
  const org = pr.org
  if (org === null || service === undefined || env === undefined) return pr.url
  const app = `${encodeURIComponent(service)}/${encodeURIComponent(env)}`
  return `${site.replace(/\/+$/, '')}/orgs/${org}/apps/${app}/pulls/${pr.number}`
}

// A check's own page on the site, or nothing when the org or app is not known.
export function checkUrl(pr: Pr, check: Check, site: string) {
  const [service, env] = pr.app?.split('/') ?? []
  if (pr.org === null || service === undefined || env === undefined) return null
  return `${site.replace(/\/+$/, '')}/orgs/${pr.org}/apps/${encodeURIComponent(service)}/${encodeURIComponent(env)}/checks/${encodeURIComponent(check.id)}`
}

export const NO_CHECKS = 'No checks.'

// One row of `packrat issues --json`: an error issue, or one the analyst raised (`kind` `detected`).
export type Issue = {
  id: string
  kind: string
  title: string
  culprit: string | null
  status: string
  substatus: string | null
  severity: string | null
  summary: string | null
  events: number
  users: number
  last_seen: string | null
  environment?: string
  state?: string
  normal?: boolean
  errors?: string[]
  pull?: number | null
  reasons?: string[]
  // It opened, changed status or got an analyst update since the person last opened it.
  unread?: boolean
}

export type IssueList = { app: string; org?: string; period: string; issues: Issue[] }

export const SEVERITIES: Record<string, { glyph: string; tone: Tone; label: string }> = {
  critical: { glyph: '▲', tone: 'error', label: 'critical' },
  high: { glyph: '▲', tone: 'warning', label: 'high' },
  '': { glyph: '·', tone: 'subtle', label: 'unrated' },
  low: { glyph: '▽', tone: 'subtle', label: 'low' },
}

export const severityMark = (issue: Issue) => SEVERITIES[issue.severity ?? ''] ?? SEVERITIES['']!

export function issueSummary(issues: readonly Issue[]) {
  const parts: { text: string; tone: Tone }[] = []
  for (const key of ['critical', 'high', 'low', '']) {
    const n = issues.filter(issue => (issue.severity ?? '') === key).length
    if (n > 0) parts.push({ text: `${SEVERITIES[key]!.glyph} ${n} ${SEVERITIES[key]!.label}`, tone: SEVERITIES[key]!.tone })
  }
  return parts
}

// What the row says on its right: the counts, and the substatus when it is news.
export function issueTally(issue: Issue) {
  // Not `new`: the row's chip says that, and means new to the person rather than to the app.
  const tag = issue.substatus === 'regressed' || issue.substatus === 'escalating' ? `${issue.substatus} · ` : ''
  const users = issue.users > 0 ? ` · ${issue.users} ${issue.users === 1 ? 'user' : 'users'}` : ''
  return `${tag}${issue.events} ev${users}`
}

// The lines under an open issue: what the analyst wrote, where it happened, and why it ranks where it does.
// Text broken at spaces into lines of at most width, so each can carry the rail; a longer word is cut.
export function wrap(text: string, width: number) {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line)
      line = ''
    }
    line = line ? `${line} ${word}` : word.slice(0, width)
  }
  if (line) lines.push(line)
  return lines
}

export function issueDetails(issue: Issue) {
  return issue.summary ? [issue.summary] : []
}

// An error issue is one service's across every environment; its page is one environment's.
export function issueUrl(issue: Issue, list: { app: string; org?: string }, env: string, site: string) {
  const service = list.app.split('/')[0]
  if (!list.org || !service) return null
  const app = `${encodeURIComponent(service)}/${encodeURIComponent(issue.environment || env)}`
  return `${site.replace(/\/+$/, '')}/orgs/${list.org}/apps/${app}/issues/${encodeURIComponent(issue.id)}`
}

// What Add to prompt writes: the ID at the cursor, spaced from the words beside it.
export function issueMention(id: string, box: { text: string; cursor: number }): { text: string; mode: 'insert' } {
  const before = box.text.slice(0, box.cursor)
  const after = box.text.slice(box.cursor)
  return { text: `${/\S$/.test(before) ? ' ' : ''}${id}${/^\S/.test(after) ? ' ' : ''}`, mode: 'insert' }
}

// A tab's label, with how many of its rows changed since the person last opened them.
export const tabLabel = (label: string, unread: number) => (unread > 0 ? `${label} (${unread})` : label)

// The chip after the number of a row that changed since the person last opened it.
export const NEW_CHIP = ' new '
