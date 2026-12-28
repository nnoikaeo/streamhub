/**
 * The emergency rules broken on purpose, one change at a time, on the emulator.
 * Each change has to be noticed by the probes that the real files pass. One that
 * is not noticed is a hole in the tests, whatever they say about the real files.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { PROBES, type Emergency, type Probe } from './emergencyProbes'
import { Runner } from './emergencyRunner'
import { replaceRules, rulesSource, startRulesEnv } from './harness'

let env: RulesTestEnvironment
let runner: Runner
beforeAll(async () => {
  env = await startRulesEnv('ER-2')
  runner = new Runner(env)
})
afterAll(async () => {
  await env?.cleanup()
})

/** `in` limits the change to one match block */
interface Mutant { name: string, in?: string, from: string, to: string }
const READ_ACTIVE = 'allow read: if isActive();'
const WRITE_ADMIN = 'allow write: if isActiveAdmin();'
const DELETE_CLOSED = 'allow delete: if false;'
const refs = ['companies', 'regions', 'groups', 'tags']
const six = ['companies', 'regions', 'folders', 'groups', 'dashboards']

const MUTANTS: Record<Emergency, Mutant[]> = {
  'ER-1': [
    { name: 'no active check anywhere', from: `return isSignedIn() && me().get('isActive', false) == true;`, to: 'return isSignedIn();' },
    { name: 'a missing isActive counts as active', from: `get('isActive', false) == true`, to: `get('isActive', true) == true` },
    { name: 'only the value false is inactive', from: `get('isActive', false) == true`, to: `get('isActive', true) != false` },
    { name: 'the text "true" is active as well', from: `me().get('isActive', false) == true`, to: `string(me().get('isActive', false)) == 'true'` },
    { name: 'admin by role alone', from: `return isActive() && me().role == 'admin';`, to: `return isSignedIn() && me().role == 'admin';` },
    { name: 'moderator by role alone', from: `return isActive() && me().role == 'moderator';`, to: `return isSignedIn() && me().role == 'moderator';` },
    { name: 'any active account is a moderator', from: `return isActive() && me().role == 'moderator';`, to: 'return isActive();' },
    { name: 'users: own profile not readable', in: 'users', from: '(isSignedIn() && request.auth.uid == uid) || ', to: '' },
    { name: 'users: every signed-in account reads every profile', in: 'users', from: 'request.auth.uid == uid', to: 'true' },
    { name: 'users: listed by every active account', in: 'users', from: 'allow list: if isActiveAdmin() || isActiveModerator();', to: 'allow list: if isActive();' },
    { name: 'users: a list filtered to oneself is open', in: 'users', from: 'allow list: if ', to: 'allow list: if (isSignedIn() && request.auth.uid == uid) || ' },
    { name: 'users: moderators read nobody', in: 'users', from: ' || isActiveModerator();\n      allow list', to: ';\n      allow list' },
    { name: 'users: create opens', in: 'users', from: 'allow create: if false;', to: 'allow create: if isActiveAdmin();' },
    { name: 'users: one creates one\'s own profile', in: 'users', from: 'allow create: if false;', to: 'allow create: if isSignedIn() && request.auth.uid == uid;' },
    { name: 'users: isActive may change', in: 'users', from: `isActiveAdmin() &&\n        !request.resource.data.diff(resource.data).affectedKeys().hasAny(['isActive'])`, to: 'isActiveAdmin()' },
    { name: 'users: changedKeys instead of affectedKeys, so isActive can be added or removed', in: 'users', from: 'affectedKeys()', to: 'changedKeys()' },
    { name: 'users: moderators update', in: 'users', from: 'allow update: if isActiveAdmin()', to: 'allow update: if (isActiveAdmin() || isActiveModerator())' },
    ...['users', 'folders', 'dashboards'].map(c => ({ name: `${c}: delete opens for admins`, in: c, from: DELETE_CLOSED, to: 'allow delete: if isActiveAdmin();' })),
    ...['folders', 'dashboards', ...refs].map(c => ({ name: `${c}: read needs a sign-in only`, in: c, from: READ_ACTIVE, to: 'allow read: if isSignedIn();' })),
    ...refs.map(c => ({ name: `${c}: every active account writes`, in: c, from: WRITE_ADMIN, to: 'allow write: if isActive();' })),
    ...refs.map(c => ({ name: `${c}: nobody writes`, in: c, from: WRITE_ADMIN, to: 'allow write: if false;' })),
    { name: 'folders: a moderator creates root folders', in: 'folders', from: ' && request.resource.data.parentId != null', to: '' },
    { name: 'folders: a moderator updates every folder', in: 'folders', from: ' && isManagedFolder(folderId)', to: '' },
    { name: 'folders: the grandparent does not count', from: '(f.parentId != null &&\n          get(', to: '(false && f.parentId != null &&\n          get(' },
    { name: 'folders: the parent does not count', from: '(f.parentId != null && isAssignedFolder(f.parentId))', to: 'false' },
    { name: 'dashboards: a moderator updates every dashboard', in: 'dashboards', from: ' && isManagedFolder(resource.data.folderId)', to: '' },
    { name: 'dashboards: the scope is read from the new folder', in: 'dashboards', from: 'isManagedFolder(resource.data.folderId)', to: 'isManagedFolder(request.resource.data.folderId)' },
    { name: 'dashboards: every active account creates', in: 'dashboards', from: 'allow create: if isActiveAdmin() || isActiveModerator();', to: 'allow create: if isActive();' },
    { name: 'invitations: readable by email without a profile', in: 'invitations', from: '(isActive() && resource', to: '(isSignedIn() && resource' },
    { name: 'invitations: readable by every active account', in: 'invitations', from: ' && resource.data.email == request.auth.token.email', to: '' },
    { name: 'invitations: write opens', in: 'invitations', from: 'allow write: if false;', to: WRITE_ADMIN },
    { name: 'audit-log: moderators read it', in: 'audit-log', from: 'allow read: if isActiveAdmin();', to: 'allow read: if isActiveAdmin() || isActiveModerator();' },
    { name: 'audit-log: write opens', in: 'audit-log', from: 'allow write: if false;', to: WRITE_ADMIN },
    { name: 'a last match opens every collection to active accounts', from: 'match /users/{uid} {', to: 'match /{path=**} { allow read: if isActive(); }\n    match /users/{uid} {' },
  ],
  'ER-2': [
    { name: 'no active check', from: ` && me.get('isActive', false) == true`, to: '' },
    { name: 'a missing isActive counts as active', from: `get('isActive', false)`, to: `get('isActive', true)` },
    { name: 'only the value false is inactive', from: `me.get('isActive', false) == true`, to: `me.get('isActive', true) != false` },
    { name: 'no role check', from: ` && me.role == 'admin'`, to: '' },
    { name: 'moderators as well', from: `me.role == 'admin'`, to: `me.role in ['admin', 'moderator']` },
    { name: 'users: own profile not readable', in: 'users', from: '(request.auth != null && request.auth.uid == uid) || ', to: '' },
    { name: 'users: every signed-in account reads every profile', in: 'users', from: ' && request.auth.uid == uid', to: '' },
    { name: 'users: a list filtered to oneself is open', in: 'users', from: 'allow list: if isActiveAdmin();', to: 'allow list: if isActiveAdmin() || request.auth.uid == uid;' },
    { name: 'users: update opens for admins', in: 'users', from: 'allow write: if false;', to: 'allow update: if isActiveAdmin();' },
    { name: 'users: update opens for oneself', in: 'users', from: 'allow write: if false;', to: 'allow update: if request.auth.uid == uid;' },
    ...['users', ...six].map(c => ({ name: `${c}: delete opens for admins`, in: c, from: 'allow write: if false;', to: 'allow delete: if isActiveAdmin();' })),
    ...six.map(c => ({ name: `${c}: create opens for admins`, in: c, from: 'allow write: if false;', to: 'allow create: if isActiveAdmin();' })),
    ...six.map(c => ({ name: `${c}: update opens for admins`, in: c, from: 'allow write: if false;', to: 'allow update: if isActiveAdmin();' })),
    ...six.map(c => ({ name: `${c}: every signed-in account reads`, in: c, from: 'allow read: if isActiveAdmin();', to: 'allow read: if request.auth != null;' })),
    ...six.map(c => ({ name: `${c}: not readable for the admin`, in: c, from: 'allow read: if isActiveAdmin();', to: 'allow read: if false;' })),
    ...['tags', 'invitations', 'audit-log'].flatMap(c => [
      { name: `${c}: read opens for admins`, in: c, from: 'allow read, write: if false;', to: 'allow read: if isActiveAdmin();' },
      { name: `${c}: write opens for admins`, in: c, from: 'allow read, write: if false;', to: 'allow write: if isActiveAdmin();' },
    ]),
    { name: 'a last match opens every collection to the admin', from: 'match /users/{uid} {', to: 'match /{path=**} { allow read: if isActiveAdmin(); }\n    match /users/{uid} {' },
  ],
}

function apply(source: string, m: Mutant): string {
  const start = m.in ? source.indexOf(`match /${m.in}/{`) : 0
  const end = m.in ? source.indexOf('\n    }\n', start) : source.length
  const part = source.slice(start, end)
  if (start < 0 || part.split(m.from).length !== 2) throw new Error(`"${m.name}": the text to change is not there exactly once`)
  return source.slice(0, start) + part.replace(m.from, () => m.to) + source.slice(end)
}

/** The same probes in another order: those about the changed collection first */
const ordered = (m: Mutant): Probe[] =>
  m.in ? [...PROBES].sort((a, b) => Number(b.group.startsWith(m.in!)) - Number(a.group.startsWith(m.in!))) : PROBES

describe.each<Emergency>(['ER-1', 'ER-2'])('%s, broken on purpose', (variant) => {
  it('control: the file as it is passes every probe', async () => {
    await replaceRules(rulesSource(variant))
    const answers = await runner.run(PROBES)
    expect(PROBES.filter(p => answers.get(p) !== p.want[variant]).map(p => `${p.group} · ${p.name}`)).toEqual([])
  }, 60_000)

  it.each(MUTANTS[variant])('noticed: $name', async (mutant) => {
    await replaceRules(apply(rulesSource(variant), mutant))
    const wrong: string[] = []
    await runner.run(ordered(mutant), (p, answer) => {
      if (answer !== p.want[variant]) wrong.push(`${p.group} · ${p.name}: ${answer}`)
      return wrong.length > 0
    })
    expect(wrong.length, 'no probe noticed it').toBeGreaterThan(0)
  }, 60_000)
})
