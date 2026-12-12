import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["caught.fixture.ts"], setupFiles: ["../network-guard.setup.ts"] },
});
