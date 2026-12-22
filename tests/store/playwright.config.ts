import { defineConfig } from '@playwright/test'

// Checks the installed Microsoft Store package. Only on Windows, after
// scripts/install-store-test.ps1 has installed it (see .github/workflows/build.yml).
export default defineConfig({ testDir: '.', timeout: 120_000, workers: 1, reporter: 'list' })
