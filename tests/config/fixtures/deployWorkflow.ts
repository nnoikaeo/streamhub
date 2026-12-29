/**
 * Runs the steps of .github/workflows/deploy.yml as the runner does — same
 * text, same `env:`, expressions filled in — inside a throwaway repository and
 * with stand-ins for every program that could reach a network.
 *
 * The stand-ins come first on PATH and refuse what a test did not set up, git
 * may only use local files, and nothing here holds a real value.
 */

import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

export const ROOT = resolve(__dirname, '../../..')
export const WORKFLOW = '.github/workflows/deploy.yml'
export const PROJECT: string = JSON.parse(readFileSync(join(ROOT, '.firebaserc'), 'utf8')).projects.default
/** Quotes, a dollar, backticks, backslashes, a newline, shell and YAML syntax */
export const SENTINEL = 'SENTINEL\'"$(touch pwned)`touch pwned`\\n%s ${HOME} \' ; touch pwned #'

export interface Step { name: string, body: string, env: Record<string, string>, script: string }

export function stepsOf(source: string): Step[] {
  return source.split(/^ {6}- name: /m).slice(1).map((text) => {
    const lines = text.split('\n')
    const block = (key: string, indent: number) => {
      const start = lines.findIndex(l => l.startsWith(`        ${key}`))
      if (start < 0) return []
      const rest = lines.slice(start + 1)
      const end = rest.findIndex(l => l.trim() !== '' && !l.startsWith(' '.repeat(indent)))
      return rest.slice(0, end < 0 ? undefined : end).map(l => l.slice(indent))
    }
    const env = Object.fromEntries(block('env:', 10).filter(l => /^\w+: /.test(l)).map((l) => {
      const at = l.indexOf(': ')
      return [l.slice(0, at), l.slice(at + 2).replace(/^'(.*)'$/, '$1')]
    }))
    const inline = lines.find(l => /^ {8}run: (?!\|)/.test(l))
    return { name: lines[0]!.trim(), body: lines.slice(1).join('\n'), env, script: inline ? inline.slice(13) : block('run: |', 10).join('\n') }
  })
}

export const credential = (over: Record<string, unknown> = {}) => JSON.stringify({
  type: 'service_account', project_id: PROJECT, private_key: SENTINEL, client_email: 'deploy@synthetic.invalid', ...over,
}, null, 2)

export const PUBLIC_ENV = {
  NUXT_PUBLIC_FIREBASE_API_KEY: 'synthetic-api-key',
  NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'synthetic.invalid',
  NUXT_PUBLIC_FIREBASE_PROJECT_ID: PROJECT,
  NUXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'synthetic-bucket.invalid',
  NUXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '123',
  NUXT_PUBLIC_FIREBASE_APP_ID: '1:123:web:abc',
}
const secrets = () => ({ FIREBASE_PROJECT_ID: PROJECT, FIREBASE_SERVICE_ACCOUNT: credential(), ...PUBLIC_ENV }) as Record<string, string>

/** One answer of the live site. `cut`: the transfer breaks off after the body. No status: no answer at all. No body: curl writes no file. */
export interface Answer { status?: string, body?: string, cut?: boolean }

export class Sandbox {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), 'deploy-workflow-')))
  readonly repo = join(this.dir, 'repo')
  readonly temp = join(this.dir, 'temp')
  readonly bin = join(this.dir, 'bin')
  readonly summary = join(this.dir, 'summary.md')
  readonly output = join(this.dir, 'output')
  secrets = secrets()
  steps: Record<string, { outcome?: string, outputs?: Record<string, string> }> = {}
  /** What GitHub says `main` is. Null: the read fails. */
  remote: string | null
  readonly head: string

  constructor(readonly workflow = readFileSync(join(ROOT, WORKFLOW), 'utf8')) {
    for (const d of [this.repo, this.temp, this.bin]) mkdirSync(d)
    for (const f of ['.firebaserc', 'firebase.json', 'package.json', 'package-lock.json', '.nvmrc', 'scripts/generate-spa-index.mjs', 'scripts/deployGuard.mjs']) {
      // The text, never a link: a test that edits its copy must not reach the original
      if (existsSync(join(ROOT, f))) this.write(f, readFileSync(join(ROOT, f), 'utf8'))
    }
    this.write(WORKFLOW, workflow)
    this.write('.gitignore', '.output\n')
    this.git('init', '-q', '-b', 'main')
    this.commit()
    this.head = this.git('rev-parse', 'HEAD')
    this.remote = `${this.head}\trefs/heads/main\n`

    const git = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    this.program('git', `
      case " $* " in
        *" ls-remote "*) echo "$*" >> "$SANDBOX/ls-remote-calls"; [ -f "$SANDBOX/remote" ] || { echo "fatal: $SENTINEL_URL" >&2; exit 128; }; cat "$SANDBOX/remote" ;;
        *" fetch "*|*" clone "*|*" pull "*|*" push "*) exit 97 ;;
        *) exec '${git}' "$@" ;;
      esac`)
    for (const name of ['curl', 'npm', 'npx', 'gh', 'gcloud', 'wget']) this.program(name, 'echo "$0 is not set up" >&2; exit 97')
    this.program('sleep', 'echo "$1" >> "$SANDBOX/slept"')
    this.program('firebase', `
      if [ "$1" = --version ]; then echo 15.39.0; exit; fi
      printf '%s\\n' "$*" >> "$SANDBOX/deploys"
      printf '%s' "$GOOGLE_APPLICATION_CREDENTIALS" > "$SANDBOX/credential-path"
      cp "$GOOGLE_APPLICATION_CREDENTIALS" "$SANDBOX/credential-seen"
      ls -l "$GOOGLE_APPLICATION_CREDENTIALS" | cut -c1-10 > "$SANDBOX/credential-mode"
      env > "$SANDBOX/deploy-env"
      echo log > firebase-debug.log
      exit "$(cat "$SANDBOX/deploy-exit" 2>/dev/null || echo 0)"`)
  }

  remove() { rmSync(this.dir, { recursive: true, force: true }) }
  file(name: string) { return join(this.dir, name) }
  read(name: string) { return readFileSync(this.file(name), 'utf8') }
  has(name: string) { return existsSync(this.file(name)) }
  write(path: string, text: string) { mkdirSync(dirname(join(this.repo, path)), { recursive: true }); writeFileSync(join(this.repo, path), text) }
  program(name: string, text: string) { writeFileSync(join(this.bin, name), `#!/usr/bin/env bash\n${text}\n`); chmodSync(join(this.bin, name), 0o755) }
  git(...args: string[]) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  commit() { this.git('add', '-A'); this.git('commit', '-q', '--allow-empty', '-m', 'x') }

  /** The page exactly as the real generator writes it */
  buildPage(env: Record<string, string> = {}) {
    this.write('.output/server/chunks/build/client.precomputed.mjs',
      'export default { dependencies: { a: { scripts: { a: { isEntry: true, file: "entry.new.js", css: ["entry.new.css"] } } } } }\n')
    this.write('.output/public/_nuxt/entry.new.js', '')
    const r = spawnSync(process.execPath, ['scripts/generate-spa-index.mjs'], {
      cwd: this.repo, encoding: 'utf8', env: { PATH: process.env.PATH, ...PUBLIC_ENV, NUXT_PUBLIC_USE_FIRESTORE: 'true', NUXT_PUBLIC_USE_JSON_MOCK: 'false', ...env },
    })
    if (r.status !== 0) throw new Error(r.stderr)
    return this.page()
  }
  page() { return readFileSync(join(this.repo, '.output/public/index.html'), 'utf8') }

  live(answers: Answer[]) {
    for (const f of readdirSync(this.dir)) if (/^(status|body|cut)-\d+$|^(requests|slept)$/.test(f)) rmSync(this.file(f))
    answers.forEach(({ status = '', body, cut }, i) => {
      writeFileSync(this.file(`status-${i + 1}`), status)
      if (body !== undefined) writeFileSync(this.file(`body-${i + 1}`), body)
      if (cut) writeFileSync(this.file(`cut-${i + 1}`), '')
    })
    this.program('curl', `
      printf '%s\\n' "$*" >> "$SANDBOX/requests"
      n=$(grep -c '' "$SANDBOX/requests")
      [ "$n" -gt ${answers.length} ] && n=${answers.length}
      status=$(<"$SANDBOX/status-$n")
      [ -n "$status" ] || { echo "curl: (28) timed out" >&2; printf 000; exit 28; }
      while [ $# -gt 0 ]; do [ "$1" = --output ] && [ -f "$SANDBOX/body-$n" ] && cp "$SANDBOX/body-$n" "$2"; shift; done
      printf '%s' "$status"
      [ ! -f "$SANDBOX/cut-$n" ] || exit 18`)
  }
  get requests() { return this.has('requests') ? this.read('requests').trim().split('\n') : [] }
  get deploys() { return this.has('deploys') ? this.read('deploys').trim().split('\n') : [] }

  step(name: string): Step {
    const found = stepsOf(this.workflow).filter(s => s.name === name)
    if (found.length !== 1) throw new Error(`${found.length} steps are called "${name}"`)
    return found[0]!
  }

  /** Fills in ${{ }} as GitHub does: as text, before any shell sees it */
  private render(text: string) {
    return text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => {
      const [context, a, b, c] = expression.split('.')
      if (context === 'secrets') return this.secrets[a!] ?? ''
      if (expression === 'runner.temp') return this.temp
      if (context === 'steps') return (b === 'outcome' ? this.steps[a!]?.outcome : this.steps[a!]?.outputs?.[c!]) ?? ''
      throw new Error(`no value for ${expression}`)
    })
  }

  private prepare(name: string, env: Record<string, string>) {
    if (this.remote === null) rmSync(this.file('remote'), { force: true })
    else writeFileSync(this.file('remote'), this.remote)
    const step = this.step(name)
    writeFileSync(this.file('step.sh'), this.render(step.script))
    return {
      cwd: this.repo,
      env: {
        PATH: [this.bin, dirname(process.execPath), process.env.PATH].join(delimiter),
        HOME: this.dir, SANDBOX: this.dir, SENTINEL_URL: SENTINEL, GIT_ALLOW_PROTOCOL: 'file', GIT_CEILING_DIRECTORIES: this.dir,
        RUNNER_TEMP: this.temp, GITHUB_STEP_SUMMARY: this.summary, GITHUB_OUTPUT: this.output,
        GITHUB_SHA: this.head, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1',
        GITHUB_SERVER_URL: 'https://github.invalid', GITHUB_REPOSITORY: 'owner/repo',
        FIREBASE_TOOLS_VERSION: this.workflow.match(/^ {6}FIREBASE_TOOLS_VERSION: (.*)$/m)?.[1] ?? '',
        ...Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, this.render(v)])),
        ...env,
      } as unknown as NodeJS.ProcessEnv,
    }
  }

  run(name: string, env: Record<string, string> = {}) {
    const r = spawnSync('bash', ['-e', this.file('step.sh')], { ...this.prepare(name, env), encoding: 'utf8', timeout: 20_000 })
    if (r.error) throw r.error
    return { status: r.status, out: r.stdout + r.stderr }
  }

  /** Starts a step, sends the signal once `ready` exists, and waits for the end */
  async signal(name: string, signal: NodeJS.Signals, ready: string) {
    const child = spawn('bash', ['-e', this.file('step.sh')], { ...this.prepare(name, {}), stdio: 'ignore' })
    const ended = new Promise<number | null>(done => child.on('exit', code => done(code)))
    for (let i = 0; i < 500 && !this.has(ready); i++) await new Promise(r => setTimeout(r, 10))
    if (!this.has(ready)) { child.kill('SIGKILL'); throw new Error(`${ready} never appeared`) }
    child.kill(signal)
    return ended
  }
}
