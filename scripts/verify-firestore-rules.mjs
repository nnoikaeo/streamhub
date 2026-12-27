#!/usr/bin/env node
/**
 * Read-only check that the Firestore rules a project is running are exactly the
 * ones that were approved (F153).
 *
 * CI cannot deploy rules, so they are deployed by hand, and a rules file that is
 * merged but never deployed looks exactly like one that is live. This reads the
 * active `cloud.firestore` release and compares it, byte for byte, with one git
 * blob of one commit in one named project.
 *
 * All arguments are required; without them it exits 2 before reading a
 * credential or using the network. `--print`, which dumped the live source, is
 * gone: the Firebase console shows it.
 *
 *   npm run rules:verify -- \
 *     --expected-project <PROJECT> --database "(default)" --variant R-new \
 *     --commit <COMMIT> --tree <TREE> --blob <BLOB>
 *
 * Run it from a clean checkout of the approved commit. Credential:
 * GOOGLE_SERVICE_ACCOUNT_KEY or GOOGLE_APPLICATION_CREDENTIALS, from the
 * environment or .env.local. Exit codes: scripts/rulesVerify/contract.ts.
 */
import { main } from './rulesVerify/main'

await main('verify')
