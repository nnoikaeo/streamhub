/** Process wiring shared by the two entry points (F153) */

import { resolve } from 'node:path'
import { describeFailure, exitCodeOf } from './contract'
import { realDependencies, runBundle, runVerify } from './run'

export async function main(command: 'verify' | 'bundle'): Promise<void> {
  // A library that throws outside the awaited call must not print its error either
  const crash = () => {
    console.error(describeFailure('UNEXPECTED'))
    process.exit(exitCodeOf('UNEXPECTED'))
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)

  const deps = realDependencies(resolve(import.meta.dirname, '../..'))
  const argv = process.argv.slice(2)
  const code = command === 'verify' ? await runVerify(argv, deps) : runBundle(argv, deps)
  // A request given up on after its timeout can keep the process alive
  process.stdout.write('', () => process.exit(code))
}
