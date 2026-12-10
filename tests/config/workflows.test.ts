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
 * Text checks on the workflow files, like the rules tests. Whether the deploy
 * credentials are actually scoped to the `production` environment is a
 * repository setting this cannot see.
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
    const src = uncommented(read(f))
    expect(src).not.toMatch(/firebase-tools|firebase deploy|action-hosting-deploy|hosting:channel/)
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
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'))
    expect(pkg.devDependencies['vue-tsc']).toMatch(/^\d+\.\d+\.\d+$/)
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
