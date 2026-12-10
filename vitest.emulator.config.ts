import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vitest/config'

/**
 * `npm run test:emulator` — server routes against the real Firestore emulator
 * (`npm run emulators` must be running). Kept out of `npm test`, which needs
 * no emulator and no Java.
 *
 * The environment comes from `.env.emulator` alone, read here by hand. Vite's
 * `loadEnv` is not used on purpose: for any mode it also loads `.env.local`,
 * which holds the production service account.
 */
const env = parseEnv(readFileSync('.env.emulator', 'utf8')) as Record<string, string>

export default defineConfig({
  test: {
    include: ['tests/emulator/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    env,
    // Real round trips and transaction retries under contention
    testTimeout: 30_000,
    fileParallelism: false,
  },
})
