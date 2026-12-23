/**
 * firestore.rules on the real emulator — the R0 baseline matrix.
 *
 * Every collection × get/list/create/update/delete × ten principals, run against
 * the rules file as it is today (see matrix.ts for what each cell expects and
 * why). A cell marked KR-n is a known risk that R1 closes; CH-n is a planned
 * change. Neither is a pass mark for the behaviour: the test pins what Google
 * would enforce, so the R1 PR shows its effect as flipped expectations.
 *
 * Run: npm run test:rules (needs Java 21 and the Firebase CLI).
 */

import { describe, it, beforeAll, beforeEach, afterAll } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { PRINCIPALS, type Principal } from './fixtures'
import { MATRIX, OPS, type CollectionSpec, type Op } from './matrix'
import { startRulesEnv, reseed, contextFor } from './harness'

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await startRulesEnv()
})

beforeEach(async () => {
  await reseed(env)
})

afterAll(async () => {
  await env?.cleanup()
})

function attempt(spec: CollectionSpec, op: Op, p: Principal): Promise<unknown> {
  const db = contextFor(env, p).firestore()
  const col = db.collection(spec.collection)
  switch (op) {
    case 'get': return col.doc(spec.getId).get()
    case 'list': return col.get()
    case 'create': return col.doc(`new_${p.id}`).set(spec.createData(p.uid))
    case 'update': return col.doc(spec.updateId).update(spec.updateData)
    case 'delete': return col.doc(spec.deleteId).delete()
  }
}

for (const spec of MATRIX) {
  describe(`${spec.collection} (R0)`, () => {
    for (const op of OPS) {
      for (const p of PRINCIPALS) {
        const allowed = spec.allow[op].includes(p.id)
        const codes = spec.notes[op]?.[p.id] ?? []
        const tag = codes.length ? ` [${codes.join(', ')}]` : ''
        it(`${op} · ${p.id} → ${allowed ? 'ALLOW' : 'DENY'}${tag}`, async () => {
          const request = attempt(spec, op, p)
          if (allowed) await assertSucceeds(request)
          else await assertFails(request)
        })
      }
    }
  })
}
