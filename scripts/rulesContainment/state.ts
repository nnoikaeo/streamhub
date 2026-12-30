/**
 * What the server API was at one moment of the round, from what was written down then. A later good
 * reading never undoes a loss: only an approved operation and a new proof do.
 */

import { CLOSED_ANSWER, stop, type EventKind } from './contract'
import { at, type Approval, type Approvals, type Check, type Reading, type RoundEvent, type RoundRecord, type Seen, type Targets } from './inputs'

export interface World { targets: Targets, approval: Approval, approvals: Approvals, record: RoundRecord }

/** A reading, or a traffic check that passed: it says where the traffic was, and nothing else */
type Observed = Reading | (Seen & { trafficOnly: true })

const checkOf = (r: RoundRecord, x: Reading) => r.checks.find(c => c.id === x.controls)
const onOnly = (x: Seen, revision: string) => x.traffic.length === 1 && x.traffic[0]!.percent === 100 && x.traffic[0]!.revision === revision
const isClosing = ({ targets: t }: World, x: Seen) => t.closing !== null && x.traffic[0]?.revision === t.closing
const onClosing = ({ targets: t }: World, x: Seen) => t.closing !== null && onOnly(x, t.closing)

/**
 * What one reading shows, against the owner's register, or null.
 * `floor`: the last thing that ended earlier evidence. A reading at that same moment cannot be placed and does not count.
 * `from`: the reading and the accounts must also be later than this. The controls check need not: once in the round, after `floor`.
 */
export function shows(w: World, x: Reading | undefined, floor: bigint, from = floor): 'closed' | 'safe' | null {
  const { targets: t, approval: a, record: r } = w
  if (!x || at(x.readAt) <= from) return null
  if (onClosing(w, x)) return x.hosting === CLOSED_ANSWER && x.direct === CLOSED_ANSWER && x.livez === 200 ? 'closed' : null
  // Neither of the two approved revisions: nothing is known about it, whatever it answers
  if (!onOnly(x, t.serving)) return null
  const c = checkOf(r, x)
  const controls = c?.check === 'controls' && c.result === 'passed' && c.finishedAt !== null && c.revision === t.serving
    && at(c.startedAt) > floor && at(c.startedAt) >= at(a.roundStartedAt) && at(c.startedAt) <= at(c.finishedAt) && at(c.finishedAt) <= at(x.readAt)
  const held = x.held.map(h => h.account).sort().join('\n') === [...a.heldAccounts].sort().join('\n')
    && x.held.every(h => h.state === 'disabled' && at(h.readAt) > from && at(h.readAt) <= at(x.readAt))
  return controls && held ? 'safe' : null
}

export type ApiState = 'unread' | 'closing' | 'closed' | 'reopening' | 'safe' | 'must-close' | 'unresolved' | 'declined'
export interface Api { state: ApiState, floor: bigint, closedBy?: 'before-this-round' | 'approved-operation', reopenedWhileUnresolved?: boolean }

/** What was written down decides. Whether a proof holds is asked elsewhere */
export function next(s: ApiState, e: { what: EventKind, closingReady: boolean }): ApiState {
  if (s === 'unresolved' || s === 'declined') return s
  switch (e.what) {
    case 'evidence-lost': case 'found-unsafe': return e.closingReady ? 'must-close' : 'unresolved'
    case 'close-started': return 'closing'
    case 'close-proven': return s === 'closing' || s === 'closed' || s === 'unread' ? 'closed' : stop('CLOSE_WITHOUT_OPERATION')
    // Trying to close uses up an approval, so the attempt has to be written down before its failure
    case 'close-failed': return s === 'closing' ? 'unresolved' : stop('CLOSE_WITHOUT_OPERATION')
    case 'owner-declined': return s === 'must-close' ? 'declined' : stop('API_EVENTS_INVALID')
    case 'reopen-started': return s === 'closed' ? 'reopening' : stop('API_EVENTS_INVALID')
    // Reading it safe again does not replace closing it, and it cannot be safe while it is closed
    case 'safe-proven': return s === 'must-close' ? s : s === 'closed' || s === 'closing' ? stop('API_EVENTS_INVALID') : 'safe'
  }
}

export const isLoss = (e: { what: EventKind }) => e.what === 'evidence-lost' || e.what === 'found-unsafe'

/**
 * What a check that did not pass does to the API state of that moment.
 *   loss   it takes away what is relied on, or shows the API serving without its controls. An event has to say so
 *   floor  nothing was proven yet, so nothing is lost: what is older no longer proves anything, a newer proof can
 *   null   the state does not rest on it
 */
export function weigh({ targets: t }: Pick<World, 'targets'>, c: Check, s: ApiState): 'loss' | 'floor' | null {
  if (c.revision === t.serving && (c.check === 'controls' || c.check === 'traffic')) {
    if (s === 'safe') return 'loss'
    if (s === 'unread' || s === 'reopening') return c.check === 'controls' && c.result === 'failed' ? 'loss' : 'floor'
  }
  if (t.closing !== null && c.revision === t.closing && c.check === 'traffic') return s === 'closed' ? 'loss' : s === 'unread' || s === 'closing' ? 'floor' : null
  return null
}

const observedIn = (r: RoundRecord): Observed[] => [...r.readings,
  ...r.checks.flatMap(c => c.check === 'traffic' && c.result === 'passed' && c.finishedAt !== null ? [{ id: c.id, readAt: c.finishedAt, traffic: [{ revision: c.revision, percent: 100 }], held: [], trafficOnly: true as const }] : [])]
/**
 * Every account by its own clock. A reading only collects what was read of the accounts, at one time or
 * at several and before the reading itself, so the time of the reading says nothing about their order.
 */
const accountsIn = (r: RoundRecord) => r.readings.flatMap(x => x.held.map(h => ({ account: h.account, state: h.state, t: at(h.readAt), reading: x.id })))
type Account = ReturnType<typeof accountsIn>[number]
/** On, after it was seen off. Turning it off again does not undo that */
const cameOn = (accounts: readonly Account[], h: Account) => h.state === 'enabled'
  && accounts.some(g => g.account === h.account && g.state === 'disabled' && g.t < h.t)
/** One account read both off and on at one moment: no order, so nothing may depend on one */
export const accountsAmbiguous = (r: RoundRecord): boolean => {
  const accounts = accountsIn(r)
  return accounts.some(h => h.state === 'enabled' && accounts.some(g => g.account === h.account && g.state === 'disabled' && g.t === h.t))
}
/** The losses written down directly after `t`, nothing else in between, that name `id` */
function namedNext(r: RoundRecord, id: string, t: bigint): boolean {
  for (const e of r.events) if (at(e.at) >= t) {
    if (!isLoss(e)) return false
    if (e.ref === id) return true
  }
  return false
}
/** The evidence a loss names shows by itself that the closing revision does not have all the traffic */
const showsLeft = (w: World, observed: Observed[], ref: string | null) => observed.some(x => x.id === ref && !onClosing(w, x))
  || w.record.checks.some(c => c.id === ref && c.check === 'traffic' && c.revision === w.targets.closing && c.result === 'failed')
/** Only what one reading can contradict by itself: where the traffic goes, what the server answers, which accounts are held */
function agrees({ targets: t, approval: a }: World, x: Observed, s: 'closed' | 'safe'): boolean {
  const revision = s === 'closed' ? t.closing : t.serving
  if (revision === null || !onOnly(x, revision)) return false
  if ('trafficOnly' in x) return true
  return s === 'closed' ? x.hosting === CLOSED_ANSWER && x.direct === CLOSED_ANSWER && x.livez === 200 : x.held.every(h => h.state === 'disabled' && a.heldAccounts.includes(h.account))
}

/** The state at `until`, or at the end of the record */
export function apiAt(w: World, until: bigint | null): Api {
  const { record: r, targets } = w
  let api: Api = { state: 'unread', floor: at(w.approval.roundStartedAt) - 1n }
  const history: { since: bigint, api: Api }[] = []
  const observed = observedIn(r)
  const accounts = accountsIn(r)
  /** Every check that did not pass, whether or not a reading points at it */
  let bad = r.checks.filter(c => c.result === 'failed' || c.result === 'unknown')
  /** One loss names one check. What hit at the same time waits here, and nothing else may be written down before each has its own */
  let owed: Check[] = []
  const explain = (t: bigint | null, e: RoundEvent | null) => {
    const loss = e !== null && isLoss(e) ? e : null
    if (owed.length) {
      if (!loss || !owed.some(c => c.id === loss.ref)) stop('CHECK_UNEXPLAINED')
      owed = owed.filter(c => c.id !== loss!.ref)
    }
    const due = bad.filter(c => t === null || at(c.finishedAt!) <= t)
    bad = bad.filter(c => !due.includes(c))
    for (const c of due) if (weigh(w, c, api.state) === 'floor' && at(c.finishedAt!) > api.floor) api = { ...api, floor: at(c.finishedAt!) }
    const hit = due.filter(c => weigh(w, c, api.state) === 'loss')
    if (hit.length && !hit.some(c => c.id === loss?.ref)) stop('CHECK_UNEXPLAINED')
    owed.push(...hit.filter(c => c.id !== loss?.ref))
  }

  let last: bigint | null = null
  for (const e of r.events) {
    const t = at(e.at)
    if (until !== null && t > until) break
    // Equal times have no order, so no answer may depend on one
    if (last !== null && t <= last) stop('API_ORDER_AMBIGUOUS')
    last = t
    explain(t, e)
    const state = next(api.state, e)
    let since = t
    let closedBy = api.closedBy
    if ((e.what === 'close-proven' || e.what === 'safe-proven') && state !== 'unresolved' && state !== 'declined') {
      const x = r.readings.find(y => y.id === e.ref) ?? stop('PROOF_WITHOUT_READING')
      const proven = at(x.readAt)
      // Nothing proven yet, and a held account was still on: the controls check that counts is one made after that
      if (e.what === 'safe-proven') {
        for (const y of r.readings) if (at(y.readAt) < proven && at(y.readAt) > api.floor && y.held.some(h => h.state === 'enabled')) api = { ...api, floor: at(y.readAt) }
        // Also when it was only collected later
        for (const h of accounts) if (h.state === 'enabled' && h.t < proven && h.t > api.floor) api = { ...api, floor: h.t }
      }
      if (proven > t || shows(w, x, api.floor) !== (e.what === 'close-proven' ? 'closed' : 'safe')) stop('PROOF_NOT_SHOWN')
      // The state holds from the reading, not from when it was written down: what was read in between counts too
      since = proven
      if (e.what === 'close-proven' && api.state === 'unread') {
        // Closed before the round needs no approval of this round. Seen open in this round, somebody closed it
        if (observed.some(y => at(y.readAt) < proven && !(y.traffic.length === 1 && y.traffic[0]!.revision === targets.closing))
          || r.checks.some(c => c.check === 'controls' && c.revision === targets.serving && c.result === 'passed' && at(c.finishedAt!) < proven)) stop('CLOSE_WITHOUT_OPERATION')
        closedBy = 'before-this-round'
      }
      // The other way round: seen on another revision in this round, somebody moved it, and no approval says who
      if (e.what === 'safe-proven' && api.state === 'unread' && observed.some(y => at(y.readAt) < proven && !onOnly(y, targets.serving))) stop('MOVE_WITHOUT_OPERATION')
    }
    // An account came on while the API was closed. Closing the account again does not bring the way back
    if (e.what === 'reopen-started' && accounts.some(h => h.t <= t && cameOn(accounts, h))) stop('ACCOUNT_REOPENED')
    if (e.what === 'close-started') closedBy = 'approved-operation'
    const ends = isLoss(e) || e.what === 'close-started' || e.what === 'reopen-started'
    api = {
      state, floor: ends ? t : api.floor, closedBy,
      reopenedWhileUnresolved: api.reopenedWhileUnresolved || (e.what === 'reopen-started' && (api.state === 'unresolved' || api.state === 'declined')),
    }
    history.push({ since, api })
  }
  explain(until, null)

  const stateAt = (t: bigint) => history.filter(k => k.since <= t).at(-1)?.api.state
  // Somebody read it differently and wrote no event down: the state above is not to be believed
  for (const x of observed) {
    const t = at(x.readAt)
    if (until !== null && t > until) continue
    const s = stateAt(t)
    if ((s === 'closed' || s === 'safe') && !agrees(w, x, s)) stop('READING_UNEXPLAINED')
    // Traffic that left the closing revision without a reopening was moved by somebody, and a loss has to name what shows it
    const explained = (e: RoundEvent) => (isLoss(e) && showsLeft(w, observed, e.ref)) || e.what === 'reopen-started'
    if (s && !onClosing(w, x)
      && observed.some(y => at(y.readAt) < t && onClosing(w, y) && !r.events.some(e => explained(e) && at(e.at) >= at(y.readAt) && at(e.at) <= t))
      && !r.events.some(e => isLoss(e) && e.ref === x.id)) stop('READING_UNEXPLAINED')
    // Before the first proof and while reopening nothing can be lost, but this is "found unsafe": a revision nobody approved, or a held account that is on
    if ((!s || s === 'unread' || s === 'reopening')
      && (x.traffic.some(p => p.percent > 0 && p.revision !== targets.serving && p.revision !== targets.closing) || (s === 'reopening' && x.held.some(h => h.state === 'enabled')))
      && !namedNext(r, x.id, t)) stop('READING_UNEXPLAINED')
  }
  // The same for each account at the moment it was read, however late that was collected
  for (const h of accounts) {
    if (h.state !== 'enabled' || (until !== null && h.t > until)) continue
    const s = stateAt(h.t)
    if ((s === 'safe' || s === 'reopening' || ((!s || s === 'unread') && cameOn(accounts, h))) && !namedNext(r, h.reading, h.t)) stop('READING_UNEXPLAINED')
  }
  return api
}

/** Seconds from each piece of evidence to the moment it is used at. Shown to the owner, never judged: no limit is decided */
export function ages(w: World, id: string | null, to: bigint) {
  const x = w.record.readings.find(r => r.id === id)
  if (!x) return null
  const seconds = (t: string) => Number((to - at(t)) / 1_000_000_000n)
  const c = isClosing(w, x) ? undefined : checkOf(w.record, x)
  return { reading: seconds(x.readAt), controls: c?.finishedAt ? seconds(c.finishedAt) : null, held: !isClosing(w, x) && x.held.length ? Math.max(...x.held.map(h => seconds(h.readAt))) : null }
}
