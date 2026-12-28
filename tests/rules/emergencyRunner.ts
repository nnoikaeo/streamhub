/** Asks probes (emergencyProbes.ts) and says what the emulator answered. */

import type { RulesTestContext, RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { setLogLevel } from 'firebase/firestore'
import { emergencyDocs, type AnyPrincipal, type Probe, type Verdict } from './emergencyProbes'
import { contextFor, reseed } from './harness'
import type { Principal } from './fixtures'

// The SDK warns about every refusal, and refusals are most of what is asked here
setLogLevel('silent')

export type Answers = Map<Probe, Verdict>

export class Runner {
  private readonly clients = new Map<string, ReturnType<RulesTestContext['firestore']>>()
  constructor(readonly env: RulesTestEnvironment) {}

  /** One client per principal, kept for the whole file */
  db(who: AnyPrincipal) {
    let db = this.clients.get(who.id)
    if (!db) this.clients.set(who.id, db = contextFor(this.env, who as Principal).firestore())
    return db
  }

  reset = () => reseed(this.env, emergencyDocs())

  /** ALLOW, or DENY when the rules said no. Any other error is a broken probe and is thrown */
  async ask(probe: Probe): Promise<Verdict> {
    try {
      await probe.ask(this.db(probe.who), probe.who)
      return 'ALLOW'
    } catch (error) {
      if ((error as { code?: string }).code === 'permission-denied') return 'DENY'
      throw new Error(`${probe.group} · ${probe.who.id}: ${String(error)}`, { cause: error })
    }
  }

  /**
   * Reads together, writes one by one, each on a fresh database when the write
   * before it went through. `until` stops early, for the mutants.
   */
  async run(probes: Probe[], until?: (probe: Probe, answer: Verdict) => boolean): Promise<Answers> {
    const answers: Answers = new Map()
    await this.reset()
    const reads = probes.filter(p => !p.writes)
    for (let i = 0; i < reads.length; i += 40) {
      const part = reads.slice(i, i + 40)
      const got = await Promise.all(part.map(p => this.ask(p)))
      part.forEach((p, k) => answers.set(p, got[k]!))
      if (until && part.some((p, k) => until(p, got[k]!))) return answers
    }
    for (const p of probes.filter(x => x.writes)) {
      const got = await this.ask(p)
      answers.set(p, got)
      if (until?.(p, got)) return answers
      if (got === 'ALLOW') await this.reset()
    }
    return answers
  }
}
