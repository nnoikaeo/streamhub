/**
 * What the production workflow refuses (CR-576-01 to 05). Every case runs the
 * real steps of deploy.yml in a sandbox; see fixtures/deployWorkflow.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT, PUBLIC_ENV, SENTINEL, Sandbox, credential, stepsOf } from './fixtures/deployWorkflow'
import type { Answer } from './fixtures/deployWorkflow'

const CHECK = 'Check source, page and target'
const DEPLOY = 'Deploy to Firebase (Hosting + Functions)'
const VERIFY = 'Verify deployment'
const RESULT = 'Record the result'
const OTHER = 'other-project'

// Each case starts many small programs, slow on a busy machine
vi.setConfig({ testTimeout: 30_000 })

let box: Sandbox
beforeEach(() => { box = new Sandbox() })
afterEach(() => { box.remove() })

/** Replaces the built page, as a broken generator would */
const rewrite = (change: (page: string) => string) => {
  const before = box.page()
  const after = change(before)
  expect(after).not.toBe(before)
  writeFileSync(join(box.repo, '.output/public/index.html'), after)
}
const quiet = (out: string) => {
  for (const secret of ['SENTINEL', PUBLIC_ENV.NUXT_PUBLIC_FIREBASE_API_KEY, 'synthetic', '<html', 'private_key']) expect(out).not.toContain(secret)
}
/** The check step, and its output handed on as the runner does */
const check = (env = {}) => {
  const r = box.run(CHECK, env)
  const sha256 = box.has('output') ? box.read('output').match(/^index_sha256=(.*)$/m)?.[1] : undefined
  rmSync(box.file('output'), { force: true }) // the runner gives every step its own
  box.steps.check = { outcome: r.status === 0 ? 'success' : 'failure', outputs: sha256 ? { index_sha256: sha256 } : {} }
  return r
}

/** A page that passed the real check step, whose digest the deploy step then gets */
const checkedPage = () => {
  const page = box.buildPage()
  expect(check()).toMatchObject({ status: 0 })
  return page
}

describe('CR-576-01: Hosting serves the page that was checked', () => {
  const verify = (answers: Answer[], prepare = () => { if (stepsOf(box.workflow).some(s => s.name === CHECK)) expect(check().status).toBe(0) }) => {
    prepare()
    box.live(answers)
    const r = box.run(VERIFY)
    quiet(r.out)
    return r
  }
  let page: string
  beforeEach(() => { page = box.buildPage() })

  it('H01: the same bytes pass, at the first answer', () => {
    const r = verify([{ status: '200', body: page }])
    expect(r.out).toContain('Hosting index content match')
    expect(r.status).toBe(0)
    expect(box.requests).toHaveLength(1)
    expect(box.requests[0]).toMatch(new RegExp(`Accept-Encoding: identity.* https://${PROJECT}\\.web\\.app/$`))
  })

  it.each<[string, (p: string) => string]>([
    ['H02: another projectId', p => p.replace(`"projectId":"${PROJECT}"`, `"projectId":"${OTHER}"`)],
    ['H03: another apiKey', p => p.replace('synthetic-api-key', 'another-api-key')],
    ['H04: the right values in a comment only', p => `<html><!-- ${p.replaceAll('-->', '')} --></html>`],
    ['H05: one byte more', p => `${p}\n`],
    ['H05: one byte less', p => p.slice(0, -1)],
    ['H06: the stylesheet of an older build', p => p.replace('entry.new.css', 'entry.old.css')],
    ['H07: an empty page', () => ''],
  ])('%s fails, although the entry chunk may be right', (_, change) => {
    const body = change(page)
    expect(body).not.toBe(page)
    expect(verify([{ status: '200', body }]).status).toBe(1)
  })

  it('H08: waits for the edge, through old pages and errors', () => {
    const old = page.replaceAll('entry.new', 'entry.old')
    expect(verify([{ status: '200', body: old }, { status: '503', body: page }, {}, { status: '200', body: page }]).status).toBe(0)
    expect(box.requests).toHaveLength(4)
  })

  it.each<[string, Answer]>([
    ['H09: 301', { status: '301', body: '' }], ['H09: 304', { status: '304' }], ['H09: 404', { status: '404', body: '' }], ['H09: 500', { status: '500', body: '' }],
    ['H10: no answer', {}], ['H11: 200 without a body', { status: '200' }],
  ])('%s fails even with the right page in the file or from the attempt before', (_, answer) => {
    // The right bytes arrive once, with an error status: a file left over from
    // that attempt must not serve the next one.
    expect(verify([{ status: '503', body: page }, answer]).status).toBe(1)
    expect(verify([answer.body === undefined ? answer : { ...answer, body: page }]).status).toBe(1)
  })

  it('H12: a transfer that broke off fails, whatever arrived', () => {
    expect(verify([{ status: '200', body: page, cut: true }]).status).toBe(1)
  })

  it('H13: gives up after its attempts, inside the job limit', () => {
    expect(verify([{ status: '200', body: 'old' }]).status).toBe(1)
    const waits = box.read('slept').trim().split('\n').map(Number)
    const limit = Number(box.requests[0]!.match(/--max-time (\d+)/)![1])
    expect(box.requests.length).toBe(waits.length)
    expect(waits.length).toBeGreaterThan(1)
    const seconds = waits.reduce((a, b) => a + b, 0) + limit * waits.length
    expect(seconds).toBeLessThanOrEqual(8 * 60)
    expect(Number(box.workflow.match(/timeout-minutes: (\d+)/)![1]) * 60).toBeGreaterThan(seconds * 2)
  })

  it('H14: the page on disk changed after the check', () => {
    expect(check().status).toBe(0)
    rewrite(p => p.replace('synthetic-api-key', 'another-api-key'))
    expect(verify([{ status: '200', body: box.page() }], () => {}).status).toBe(1)
  })

  it('H15: the check never ran', () => {
    expect(verify([{ status: '200', body: page }], () => {}).status).toBe(1)
    expect(box.requests).toHaveLength(0)
  })

  describe('the page is refused before the deploy', () => {
    const config = (change: (c: { public: { useFirestore: unknown, useJsonMock: unknown, firebase: Record<string, unknown> }, app: Record<string, unknown> }) => void) => (p: string) =>
      p.replace(/(__NUXT__\.config=)(\{.*?\})(<\/script>)/, (_, a, json, b) => { const c = JSON.parse(json); change(c); return a + JSON.stringify(c) + b })

    it('P01: the page the generator writes is accepted, with or without a stylesheet', () => {
      expect(check()).toMatchObject({ status: 0 })
      expect(box.steps.check!.outputs!.index_sha256).toMatch(/^[0-9a-f]{64}$/)
      rewrite(p => p.replace(/<link rel="stylesheet"[^>]*>/, ''))
      expect(check()).toMatchObject({ status: 0 })
    })

    it.each<[string, (p: string) => string]>([
      ['P02: empty', () => ''],
      ['P02: no SPA in it', () => '<html></html>'],
      ['P03: everything in a comment', p => `<!DOCTYPE html><html><!--${p}--></html>`],
      ['P03: a comment anywhere', p => p.replace('<body>', '<body><!-- x -->')],
      // In a script, <!--<script> makes the browser read past the next </script>
      ['P03: a comment opened inside a script', p => p.replace('"use strict";', '"use strict";"<!--<script>";')],
      ['P03: comment-only configuration', p => p.replace(/<script>window\.__NUXT__=.*?<\/script>/, m => `<!--${m}-->`)],
      ['P04: no import map', p => p.replace(/<script type="importmap">.*?<\/script>/, '')],
      ['P04: an import map that is not JSON', p => p.replace('{"imports"', '{imports')],
      ['P04: an import map with an empty entry', p => p.replace('"#entry":"/_nuxt/entry.new.js"', '"#entry":""')],
      ['P05: the module is another chunk', p => p.replace('src="/_nuxt/entry.new.js"', 'src="/_nuxt/entry.old.js"')],
      ['P05: the preload is another chunk', p => p.replace('crossorigin href="/_nuxt/entry.new.js"', 'crossorigin href="/_nuxt/entry.old.js"')],
      ['P05: the chunk is not in the build', p => p.replaceAll('entry.new.js', 'entry.gone.js')],
      ['P05: the chunk is on another host', p => p.replaceAll('/_nuxt/entry.new.js', 'https://x.invalid/entry.new.js')],
      ['P06: one more script', p => p.replace('</head>', '<script>1</script></head>')],
      ['P06: anything after the page', p => `${p}<script>1</script>`],
      ['P06: text after the page', p => `${p}x`],
      ['P06: a second configuration', p => p.replace('</body>', '<script>window.__NUXT__={};window.__NUXT__.config={}</script></body>')],
      ['P06: configuration set in the first inline script', p => p.replace('"use strict";', '"use strict";window.__NUXT__={};')],
      ['P06: no place to mount', p => p.replace('id="__nuxt"', 'id="x"')],
      ['P07: configuration that is not JSON', p => p.replace('"public":', 'public:')],
      ['P07: code behind the configuration', p => p.replace(/(__NUXT__\.config=\{.*?\})(<\/script>)/, '$1;alert(1)$2')],
      ['P08: another project', config((c) => { c.public.firebase.projectId = OTHER })],
      ['P09: the app does not use Firestore', config((c) => { c.public.useFirestore = false })],
      ['P09: the app uses mock data', config((c) => { c.public.useJsonMock = true })],
      ['P09: assets come from elsewhere', config((c) => { c.app.cdnURL = 'https://x.invalid' })],
      ['P10: appId and sender disagree', config((c) => { c.public.firebase.messagingSenderId = 456 })],
      ['P10: the sender is 0', config((c) => { c.public.firebase.messagingSenderId = 0; c.public.firebase.appId = '1:0:web:abc' })],
      ...['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'].flatMap((key): [string, (p: string) => string][] => [
        [`P11: ${key} is empty`, config((c) => { c.public.firebase[key] = '' })],
        [`P11: ${key} is missing`, config((c) => { Reflect.deleteProperty(c.public.firebase, key) })],
        [`P11: ${key} is null`, config((c) => { c.public.firebase[key] = null })],
      ]),
    ])('%s', (_, change) => {
      rewrite(change)
      const r = check()
      expect(r.status).toBe(1)
      expect(r.out).toMatch(/❌ PAGE_/)
      quiet(r.out)
      expect(box.steps.check!.outputs).toEqual({})
    })

    it('P12: live and local are wrong in the same way: refused before the deploy, and by the verification', () => {
      rewrite(config((c) => { c.public.firebase.projectId = OTHER }))
      expect(check().status).toBe(1)
      expect(verify([{ status: '200', body: box.page() }], () => {}).status).toBe(1)
    })

    it('P13: there is no page', () => {
      rmSync(join(box.repo, '.output/public/index.html'))
      expect(check().status).toBe(1)
    })
  })
})

describe('CR-576-02: only the newest commit of main is deployed', () => {
  beforeEach(() => { checkedPage() })
  const refused = (env = {}, code = /❌ SOURCE_/) => {
    const r = box.run(DEPLOY, env)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(code)
    expect(box.deploys).toEqual([])
    expect(box.has('credential-seen')).toBe(false)
    expect(readdirSync(box.temp)).toEqual([])
    quiet(r.out)
  }
  const OLD = 'a'.repeat(40)

  it.each(['push', 'workflow_dispatch'])('S01: %s of the newest commit is deployed, once', (event) => {
    expect(box.run(DEPLOY, { GITHUB_EVENT_NAME: event })).toMatchObject({ status: 0 })
    expect(box.deploys).toEqual([`deploy --only hosting,functions --project ${PROJECT} --force`])
  })

  it('S02: a rerun of the newest commit is deployed', () => {
    expect(box.run(DEPLOY, { GITHUB_RUN_ATTEMPT: '2' })).toMatchObject({ status: 0 })
  })

  it.each(['push', 'workflow_dispatch'])('S03: %s: main moved while this run waited, was built or was rerun', (event) => {
    box.remote = `${OLD}\trefs/heads/main\n`
    refused({ GITHUB_EVENT_NAME: event, GITHUB_RUN_ATTEMPT: '2' })
  })

  it('S04: main moves between the check step and the deploy step', () => {
    expect(check().status).toBe(0)
    box.remote = `${OLD}\trefs/heads/main\n`
    refused()
  })

  it('S05: two runs in the wrong order: the newer deploys, the older then does not', () => {
    const older = box.head
    box.commit()
    const newer = box.git('rev-parse', 'HEAD')
    box.remote = `${newer}\trefs/heads/main\n`
    expect(box.run(DEPLOY, { GITHUB_SHA: newer })).toMatchObject({ status: 0 })
    box.git('checkout', '-q', older)
    expect(box.run(DEPLOY, { GITHUB_SHA: older })).toMatchObject({ status: 1 })
    expect(box.deploys).toHaveLength(1)
  })

  it('S06: the checkout is not the commit of the run', () => {
    box.commit()
    refused()
  })

  it('S07: a local main or origin/main that agrees proves nothing', () => {
    box.git('update-ref', 'refs/remotes/origin/main', box.head)
    box.remote = `${OLD}\trefs/heads/main\n`
    refused()
    expect(box.read('ls-remote-calls')).toMatch(/https:\/\/github\.invalid\/owner\/repo refs\/heads\/main$/m)
  })

  it.each<[string, (head: string) => string | null]>([
    ['the read fails', () => null],
    ['no answer', () => ''],
    ['two answers', h => `${h}\trefs/heads/main\n${h}\trefs/heads/main\n`],
    ['another branch', h => `${h}\trefs/heads/x/main\n`],
    ['a short id', h => `${h.slice(0, 12)}\trefs/heads/main\n`],
    ['an id in capitals', h => `${h.toUpperCase()}\trefs/heads/main\n`],
    ['only an id', h => `${h}\n`],
  ])('S08: GitHub: %s', (_, remote) => {
    box.remote = remote(box.head)
    refused()
  })

  it.each([
    { GITHUB_SHA: '' }, { GITHUB_SHA: 'main' }, { GITHUB_REF: '' }, { GITHUB_REF: 'refs/heads/develop' }, { GITHUB_REF: 'refs/tags/main' },
    { GITHUB_REPOSITORY: '' }, { GITHUB_SERVER_URL: '' }, { GITHUB_SERVER_URL: 'http://github.invalid' },
  ])('S09: an incomplete or wrong run: %j', (env) => {
    refused(env)
  })

  it.each(['firebase.json', 'package.json', 'package-lock.json', '.nvmrc'])('S10: %s, which decides the target or the packages, was changed after the checkout', (name) => {
    box.write(name, readFileSync(join(box.repo, name), 'utf8') + '\n')
    refused()
  })

  it('S12: an error nobody expected stops the run and does not show its text', () => {
    writeFileSync(box.file('hook.cjs'), `
      require('node:child_process').spawnSync = () => { throw new Error('SENTINEL') }
      require('node:module').syncBuiltinESMExports()`)
    refused({ NODE_OPTIONS: `--require ${box.file('hook.cjs')}` }, /❌ UNEXPECTED/)
  })

  it('S11: the check step refuses the same, before any credential is there', () => {
    expect(box.step(CHECK).body).not.toContain('SERVICE_ACCOUNT')
    box.remote = `${OLD}\trefs/heads/main\n`
    expect(check().status).toBe(1)
  })
})

describe('CR-576-03: the target is the approved project and site', () => {
  beforeEach(() => { checkedPage() })
  const refused = (code: RegExp) => {
    const r = box.run(DEPLOY)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(code)
    expect(box.deploys).toEqual([])
    quiet(r.out)
  }
  const settings = (file: string, change: (c: Record<string, any>) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const c = JSON.parse(readFileSync(join(box.repo, file), 'utf8')); change(c)
    box.write(file, JSON.stringify(c)); box.commit()
    const head = box.git('rev-parse', 'HEAD')
    box.remote = `${head}\trefs/heads/main\n`
    return box.run(DEPLOY, { GITHUB_SHA: head })
  }

  it('T01: everything agrees', () => {
    expect(check()).toMatchObject({ status: 0 })
    expect(box.run(DEPLOY)).toMatchObject({ status: 0 })
  })

  it.each(['FIREBASE_PROJECT_ID', 'NUXT_PUBLIC_FIREBASE_PROJECT_ID'])('T02: %s is wrong, empty or missing', (name) => {
    for (const value of [OTHER, '', undefined, `${PROJECT} `, PROJECT.toUpperCase()]) {
      if (value === undefined) Reflect.deleteProperty(box.secrets, name)
      else box.secrets[name] = value
      const passed = box.steps.check!
      refused(/❌ TARGET_/)
      expect(check()).toMatchObject({ status: 1, out: expect.stringContaining('❌ TARGET_') })
      box.steps.check = passed // or the next value would stop at the missing digest
    }
  })

  it('T03: the page is for another project', () => {
    box.buildPage({ NUXT_PUBLIC_FIREBASE_PROJECT_ID: OTHER })
    refused(/❌ PAGE_PROJECT/)
  })

  it('T04: every secret and the page name the same wrong project', () => {
    box.secrets = { ...box.secrets, FIREBASE_PROJECT_ID: OTHER, NUXT_PUBLIC_FIREBASE_PROJECT_ID: OTHER, FIREBASE_SERVICE_ACCOUNT: credential({ project_id: OTHER }) }
    box.buildPage({ NUXT_PUBLIC_FIREBASE_PROJECT_ID: OTHER })
    refused(/❌ (TARGET|PAGE)_/)
  })

  it.each<[string, string]>([
    ['another project', credential({ project_id: OTHER })],
    ['no project', credential({ project_id: undefined })],
    ['a project that is not text', credential({ project_id: 1 })],
    ['no key', credential({ private_key: '' })],
    ['no account', credential({ client_email: undefined })],
    ['another type', credential({ type: 'authorized_user' })],
    ['not JSON', SENTINEL], ['null', 'null'], ['empty', ''],
  ])('T05: the credential: %s', (_, value) => {
    box.secrets.FIREBASE_SERVICE_ACCOUNT = value
    refused(/❌ CREDENTIAL_/)
  })

  it.each<[string, (c: Record<string, any>) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['names a site', (c) => { c.hosting.site = OTHER }],
    ['names a target', (c) => { c.hosting.target = 'x' }],
    ['has several sites', (c) => { c.hosting = [c.hosting] }],
    ['has no Hosting', (c) => { delete c.hosting }],
    ['serves another folder', (c) => { c.hosting.public = 'dist' }],
    ['runs the app under another address', (c) => { c.functions[0].environmentVariables.NUXT_APP_URL = `https://${OTHER}.web.app` }],
    ['has no address for the app', (c) => { delete c.functions[0].environmentVariables.NUXT_APP_URL }],
  ])('T06: firebase.json %s', (_, change) => {
    expect(settings('firebase.json', change)).toMatchObject({ status: 1, out: expect.stringMatching(/❌ TARGET_/) })
    expect(box.deploys).toEqual([])
  })

  it.each<[string, (c: Record<string, any>) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['another default', (c) => { c.projects.default = OTHER }],
    ['no default', (c) => { delete c.projects.default }],
    ['a default that is no project id', (c) => { c.projects.default = '--force' }],
  ])('T07: .firebaserc: %s', (_, change) => {
    expect(settings('.firebaserc', change).status).toBe(1)
    expect(box.deploys).toEqual([])
  })
})

describe('CR-576-04: the credential', () => {
  beforeEach(() => { checkedPage() })
  const gone = () => {
    expect(readdirSync(box.temp)).toEqual([])
    expect(box.has('repo/firebase-debug.log')).toBe(false)
    expect(box.has('repo/pwned')).toBe(false)
  }

  it('C01: arrives byte for byte, in a file only its owner can read, and is gone afterwards', () => {
    const r = box.run(DEPLOY)
    expect(r.status, r.out).toBe(0)
    expect(box.read('credential-seen')).toBe(box.secrets.FIREBASE_SERVICE_ACCOUNT)
    expect(box.read('credential-mode').trim()).toBe('-rw-------')
    expect(box.read('credential-path').startsWith(box.temp)).toBe(true)
    gone()
    quiet(r.out)
  })

  it.each([1, 2, 42])('C02: the deploy fails with %i: same exit code, nothing left', (code) => {
    writeFileSync(box.file('deploy-exit'), String(code))
    const r = box.run(DEPLOY)
    expect(r.status).toBe(code)
    expect(box.deploys).toHaveLength(1)
    gone()
    quiet(r.out)
  })

  it.each([['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const)('C03: %s during the deploy: the CLI is stopped and nothing is left', async (signal, code) => {
    box.program('firebase', `
      cp "$GOOGLE_APPLICATION_CREDENTIALS" "$SANDBOX/credential-seen"
      trap 'echo stopped > "$SANDBOX/stopped"; exit 1' TERM
      echo x > "$SANDBOX/started"
      for i in {1..200}; do /bin/sleep 0.05; done`)
    expect(await box.signal(DEPLOY, signal, 'started')).toBe(code)
    expect(box.has('stopped')).toBe(true)
    gone()
  })

  it('C04: the CLI gets the file, not the key in its environment', () => {
    expect(box.run(DEPLOY).status).toBe(0)
    expect(box.read('deploy-env').replace(/^SENTINEL_URL=.*$/m, '')).not.toContain('SENTINEL')
  })

  it('C05: no expression becomes shell source, in any step, and nothing is traced', () => {
    for (const step of stepsOf(box.workflow)) {
      expect(step.script, step.name).not.toContain('${{')
      expect(step.script, step.name).not.toMatch(/set -\w*x|xtrace|--debug|bash -x/)
    }
    const holders = stepsOf(box.workflow).filter(s => /SERVICE_ACCOUNT|APPLICATION_CREDENTIALS/.test(s.body))
    expect(holders.map(s => s.name)).toEqual([DEPLOY])
  })

  it('C06: a file system that refuses the file stops the deploy', () => {
    box.program('mktemp', 'exit 1')
    expect(box.run(DEPLOY).status).not.toBe(0)
    expect(box.deploys).toEqual([])
  })
})

describe('CR-576-05: the page that is deployed is the page that was checked', () => {
  let page: string
  beforeEach(() => { page = checkedPage() })

  const other = (p: string) => p.replace('synthetic-api-key', 'synthetic-other-key')
  /** Refused by this guard and no other, before the CLI, with nothing left behind */
  const refused = (code: string, env = {}) => {
    const r = box.run(DEPLOY, env)
    expect(r.out).toMatch(new RegExp(`^❌ ${code}: [^\\n]*\\n$`))
    expect(r.status).toBe(1)
    expect(box.deploys).toEqual([])
    expect(box.has('credential-seen')).toBe(false)
    expect(box.has('output')).toBe(false)
    expect(readdirSync(box.temp)).toEqual([])
    quiet(r.out)
    box.steps.deploy = { outcome: 'failure', outputs: {} }
    box.run(RESULT)
    expect(box.read('summary.md')).toContain('Not started')
    quiet(box.read('summary.md'))
  }

  it('I01: the checked page is deployed once and verified', () => {
    expect(box.run(DEPLOY)).toMatchObject({ status: 0 })
    box.live([{ status: '200', body: page }])
    expect(box.run(VERIFY)).toMatchObject({ status: 0 })
    expect(box.deploys).toHaveLength(1)
  })

  it.each<[string, (p: string) => string]>([
    ['another apiKey', other],
    ['another setting of the same project', p => p.replace('synthetic-bucket.invalid', 'synthetic-bucket-2.invalid')],
    ['another entry chunk, which is in the build', p => p.replaceAll('entry.new.js', 'entry.other.js')],
  ])('I02: %s after the check, valid in itself, is not deployed', (_, change) => {
    box.write('.output/public/_nuxt/entry.other.js', '')
    rewrite(change)
    refused('PAGE_CHANGED')
    // Valid in itself: a check of its own accepts it, so only the digest can tell
    expect(check()).toMatchObject({ status: 0 })
  })

  it.each<[string, (sha: string) => string | undefined]>([
    ['missing', () => undefined], ['empty', () => ''], ['one short', h => h.slice(1)], ['one long', h => `${h}0`], ['not hex', h => `g${h.slice(1)}`],
    ['in capitals', () => 'A'.repeat(64)], ['with a space before', h => ` ${h}`], ['with a space after', h => `${h} `], ['with a newline', h => `${h}\n`], ['two of them', h => `${h}\n${h}`],
  ])('I03: the digest is %s', (_, change) => {
    const value = change(box.steps.check!.outputs!.index_sha256!)
    box.steps.check!.outputs = value === undefined ? {} : { index_sha256: value }
    refused('PAGE_DIGEST')
    expect(box.run(VERIFY).status).toBe(1)
    expect(box.requests).toEqual([])
  })

  it('I04: a digest of the right form and another page', () => {
    box.steps.check!.outputs = { index_sha256: '0'.repeat(64) }
    refused('PAGE_CHANGED')
  })

  it('I05: a change after the deploy fails the verification and does not deploy again', () => {
    expect(box.run(DEPLOY).status).toBe(0)
    rewrite(other)
    box.live([{ status: '200', body: box.page() }])
    const r = box.run(VERIFY)
    expect(r).toMatchObject({ status: 1, out: expect.stringContaining('❌ PAGE_CHANGED') })
    expect(box.deploys).toHaveLength(1)
  })

  it.each([['the changed page', other], ['the checked page', (p: string) => p]])('I06: the page on disk changes while the site is asked, and the site serves %s', (_, served) => {
    writeFileSync(box.file('changed.html'), other(page))
    const answers = [{ status: '503', body: '' }, { status: '200', body: served(page) }]
    box.live(answers)
    box.program('sleep', 'echo "$1" >> "$SANDBOX/slept"; [ ! -f "$SANDBOX/requests" ] || cp "$SANDBOX/changed.html" .output/public/index.html')
    const r = box.run(VERIFY)
    expect(r.status).toBe(1)
    expect(r.out).not.toContain('✅')
    quiet(r.out)
  })

  it('I07: a stale commit is still found last, after the page matched', () => {
    box.remote = `${'a'.repeat(40)}\trefs/heads/main\n`
    refused('SOURCE_STALE')
  })
})

describe('the summary tells the outcomes apart', () => {
  const result = (deploy: string | undefined, verify: string | undefined, started: boolean) => {
    box.steps = { deploy: { outcome: deploy, outputs: started ? { started: 'true' } : {} }, verify: { outcome: verify } }
    const r = box.run(RESULT)
    expect(r.status).toBe(0)
    return box.read('summary.md')
  }

  it.each<[string | undefined, string | undefined, boolean, RegExp]>([
    ['success', 'success', true, /Hosting index content match/],
    ['success', 'failure', true, /Deploy command succeeded, Hosting check failed/],
    ['success', 'cancelled', true, /Deploy command succeeded, Hosting check has no result/],
    ['failure', 'skipped', true, /Deploy command failed.*may have changed/],
    ['cancelled', 'skipped', true, /UNKNOWN.*may have changed/],
    ['cancelled', 'skipped', false, /UNKNOWN.*may have changed/],
    ['', '', true, /UNKNOWN.*may have changed/],
    ['failure', 'skipped', false, /Not started/],
    ['skipped', 'skipped', false, /Not started/],
    [undefined, undefined, false, /Not started/],
  ])('R01: deploy %s, verify %s, started %s', (deploy, verify, started, text) => {
    const summary = result(deploy, verify, started)
    expect(summary).toMatch(text)
    expect(summary.match(/\*\*Result:/g)).toHaveLength(1)
    expect(summary).toMatch(/Not checked here: .*Functions.*Firestore rules/)
  })

  it('R02: "started" is written only when every guard passed', () => {
    checkedPage()
    box.remote = null
    expect(box.run(DEPLOY).status).toBe(1)
    expect(box.has('output')).toBe(false)
    box.remote = `${box.head}\trefs/heads/main\n`
    expect(box.run(DEPLOY).status).toBe(0)
    expect(box.read('output')).toBe('started=true\n')
  })

  it('R03: a failed check does not deploy again', () => {
    const steps = stepsOf(box.workflow)
    expect(steps.filter(s => /firebase deploy/.test(s.script)).map(s => s.name)).toEqual([DEPLOY])
    expect(steps.map(s => s.name).slice(-3)).toEqual([DEPLOY, VERIFY, RESULT])
  })
})
