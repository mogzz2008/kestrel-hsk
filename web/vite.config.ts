import { defineConfig } from "vite";
export default defineConfig({
  base: "./",
  build: { target: "es2022", outDir: "dist", chunkSizeWarningLimit: 1500 },
  test: { include: ["test/**/*.test.ts"] },
} as any);
