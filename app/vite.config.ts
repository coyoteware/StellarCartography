import { defineConfig } from "vitest/config";

// Settings follow Tauri's Vite guide: fixed port, and leave src-tauri to cargo.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "es2022",
    sourcemap: true,
  },
  // `pnpm test`: the UI's tests, in a simulated DOM, with the backend stood
  // in for by @tauri-apps/api/mocks.
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
  },
});
