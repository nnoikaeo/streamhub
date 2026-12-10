import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Needs a running Firestore emulator: npm run test:emulator (vitest.emulator.config.ts)
    exclude: [...configDefaults.exclude, 'tests/emulator/**'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
  },
})
