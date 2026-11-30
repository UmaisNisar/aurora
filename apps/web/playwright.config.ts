import { defineConfig } from '@playwright/test';

const PORT = 5195;

// iPhone-sized viewport on the bundled headless Chromium only. Never the msedge channel: launching it
// headless caused Windows account lockouts on the dev machine.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Software WebGL (swiftshader) is CPU-heavy; too many parallel maps starve each other.
  workers: 4,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'iphone-chromium',
      use: {
        browserName: 'chromium',
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        // Helps MapLibre (WebGL) draw in headless Chromium on Windows.
        launchOptions: { args: ['--use-angle=swiftshader'] },
      },
    },
  ],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
