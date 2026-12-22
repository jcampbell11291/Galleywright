import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'happy-dom',
    // Tests that save and read whole books take about four times as long on GitHub's Windows machines.
    testTimeout: 30_000
  }
})
