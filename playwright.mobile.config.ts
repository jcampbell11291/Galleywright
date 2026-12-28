// Tests of the Android app's page in a phone-sized Chromium, with the Android
// side played by the test: npm run build:mobile && npx playwright test -c playwright.mobile.config.ts --trace off
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/mobile',
  timeout: 30_000,
  workers: 1,
  reporter: 'list',
  use: { ...devices['Galaxy S24'], launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {} }
})
