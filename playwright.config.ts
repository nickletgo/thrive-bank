import { defineConfig, devices } from "@playwright/test";

const externalServer = process.env.PLAYWRIGHT_TEST_BASE_URL;
const baseURL =
  externalServer ??
  `http://127.0.0.1:${process.env.PLAYWRIGHT_TEST_PORT ?? 3400}`;
process.env.PLAYWRIGHT_TEST_BASE_URL = baseURL;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  expect: {
    timeout: 15_000,
  },
  webServer: externalServer
    ? undefined
    : {
        command: "node scripts/e2e-server.mjs",
        wait: { stdout: /THRIVE_E2E_READY/ },
        reuseExistingServer: false,
        timeout: 180_000,
      },
  use: {
    baseURL,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "mobile-chrome",
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 375, height: 812 },
      },
    },
    {
      name: "mobile-safari",
      use: {
        ...devices["iPhone 13"],
        viewport: { width: 390, height: 844 },
      },
    },
    {
      name: "tablet-safari",
      use: {
        ...devices["iPad Mini"],
        viewport: { width: 768, height: 1024 },
      },
    },
  ],
});
