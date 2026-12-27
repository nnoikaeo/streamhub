#!/usr/bin/env node
/**
 * Writes the approved Firestore rules to a new temporary directory that an
 * approved deploy can use, and prints where it is and what is in it (F153).
 *
 * It never deploys, reads no credential and uses no network. Same arguments as
 * scripts/verify-firestore-rules.mjs:
 *
 *   npm run rules:bundle -- --expected-project … --database "(default)" …
 */
import { main } from './rulesVerify/main'

await main('bundle')
