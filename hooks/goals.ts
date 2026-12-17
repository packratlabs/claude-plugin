// What the Goals view shows, worked out from `packrat goals list --json` and `packrat goals show <key> --json`. No `$`,
// so tests drive it directly.

import type { Tone } from './logic'

export type GoalWeek = { week: string; value: number | null; seen: number }
export type Trend = 'moving' | 'flat' | 'away' | 'met' | 'unread'

export type Measure = {
  id: string
  kind: string
  what: string
  target: string | null
  // What production must record before Packrat can read the measure.
  add: string | null
  readable?: boolean
  weeks: GoalWeek[]
  latest: number | null
  trend: Trend
  met?: boolean
}

export type GoalPull = {
  number: number
  title: string
  live_at: string | null
  state: string | null
  measure: string | null
  outcome: string | null
  outcome_result: 'moved' | 'not_moved' | 'cannot_tell' | null
  outcome_note?: string | null
}

export type Goal = {
  goal: string
  id: string
  name: string
  for: string | null
  status: string
  reason?: string | null
  decision_rule: string | null
  focus: boolean
  pull_count: number
  last_pull_at: string | null
  measures: Measure[]
  pulls?: GoalPull[]
}

// The pull requests that named no goal, for a reason, when the answer counts them. The contract does not yet.
export type Upkeep = { pull_count: number; last_pull_at?: string | null }

export type GoalList = { app: string; goals: Goal[]; upkeep?: Upkeep | null }

const KINDS = ['reach', 'success', 'return', 'guardrail']
export const kindName = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1)
export const KIND_WIDTH = Math.max(...KINDS.map(kind => kind.length))

// Each mark carries its meaning before its colour, so flat and met never differ by red and green alone.
export const TRENDS: Record<Trend, { glyph: string; tone: Tone; word: string }> = {
  moving: { glyph: '▲', tone: 'suggestion', word: 'moving' },
  met: { glyph: '✓', tone: 'success', word: 'met' },
  flat: { glyph: '✕', tone: 'warning', word: 'flat' },
  away: { glyph: '✕', tone: 'warning', word: 'away' },
  unread: { glyph: '?', tone: 'subtle', word: 'unread' },
}

export const trendMark = (measure: Measure) => TRENDS[measure.trend] ?? TRENDS.unread

const WORST: Trend[] = ['away', 'flat', 'unread', 'moving', 'met']

// The measure that reads worst, for a goal drawn on one line.
export function worstMeasure(goal: Goal): Measure | null {
  return [...goal.measures].sort((a, b) => WORST.indexOf(a.trend) - WORST.indexOf(b.trend))[0] ?? null
}

export const OUTCOMES: Record<string, { glyph: string; tone: Tone; word: string }> = {
  moved: { glyph: '▲', tone: 'suggestion', word: 'moved' },
  not_moved: { glyph: '✕', tone: 'warning', word: "didn't move" },
  cannot_tell: { glyph: '?', tone: 'subtle', word: "can't tell" },
  '': { glyph: '…', tone: 'subtle', word: 'waiting' },
}

export const outcomeMark = (pull: GoalPull) => OUTCOMES[pull.outcome_result ?? ''] ?? OUTCOMES['']!

const BARS = '▁▂▃▄▅▆▇█'

// One bar a week, scaled between the lowest and highest week; a week that saw nothing is a dot.
export function sparkline(weeks: readonly GoalWeek[]) {
  const values = weeks.filter(week => week.seen > 0 && week.value !== null).map(week => week.value as number)
  const low = Math.min(...values)
  const high = Math.max(...values)
  return weeks
    .map(week => {
      if (week.seen <= 0 || week.value === null) return '·'
      if (high === low) return BARS[3]!
      return BARS[Math.round(((week.value - low) / (high - low)) * (BARS.length - 1))]!
    })
    .join('')
}

// A share (1 or less) as a percent, anything else as a number of at most one decimal.
export function shownValue(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) return '–'
  if (Math.abs(value) <= 1) return `${Math.round(value * 100)}%`
  if (Math.abs(value) >= 100) return String(Math.round(value))
  return String(Math.round(value * 10) / 10)
}

const OPS: Record<string, string> = { '>=': '≥', '<=': '≤', '>': '>', '<': '<', '=': '=', '==': '=' }

// "value >= 0.75" reads "target ≥ 75%"; a condition of another shape is shown as written.
export function targetText(target: string | null) {
  if (!target) return ''
  const found = /^\s*value\s*(>=|<=|==|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*$/.exec(target)
  if (!found) return `target ${target.trim()}`
  return `target ${OPS[found[1]!]} ${shownValue(Number(found[2]))}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function shortDate(iso: string | number) {
  const t = new Date(iso)
  return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`
}

// The Monday the week began on, in UTC, as Packrat counts a goal's weeks.
export function weekOf(now: number) {
  const t = new Date(now)
  const back = (t.getUTCDay() + 6) % 7
  return shortDate(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() - back))
}

export function pullTally(goal: { pull_count: number; last_pull_at?: string | null }) {
  const count = `${goal.pull_count} ${goal.pull_count === 1 ? 'PR' : 'PRs'}`
  return goal.last_pull_at ? `${count} · last ${shortDate(goal.last_pull_at)}` : count
}

// Active goals first, as Packrat orders them; met and dropped ones after, whatever order the answer came in.
export const shownGoals = (list: GoalList) => [...list.goals.filter(goal => goal.status === 'active'), ...list.goals.filter(goal => goal.status !== 'active')]
