import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    globals: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts", "src/server.ts", "src/types.ts"],
      thresholds: {
        lines: 85,
        statements: 85,
        functions: 85,
        branches: 70
      }
    }
  }
});
