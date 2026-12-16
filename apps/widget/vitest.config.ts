import { defineConfig } from "vitest/config";

// The widget is zero-dependency; its unit tests run under Node against the pure helpers in src/widget-core.ts.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
