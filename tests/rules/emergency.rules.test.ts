/**
 * rules/emergency/er-1.rules and er-2.rules on the real emulator, against the
 * requirements in docs/REFERENCE/emergency-rules.md.
 *
 * Every probe is asked under R-new (firestore.rules), ER-2, ER-1 and R-new again,
 * on one database whose rules are replaced in between, in the order of a return
 * to normal. So one run answers four questions: does each emergency file do what
 * is required, does it ever allow what R-new refuses, is ER-1 the same as R-new
 * for active accounts, and is R-new the same after the round trip.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing'
import type { Variant } from '../../scripts/rulesVerify/contract'
import { emergencyDocs, EVERYONE, hardDeleteProbes, isActiveId, PROBES, REQUIRED, type Emergency, type Probe, type Verdict } from './emergencyProbes'
import { Runner, type Answers } from './emergencyRunner'
import { seedDocs } from './fixtures'
import { MATRIX, OPS } from './matrix'
import { replaceRules, rulesSource, startRulesEnv } from './harness'

let env: RulesTestEnvironment
const seen = {} as Record<'before' | Emergency | 'after', Answers>

const DELETES = hardDeleteProbes(Object.keys({ ...seedDocs(), ...emergencyDocs() }).filter(p => /^(users|folders|dashboards)\/[^/]+$/.test(p)))
const ASKED = [...PROBES, ...DELETES]

beforeAll(async () => {
  env = await startRulesEnv('R-new')
  const runner = new Runner(env)
  for (const [step, variant] of [['before', 'R-new'], ['ER-2', 'ER-2'], ['ER-1', 'ER-1'], ['after', 'R-new']] as [keyof typeof seen, Variant][]) {
    await replaceRules(rulesSource(variant))
    seen[step] = await runner.run(ASKED)
  }
}, 240_000)

afterAll(async () => {
  await env?.cleanup()
})

const groups = [...new Set(ASKED.map(p => p.group))]
const inGroup = (group: string) => ASKED.filter(p => p.group === group)
const table = (probes: Probe[], answer: (p: Probe) => Verdict | undefined) => Object.fromEntries(probes.map(p => [p.name, answer(p)]))
const label = (p: Probe) => `${p.group} · ${p.name}`

describe('the questions themselves', () => {
  it('no two probes share a name, and each was answered four times', () => {
    expect(new Set(ASKED.map(label)).size).toBe(ASKED.length)
    for (const answers of Object.values(seen)) expect(answers.size).toBe(ASKED.length)
  })

  it('the requirement table names every collection of firestore.rules, every operation, and only known principals', () => {
    const inRules = [...rulesSource('R-new').matchAll(/^ {4}match \/([\w-]+)\/\{/gm)].map(m => m[1]).sort()
    expect(Object.keys(REQUIRED).sort()).toEqual(inRules)
    expect(MATRIX.map(s => s.collection).sort()).toEqual(inRules)
    const ids = new Set(EVERYONE.map(p => p.id))
    for (const row of Object.values(REQUIRED)) for (const cells of Object.values(row)) for (const op of OPS) for (const id of cells[op]) expect(ids).toContain(id)
  })
})

describe.each<Emergency>(['ER-1', 'ER-2'])('%s does what is required', (variant) => {
  it.each(groups)('%s', (group) => {
    const probes = inGroup(group)
    expect(table(probes, p => seen[variant].get(p))).toEqual(table(probes, p => p.want[variant]))
  })
})

describe('against R-new, over every probe', () => {
  it.each<Emergency>(['ER-1', 'ER-2'])('%s allows nothing that R-new refuses', (variant) => {
    const wider = ASKED.filter(p => seen[variant].get(p) === 'ALLOW' && seen.before.get(p) === 'DENY')
    expect(wider.map(label)).toEqual([])
    // Not empty words: both files allow something, and R-new refuses something
    expect(ASKED.filter(p => seen[variant].get(p) === 'ALLOW').length).toBeGreaterThan(20)
    expect([...seen.before.values()].filter(v => v === 'DENY').length).toBeGreaterThan(20)
  })

  it('ER-1 answers an active account exactly as R-new does', () => {
    const probes = ASKED.filter(p => isActiveId(p.who.id))
    // The one difference: a user asking for a list of users gets nothing, also when the list is only itself
    const allowed = new Set(['own profile: list, filtered to oneself · user'])
    const other = probes.filter(p => seen['ER-1'].get(p) !== seen.before.get(p)).map(label)
    expect(new Set(other)).toEqual(allowed)
  })

  it('ER-1 leaves an account that is not active its own profile and nothing else', () => {
    const open = ASKED.filter(p => seen['ER-1'].get(p) === 'ALLOW' && !isActiveId(p.who.id) && !p.who.id.startsWith('role_'))
    expect(new Set(open.map(p => p.group))).toEqual(new Set(['own profile: get']))
  })

  it('ER-2 allows no write at all, and beyond one\'s own profile it answers active admins only', () => {
    const open = ASKED.filter(p => seen['ER-2'].get(p) === 'ALLOW')
    expect(open.filter(p => p.writes).map(label)).toEqual([])
    expect(new Set(open.filter(p => p.group !== 'own profile: get').map(p => p.who.id))).toEqual(new Set(['admin']))
  })

  it('R-new → ER-2 → ER-1 → R-new ends where it began', () => {
    expect(ASKED.filter(p => seen.before.get(p) !== seen.after.get(p)).map(label)).toEqual([])
  })
})
