import { defineConfig } from 'vitest/config'

/**
 * `npm run test:rules` — firestore.rules on the real Firestore emulator, through
 * @firebase/rules-unit-testing. The npm script wraps this in
 * `firebase emulators:exec --only firestore --project demo-streamhub`, which
 * starts the emulator, sets FIRESTORE_EMULATOR_HOST and stops it afterwards.
 * tests/rules/harness.ts refuses a non-loopback host or a non-demo project.
 *
 * Kept out of `npm test`, which needs no emulator and no Java. No setupFiles:
 * these tests import no app or server code, only the rules file.
 */
export default defineConfig({
  test: {
    include: ['tests/rules/**/*.rules.test.ts'],
    environment: 'node',
    // One emulator, one database: files must not clear each other's seed
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
