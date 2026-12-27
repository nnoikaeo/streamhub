/**
 * The two commands (F153): `rules:verify` compares the active rules with an
 * approved git source; `rules:bundle` prepares the directory an approved deploy
 * would use. Neither writes to Firebase.
 *
 * Order matters and is tested: arguments, git, bundle, credential, API. Nothing
 * reads a credential or opens a connection until all before it has passed.
 */

import { assertSameContent, contentSha256 } from './content'
import { createRulesBundle, withRulesBundle } from './bundle'
import { describeFailure, exitCodeOf, EXIT, failureCode, parseApproval, usage, type Approval, type ExitCode } from './contract'
import { assertCredentialProject, loadServiceAccount, type ServiceAccount } from './credential'
import { googleRulesApi } from './googleRulesApi'
import { readApprovedSource, type ApprovedSource } from './gitSource'
import { readActiveRelease, type ActiveRelease, type RulesApi } from './activeRelease'

export interface Dependencies {
  root: string
  out: (line: string) => void
  err: (line: string) => void
  now: () => Date
  readSource: (root: string, approval: Approval) => ApprovedSource
  loadCredential: () => ServiceAccount
  connect: (account: ServiceAccount) => Promise<RulesApi>
  /** Where bundles are created; the system's temporary directory when absent */
  bundleParent?: string
}

export const realDependencies = (root: string): Dependencies => ({
  root,
  out: line => console.log(line),
  err: line => console.error(line),
  now: () => new Date(),
  readSource: readApprovedSource,
  loadCredential: () => loadServiceAccount(root, process.env),
  connect: googleRulesApi,
})

function fail(error: unknown, command: string, deps: Pick<Dependencies, 'err'>): ExitCode {
  const code = failureCode(error)
  deps.err(describeFailure(code))
  if (exitCodeOf(code) === EXIT.ARGUMENTS) deps.err(`\n${usage(command)}`)
  return exitCodeOf(code)
}

function printApproval(approval: Approval, content: string, deps: Dependencies): void {
  deps.out(`project          : ${approval.project}`)
  deps.out(`database         : ${approval.database}`)
  deps.out(`variant          : ${approval.variant} (${approval.path})`)
  deps.out(`commit           : ${approval.commit}`)
  deps.out(`tree             : ${approval.tree}`)
  deps.out(`git blob id      : ${approval.blob}`)
  deps.out(`source sha-256   : ${content}`)
}

function printActive(active: ActiveRelease, deps: Dependencies): void {
  deps.out(`release          : ${active.releaseName}`)
  deps.out(`ruleset          : ${active.rulesetId}`)
  deps.out(`release updated  : ${active.updateTime}`)
  deps.out(`read at          : ${deps.now().toISOString()}`)
  deps.out(`active sha-256   : ${active.content}`)
}

export async function runVerify(argv: readonly string[], deps: Dependencies): Promise<ExitCode> {
  try {
    const approval = parseApproval(argv)
    const source = deps.readSource(deps.root, approval)
    const bundled = withRulesBundle(source.bytes, approval, bundle => bundle.content, deps.bundleParent)
    printApproval(approval, contentSha256(source.bytes), deps)
    deps.out(`bundle sha-256   : ${bundled}`)

    const account = deps.loadCredential()
    assertCredentialProject(account, approval.project)
    const active = await readActiveRelease(await deps.connect(account), approval.project)
    printActive(active, deps)
    assertSameContent(source.bytes, active.bytes)

    deps.out(`\n✅ VERIFIED: the active rules are byte for byte the approved ${approval.variant} source.`)
    deps.out('This covers identity at the time of the read. Propagation, functional checks and')
    deps.out('approval to deploy or continue are separate, and this command does not know them.')
    return EXIT.VERIFIED
  } catch (error) {
    return fail(error, 'rules:verify', deps)
  }
}

export function runBundle(argv: readonly string[], deps: Dependencies): ExitCode {
  try {
    const approval = parseApproval(argv)
    const source = deps.readSource(deps.root, approval)
    const bundle = createRulesBundle(source.bytes, approval, deps.bundleParent)
    printApproval(approval, contentSha256(source.bytes), deps)
    deps.out(`bundle sha-256   : ${bundle.content}`)
    // Quoted as JSON: a path is data here, whatever characters it holds
    deps.out(`bundle directory : ${JSON.stringify(bundle.dir)}`)
    deps.out(`bundle config    : ${JSON.stringify(bundle.configPath)}`)
    deps.out('\nPrepared only, nothing was deployed. Deploying takes the approved deployment')
    deps.out('runbook, the Firebase CLI version it names, and a separate owner authorization.')
    deps.out('\nDelete the bundle directory when it is no longer needed.')
    return EXIT.VERIFIED
  } catch (error) {
    return fail(error, 'rules:bundle', deps)
  }
}
