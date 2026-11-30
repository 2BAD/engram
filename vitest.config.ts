import { coverageConfigDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: ['packages/*'],
    passWithNoTests: true,
    coverage: {
      include: ['packages/*/source/**/*.ts'],
      exclude: ['**/build/**', '**/source/cli/bin.ts', '**/source/worker/main.ts', ...coverageConfigDefaults.exclude],
      provider: 'v8',
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: 80
      }
    }
  }
})
