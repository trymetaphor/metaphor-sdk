import { defineConfig } from "vitest/config";

export default defineConfig({
  // No test here reaches another host or opens a browser.
  test: { setupFiles: ["../claude-code/test/network-guard.setup.ts"] },
});
