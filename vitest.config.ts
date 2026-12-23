import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Need the Firestore emulator: npm run test:emulator (vitest.emulator.config.ts)
    // and npm run test:rules (vitest.rules.config.ts)
    exclude: [...configDefaults.exclude, 'tests/emulator/**', 'tests/rules/**'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
  },
})
