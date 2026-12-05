import { mkdirSync } from "node:fs";
import { defineConfig } from "vitest/config";

mkdirSync(new URL("./test-results/", import.meta.url), { recursive: true });

export default defineConfig({
  resolve: {
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
    },
  },
  test: {
    environment: "node",
    fileParallelism: false,
    include: ["tests/integration/**/*.test.ts"],
    hookTimeout: 120_000,
    testTimeout: 15_000,
  },
});
