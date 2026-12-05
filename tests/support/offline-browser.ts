import { test } from "@playwright/test";

import { type OriginConnection, withOfflineOrigin } from "./offline-origin-proxy";

// WebKit's emulated offline mode blocks even service-worker navigation responses.
// An unreachable loopback origin exercises the same fetch failures in every engine.
export const offlineTest = test.extend<{ originConnection: OriginConnection }>({
  originConnection: async ({ }, runWithConnection) => {
    await withOfflineOrigin(
      process.env.PLAYWRIGHT_TEST_BASE_URL ?? "http://127.0.0.1:3000",
      runWithConnection,
    );
  },
  baseURL: async ({ originConnection }, runWithBaseURL) => {
    await runWithBaseURL(originConnection.url);
  },
});
