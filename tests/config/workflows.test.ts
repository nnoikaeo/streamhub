/**
 * .github/workflows — pull request CI is kept apart from production deploys.
 *
 * preview.yml used to run on every PR push with the production service
 * account and `firebase deploy --only functions` against the production
 * project. Functions have no preview channel, so each push replaced the live
 * `server` function with that PR's code — five times in two hours on
 * 2026-12-10, while main never moved. These pin the split: PR workflows read
 * no secrets and deploy nothing; deploy.yml deploys from main only.
 *
 * Text checks on the workflow files: regression guardrails, not the control
 * itself. What keeps production safe is GitHub's own configuration — the
 * `production` environment deploying from main only, the deploy credentials
 * living in that environment, and no secrets for pull_request runs. Those are
 * repository settings this cannot see; if they change, these tests stay green.
 */

import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const dir = resolve(__dirname, '../../.github/workflows')
const files = readdirSync(dir).filter(f => /\.ya?ml$/.test(f))
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8')
const uncommented = (s: string) => s.replace(/(^|\s)#.*$/gm, '$1')

/** The `on:` block — every line from `on:` up to the next top-level key */
function triggers(src: string): string {
  const m = uncommented(src).match(/^on:\s*\n((?:[ \t]+.*\n|\s*\n)*)/m)
  return m ? m[1]! : ''
}

const runsOnPullRequest = (src: string) => /^\s*pull_request(_target)?\s*:/m.test(triggers(src))

const pkg = () => JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'))

/** The only PR workflow allowed to install the Firebase CLI, to run the emulator */
const RULES_WORKFLOW = 'rules-emulator.yml'
const CLI_INSTALL = /^\s*run: npm install --global firebase-tools@\d+\.\d+\.\d+\s*$/

describe('.github/workflows — pull request CI', () => {
  const prWorkflows = files.filter(f => runsOnPullRequest(read(f)))

  it('preview.yml is gone', () => {
    expect(existsSync(resolve(dir, 'preview.yml'))).toBe(false)
  })

  it('pr-checks.yml runs on pull requests', () => {
    expect(prWorkflows).toContain('pr-checks.yml')
  })

  it.each(files.filter(f => runsOnPullRequest(read(f))))('%s reads no secrets', (f) => {
    expect(uncommented(read(f))).not.toMatch(/secrets\./)
  })

  it.each(files.filter(f => runsOnPullRequest(read(f))))('%s deploys nothing and never calls Firebase', (f) => {
    // The one exception: rules-emulator.yml installs a pinned CLI to run the
    // local emulator. Only that exact line is lifted, and only in that file —
    // the pins below say what the CLI may then be used for.
    const src = uncommented(read(f))
      .split('\n')
      .filter(line => !(f === RULES_WORKFLOW && CLI_INSTALL.test(line)))
      .join('\n')
    expect(src).not.toMatch(/firebase-tools|firebase deploy|action-hosting-deploy|hosting:channel/)
    // Any Firebase CLI use goes through an npm script, which the next test checks
    expect(src).not.toMatch(/(^|[\s'"`;&|(])firebase\s+\S/m)
  })

  it.each(files.filter(f => runsOnPullRequest(read(f))))('%s runs only npm scripts that leave Firebase alone or start the emulator on a demo-* project', (f) => {
    const scripts: Record<string, string> = pkg().scripts
    const used = [...uncommented(read(f)).matchAll(/npm run ([\w:-]+)/g)].map(m => m[1]!)
    for (const name of used) {
      const script = scripts[name]
      expect(script, `npm run ${name} has no script`).toBeDefined()
      if (!/firebase/.test(script!)) continue
      expect(script, `npm run ${name}`).toMatch(/^firebase emulators:exec\b/)
      expect(script, `npm run ${name}`).toMatch(/--project demo-[a-z0-9-]+(\s|$)/)
      expect(script, `npm run ${name}`).not.toMatch(/deploy|hosting:|functions:|--token|login|use\s/)
      // One --project, and it is the demo one
      expect(script!.match(/--project\s+\S+/g)).toHaveLength(1)
    }
  })

  it('no workflow uses pull_request_target, which hands secrets to PR code', () => {
    for (const f of files) expect(triggers(read(f))).not.toMatch(/pull_request_target/)
  })

  it('pr-checks.yml has read-only repository permissions', () => {
    expect(uncommented(read('pr-checks.yml'))).toMatch(/^permissions:\s*\n\s+contents: read\s*$/m)
  })

  it('pr-checks.yml runs the tests, lint, typechecks and build', () => {
    const src = uncommented(read('pr-checks.yml'))
    for (const cmd of [
      'npm test',
      'npx eslint .',
      'node_modules/.bin/vue-tsc --noEmit -p .nuxt/tsconfig.app.json',
      'node_modules/.bin/vue-tsc --noEmit -p .nuxt/tsconfig.server.json',
      'node_modules/.bin/vue-tsc --noEmit -p scripts/tsconfig.json',
      'node_modules/.bin/vue-tsc --noEmit -p tests/tsconfig.json',
      'npm run build',
    ]) expect(src).toContain(`run: ${cmd}`)
  })

  // `npx vue-tsc` runs whatever vue-tsc npx finds — its cache or the latest
  // release, with that release's own TypeScript — even with --no, and exits 0
  // when the project has none installed. TypeScript 6 broke the tests
  // typecheck that way without a change in this repo (#550).
  it('pr-checks.yml typechecks with the vue-tsc pinned in this repo, never npx', () => {
    expect(uncommented(read('pr-checks.yml'))).not.toMatch(/npx\s+(--\S+\s+)*vue-tsc/)
    expect(pkg().devDependencies['vue-tsc']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe('.github/workflows/rules-emulator.yml — firestore.rules on the emulator', () => {
  const raw = () => read(RULES_WORKFLOW)
  const src = () => uncommented(raw())

  it('runs on pull requests, with read-only permissions and no persisted token', () => {
    expect(runsOnPullRequest(raw())).toBe(true)
    expect(src()).toMatch(/^permissions:\s*\n\s+contents: read\s*$/m)
    expect(src()).toMatch(/persist-credentials: false/)
  })

  it('installs the Firebase CLI once, globally, at an exact version — and no other workflow may', () => {
    const installs = src().split('\n').filter(l => /firebase-tools/.test(l))
    expect(installs).toHaveLength(1)
    expect(installs[0]).toMatch(CLI_INSTALL)
    for (const f of files.filter(f => f !== RULES_WORKFLOW && runsOnPullRequest(read(f)))) {
      expect(uncommented(read(f))).not.toMatch(/firebase-tools/)
    }
  })

  it('runs npm run test:rules, which runs vitest inside the Firestore emulator on demo-streamhub', () => {
    expect(src()).toContain('run: npm run test:rules')
    const script: string = pkg().scripts['test:rules']
    expect(script).toMatch(/^firebase emulators:exec --only firestore /)
    expect(script).toMatch(/--project demo-streamhub /)
    expect(script).toContain('vitest run --config vitest.rules.config.ts')
  })

  it('pins @firebase/rules-unit-testing to an exact version', () => {
    expect(pkg().devDependencies['@firebase/rules-unit-testing']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe('.github/workflows/deploy.yml — production only from main', () => {
  const src = uncommented(read('deploy.yml'))

  it('triggers on push to main and manual dispatch only', () => {
    const on = triggers(read('deploy.yml'))
    expect(on).toMatch(/push:\s*\n\s+branches: \[main\]/)
    expect(on).toMatch(/workflow_dispatch:/)
    expect(runsOnPullRequest(read('deploy.yml'))).toBe(false)
  })

  it('refuses a dispatch from any ref but main', () => {
    expect(src).toMatch(/if: github\.ref == 'refs\/heads\/main'/)
  })

  it('deploys through the production environment', () => {
    expect(src).toMatch(/environment: production/)
  })

  it('is the only workflow that deploys Functions', () => {
    const deployers = files.filter(f => /deploy --only [\w,]*functions/.test(uncommented(read(f))))
    expect(deployers).toEqual(['deploy.yml'])
  })
})
