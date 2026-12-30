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

import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join, resolve } from 'path'
import { createHash } from 'crypto'
import { Sandbox } from './fixtures/deployWorkflow'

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
      // Fetches the emulator itself, with no project and no sign-in
      if (name === 'emulators:download' && script === 'firebase setup:emulators:firestore') continue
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
      'bash scripts/ciOffline.sh 600 npm test',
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
    expect(src()).toContain('run: bash scripts/ciOffline.sh 600 npm run test:rules')
    const script: string = pkg().scripts['test:rules']
    expect(script).toMatch(/^firebase emulators:exec --only firestore /)
    expect(script).toMatch(/--project demo-streamhub /)
    expect(script).toContain('vitest run --config vitest.rules.config.ts')
  })

  it('pins @firebase/rules-unit-testing to an exact version', () => {
    expect(pkg().devDependencies['@firebase/rules-unit-testing']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe('.github/workflows — tests of a pull request have no network', () => {
  const lines = (f: string) => uncommented(read(f)).split('\n')
  const at = (f: string, text: string) => {
    const found = lines(f).flatMap((l, i) => l.includes(text) ? [i] : [])
    expect(found, `${f}: ${text}`).toHaveLength(1)
    return found[0]!
  }

  it('every step that starts a test runner goes through scripts/ciOffline.sh', () => {
    const tests = files.filter(f => runsOnPullRequest(read(f))).flatMap(f => lines(f).filter(l => /npm (run )?test\b|vitest/.test(l)))
    expect(tests.map(l => l.trim())).toEqual(['run: bash scripts/ciOffline.sh 600 npm test', 'run: bash scripts/ciOffline.sh 600 npm run test:rules'])
  })
  it('everything is installed before, and the guard is checked on the runner itself before it is relied on', () => {
    expect(at('pr-checks.yml', 'run: npm ci')).toBeLessThan(at('pr-checks.yml', 'ciOfflineSelfTest.sh'))
    expect(at('pr-checks.yml', 'ciOfflineSelfTest.sh')).toBeLessThan(at('pr-checks.yml', 'npm test'))
    for (const install of ['run: npm ci', 'npm install --global', 'uses: actions/cache', 'run: npm run emulators:download']) {
      expect(at(RULES_WORKFLOW, install)).toBeLessThan(at(RULES_WORKFLOW, 'npm run test:rules'))
    }
  })
  it('nothing lets such a step fail quietly', () => {
    for (const f of ['pr-checks.yml', RULES_WORKFLOW]) expect(lines(f).join('\n')).not.toMatch(/continue-on-error|\|\| true|if: always/)
  })
  it('the guard has less time than the job, so it is what stops a test that hangs', () => {
    for (const f of ['pr-checks.yml', RULES_WORKFLOW]) expect(Number(read(f).match(/^ {4}timeout-minutes: (\d+)$/m)![1])).toBeGreaterThan(10)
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

// Runs the text of a step as bash, the way the runner does, with stand-ins for
// the programs that would reach the network. What the step decides is tested,
// not how it is spelled.
describe('.github/workflows/deploy.yml — steps', () => {
  const src = read('deploy.yml')
  const code = uncommented(src)
  const steps = code.split(/^ {6}- name: /m).slice(1).map((text) => {
    const [, name, body] = text.match(/^(.*)\n([\s\S]*)$/)!
    return { name: name!.trim(), body: body! }
  })
  const step = (name: string) => {
    const found = steps.filter(s => s.name === name)
    expect(found, `one step called "${name}"`).toHaveLength(1)
    return found[0]!
  }
  /** From the raw file: `uncommented` would cut a script at a `#` */
  const script = (name: string) => {
    const from = src.indexOf(`      - name: ${name}\n`)
    const lines = src.slice(src.indexOf('        run: |\n', from)).split('\n').slice(1)
    const end = lines.findIndex(l => l.trim() !== '' && !l.startsWith(' '.repeat(10)))
    return lines.slice(0, end < 0 ? undefined : end).map(l => l.slice(10)).join('\n')
  }
  const position = (name: string) => steps.indexOf(step(name))

  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'deploy-step-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  const program = (name: string, text: string) => {
    mkdirSync(join(dir, 'bin'), { recursive: true })
    writeFileSync(join(dir, 'bin', name), `#!/usr/bin/env bash\n${text}\n`)
    chmodSync(join(dir, 'bin', name), 0o755)
  }
  const run = (name: string, env: Record<string, string> = {}, cwd = dir) => {
    const text = script(name)
    expect(text, `${name} takes expressions through env, not in the script`).not.toContain('${{')
    const r = spawnSync('bash', ['-e', '-c', text], {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      env: { PATH: [join(dir, 'bin'), process.env.PATH].join(delimiter), RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary.md'), ...env },
    })
    expect(r.error).toBeUndefined()
    return { status: r.status, out: r.stdout + r.stderr }
  }

  it('never cancels a deploy that is running', () => {
    expect(code).toMatch(/^ {2}cancel-in-progress: false$/m)
    expect(code).not.toMatch(/cancel-in-progress: (?!false$)/m)
  })

  describe('Firebase CLI', () => {
    const PIN = code.match(/^ {6}FIREBASE_TOOLS_VERSION: (.*)$/m)?.[1] ?? ''
    const cli = (version: string) => {
      program('npm', `echo "$@" > "$RUNNER_TEMP/npm-args"`)
      program('firebase', `echo '${version}'`)
      return run('Install Firebase CLI', { FIREBASE_TOOLS_VERSION: PIN })
    }

    it('is the reviewed version, set in one place', () => {
      expect(PIN).toBe('15.39.0')
      expect(code.match(/FIREBASE_TOOLS_VERSION:/g)).toHaveLength(1)
    })

    it('is installed at that version, and nothing fetches another one', () => {
      expect(cli(PIN).status).toBe(0)
      expect(readFileSync(join(dir, 'npm-args'), 'utf8').trim()).toBe(`install --global firebase-tools@${PIN}`)
      expect(code.match(/firebase-tools/g)).toHaveLength(1)
      expect(code).not.toMatch(/\bnpx\b/)
    })

    it.each(['16.0.1', '15.39.1', '', '15.39.0-rc.1'])('stops the run when the version is "%s"', (version) => {
      expect(cli(version).status).not.toBe(0)
    })

    it('is installed before any step that holds the deploy credentials', () => {
      expect(step('Install Firebase CLI').body).not.toMatch(/secrets\./)
      const holders = steps.filter(s => /secrets\.FIREBASE_SERVICE_ACCOUNT|GOOGLE_APPLICATION_CREDENTIALS/.test(s.body))
      expect(holders.map(s => s.name)).toEqual(['Deploy to Firebase (Hosting + Functions)'])
      expect(position('Install Firebase CLI')).toBeLessThan(steps.indexOf(holders[0]!))
      expect(code.slice(0, code.indexOf('    steps:'))).not.toMatch(/secrets\./)
    })

    it('deploys Hosting and Functions, once, and no Firestore rules', () => {
      expect(code.match(/firebase deploy .*/g)).toEqual([
        // $PROJECT is what deployGuard.mjs approved; deployGuard.test.ts runs it
        'firebase deploy --only hosting,functions --project "$PROJECT" --force &',
      ])
      expect(code).not.toMatch(/firestore:|deploy --force|--except/)
    })
  })

  describe('Verify deployment', () => {
    // The page the real generator writes. Its hash is always handed over as
    // "checked", so what fails here is the comparison or the second look at it.
    let box: Sandbox
    let NEW: string
    let OLD: string
    beforeEach(() => {
      box = new Sandbox()
      NEW = box.buildPage()
      OLD = NEW.replaceAll('entry.new', 'entry.old')
    })
    afterEach(() => { box.remove() })
    const KEY = '"apiKey":"synthetic-api-key"'

    /** Each answer is [status, body]; the last one repeats. No status = no answer, `200-cut` = the transfer broke off. */
    const verify = (built: string | null, answers: [string, string][]) => {
      const index = join(box.repo, '.output/public/index.html')
      if (built === null) rmSync(index)
      else writeFileSync(index, built)
      box.steps.check = { outputs: { index_sha256: createHash('sha256').update(built ?? NEW).digest('hex') } }
      box.live(answers.map(([status, body]) => ({ status: status.replace('-cut', ''), body, cut: status.endsWith('-cut') })))
      return { ...box.run('Verify deployment'), calls: box.requests.length }
    }

    it('passes when Hosting serves this build', () => {
      expect(verify(NEW, [['200', NEW]])).toMatchObject({ status: 0, calls: 1 })
    })

    it('waits for the edge: old release and errors first, then this build', () => {
      expect(verify(NEW, [['200', OLD], ['503', ''], ['200', NEW]])).toMatchObject({ status: 0, calls: 3 })
    })

    it.each<[string, (page: string) => string | null, () => [string, string][]]>([
      ['the old release stays', p => p, () => [['200', OLD]]],
      ['neither side has an entry chunk', () => '<html></html>', () => [['200', '<html></html>']]],
      ['both entry chunks are empty', p => p.replaceAll('/_nuxt/entry.new.js', ''), () => [['200', NEW.replaceAll('/_nuxt/entry.new.js', '')]]],
      ['there is no build output', () => null, () => [['200', NEW]]],
      ['the live page has no entry chunk', p => p, () => [['200', '<html></html>']]],
      ['an error page carries the entry chunk', p => p, () => [['500', NEW]]],
      ['the site redirects', p => p, () => [['302', NEW]]],
      ['the site cannot be reached', p => p, () => [['', '']]],
      ['the transfer breaks off after the entry chunk', p => p, () => [['200-cut', NEW]]],
      ['the old release is followed by silence', p => p, () => [['200', OLD], ['', '']]],
      ['the API key is empty', p => p, () => [['200', NEW.replace(KEY, '"apiKey":""')]]],
      ['the API key is empty on both sides', p => p.replace(KEY, '"apiKey":""'), () => [['200', NEW.replace(KEY, '"apiKey":""')]]],
      ['one of two API keys is empty', p => p, () => [['200', NEW + '<script>x={"apiKey":""}</script>']]],
      ['the API key is missing', p => p, () => [['200', NEW.replace('"apiKey"', '"other"')]]],
    ])('fails when %s', (_, built, answers) => {
      const r = verify(built(NEW), answers())
      expect(r.status).toBe(1)
      expect(r.out).toContain('❌')
      expect(r.out).not.toContain('✅')
    })

    it('comes after the deploy and is given real attempts', () => {
      const { body } = step('Verify deployment')
      expect(position('Verify deployment')).toBeGreaterThan(position('Deploy to Firebase (Hosting + Functions)'))
      // The address comes from the approved target, not from a secret
      expect(body).not.toMatch(/secrets\./)
      expect(Number(body.match(/ATTEMPTS: (\d+)/)?.[1])).toBeGreaterThan(1)
      expect(Number(body.match(/WAIT_SECONDS: (\d+)/)?.[1])).toBeGreaterThan(0)
    })

    it('no step may fail quietly', () => {
      expect(code).not.toMatch(/continue-on-error/)
    })
  })

  // RC-ART-01: `npm install` used to choose firebase-functions, and all that is below the listed packages, on the day of the deploy
  describe('packages of the function', () => {
    const PREPARE = 'Prepare Cloud Function packages'
    const CHECK = 'Check the packages of the function'
    const stub = (prepare = 'exit 0') => {
      mkdirSync(join(dir, '.output/server/node_modules/old'), { recursive: true })
      program('node', `echo "node $*" >> "$RUNNER_TEMP/calls"; case "$2" in prepare) echo ${'a'.repeat(64)}; ${prepare} ;; check) echo ${'a'.repeat(64)} ;; esac`)
      program('npm', 'echo "npm $* in $PWD" >> "$RUNNER_TEMP/calls"; [ ! -e node_modules ] || exit 9')
    }
    const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')

    it('are written from the lockfile, then installed from it into an empty folder', () => {
      stub()
      expect(run(PREPARE, { GITHUB_OUTPUT: join(dir, 'output') })).toMatchObject({ status: 0 })
      expect(readFileSync(join(dir, 'output'), 'utf8')).toBe(`sha256=${'a'.repeat(64)}\n`)
      expect(calls()).toEqual(['node scripts/functionsPackage.mjs prepare', expect.stringMatching(/^npm ci in .*\/\.output\/server$/)])
    })
    it('nothing is deleted or installed when they are refused', () => {
      stub('exit 1')
      expect(run(PREPARE, { GITHUB_OUTPUT: join(dir, 'output') }).status).not.toBe(0)
      expect(calls()).toHaveLength(1)
      expect(existsSync(join(dir, '.output/server/node_modules/old'))).toBe(true)
    })
    it('without the build output nothing is deleted elsewhere', () => {
      stub()
      rmSync(join(dir, '.output'), { recursive: true })
      mkdirSync(join(dir, 'node_modules'))
      expect(run(PREPARE, { GITHUB_OUTPUT: join(dir, 'output') }).status).not.toBe(0)
      expect(existsSync(join(dir, 'node_modules'))).toBe(true)
    })
    it('are looked at again after the last step that writes there, before any credential, and named in the summary', () => {
      stub()
      expect(run(CHECK, { PREPARED: 'a'.repeat(64) }).status).toBe(0)
      expect(calls()).toEqual([`node scripts/functionsPackage.mjs check ${'a'.repeat(64)}`])
      expect(step(CHECK).body).toContain('PREPARED: ${{ steps.packages.outputs.sha256 }}')
      expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('a'.repeat(64))
      expect(position(PREPARE)).toBeLessThan(position('Prepare functions.yaml (secrets + config)'))
      expect(position('Prepare functions.yaml (secrets + config)')).toBeLessThan(position(CHECK))
      expect(position(CHECK)).toBeLessThan(position('Check source, page and target'))
      for (const name of [PREPARE, CHECK]) expect(step(name).body).not.toMatch(/secrets\./)
    })
    it('a refused check stops the run', () => {
      program('node', 'exit 1')
      expect(run(CHECK, { PREPARED: 'a'.repeat(64) }).status).not.toBe(0)
    })
    // RC-ART-02: a change of the built code after `prepare` used to pass
    describe('the built code', () => {
      const [BUILT, UPLOAD, AGAIN] = ['Record the built files', 'Check the files to upload', 'Check the upload again']
      const names = () => steps.map(s => s.name)
      const [b, u] = ['b'.repeat(64), 'c'.repeat(64)]
      it('is recorded after the last step that builds and before the first that prepares', () => {
        expect(names().slice(position('Generate SPA index.html'), position(PREPARE) + 1)).toEqual(['Generate SPA index.html', BUILT, PREPARE])
      })
      it('is compared after the last step that prepares, and once more as the last thing before the credential', () => {
        expect(position(UPLOAD)).toBe(position(CHECK) + 1)
        expect(position(AGAIN)).toBe(position('Deploy to Firebase (Hosting + Functions)') - 1)
        for (const name of [BUILT, UPLOAD, AGAIN]) expect(step(name).body).not.toMatch(/secrets\.|continue-on-error|\bif:/)
      })
      it('each step hands its own SHA-256 to the next', () => {
        program('node', `echo "node $*" >> "$RUNNER_TEMP/calls"; case "$2" in built) echo ${b} ;; *) echo ${u} ;; esac`)
        expect(run(BUILT, { GITHUB_OUTPUT: join(dir, 'built') }).status).toBe(0)
        expect(readFileSync(join(dir, 'built'), 'utf8')).toBe(`sha256=${b}\n`)
        expect(run(UPLOAD, { BUILT: b, GITHUB_OUTPUT: join(dir, 'upload') }).status).toBe(0)
        expect(readFileSync(join(dir, 'upload'), 'utf8')).toBe(`sha256=${u}\n`)
        expect(run(AGAIN, { UPLOAD: u }).status).toBe(0)
        expect(calls()).toEqual(['node scripts/deployOutput.mjs built', `node scripts/deployOutput.mjs prepared ${b}`, `node scripts/deployOutput.mjs upload ${u}`])
        for (const text of [b, u]) expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain(text)
        expect(step(BUILT).body).toMatch(/^ {8}id: built$/m)
        expect(step(UPLOAD).body).toMatch(/^ {8}id: upload$/m)
        expect(step(UPLOAD).body).toContain('BUILT: ${{ steps.built.outputs.sha256 }}')
        expect(step(AGAIN).body).toContain('UPLOAD: ${{ steps.upload.outputs.sha256 }}')
      })
      it.each([[BUILT, {}], [UPLOAD, { BUILT: b }], [AGAIN, { UPLOAD: u }]] as [string, Record<string, string>][])('a refusal in "%s" stops the run and hands nothing on', (name, env) => {
        program('node', 'exit 1')
        expect(run(name, { ...env, GITHUB_OUTPUT: join(dir, 'none') }).status).not.toBe(0)
        expect(existsSync(join(dir, 'none'))).toBe(false)
      })
      it('a pull request goes the same way', () => {
        expect(read('pr-checks.yml')).toMatch(/BUILT=\$\(node scripts\/deployOutput\.mjs built\)\n +PREPARED=[\s\S]*functionsPackage\.mjs check "\$PREPARED"\n +UPLOAD=\$\(node scripts\/deployOutput\.mjs prepared "\$BUILT"\)\n +node scripts\/deployOutput\.mjs upload "\$UPLOAD"\n/)
      })
    })
    it('no workflow lets npm choose a version', () => {
      for (const f of files) expect(uncommented(read(f)), f).not.toMatch(/npm (install|i|update)\b(?! --global "?firebase-tools@)/)
    })
    it('a pull request installs them the same way', () => {
      expect(read('pr-checks.yml')).toMatch(/PREPARED=\$\(node scripts\/functionsPackage\.mjs prepare\)\n[\s\S]*npm ci\n[\s\S]*node scripts\/prepare-firebase-deploy\.mjs\n +node scripts\/functionsPackage\.mjs check "\$PREPARED"\n/)
    })
  })

  describe('run summary', () => {
    const summary = () => readFileSync(join(dir, 'summary.md'), 'utf8')

    it('names the commit, tree, workflow, CLI and run, before the deploy', () => {
      const repo = join(dir, 'repo')
      mkdirSync(join(repo, '.github/workflows'), { recursive: true })
      writeFileSync(join(repo, '.github/workflows/deploy.yml'), 'x\n')
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' })
        expect(r.status, r.stderr).toBe(0)
        return r.stdout.trim()
      }
      git('init', '-q')
      git('add', '.')
      git('commit', '-q', '-m', 'x')
      program('firebase', 'echo 15.39.0')
      const r = run('Record what is deployed', { GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2', GITHUB_EVENT_NAME: 'push' }, repo)
      expect(r.status, r.out).toBe(0)
      for (const value of [git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'HEAD:.github/workflows/deploy.yml'), '15.39.0', '77, attempt 2, push']) {
        expect(summary()).toContain(value)
      }
      expect(position('Record what is deployed')).toBeLessThan(position('Deploy to Firebase (Hosting + Functions)'))
    })

    it('stops before the deploy when the source cannot be read', () => {
      program('firebase', 'echo 15.39.0')
      expect(run('Record what is deployed', { GIT_CEILING_DIRECTORIES: dir, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'push' }).status).not.toBe(0)
    })

    it.each([
      [{ STARTED: 'true', DEPLOY: 'success', VERIFY: 'failure' }, '**Result: Deploy command succeeded, Hosting check failed**'],
      [{ STARTED: '', DEPLOY: '', VERIFY: '' }, '**Result: Not started: this run did not reach the deploy command**'],
    ])('records the result, whatever it was: %j', (env, line) => {
      expect(run('Record the result', env).status).toBe(0)
      expect(summary()).toContain(line)
      expect(step('Record the result').body).toMatch(/^ {8}if: always\(\)$/m)
      expect(steps.at(-1)!.name).toBe('Record the result')
    })

    it('holds no secret', () => {
      for (const name of ['Record what is deployed', 'Record the result']) expect(step(name).body).not.toMatch(/secrets\./)
    })
  })
})
