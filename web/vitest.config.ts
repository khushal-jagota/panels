import { usageAliases } from "./usage-aliases.mjs";
import { pagePackages } from "./page-packages.mjs";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: usageAliases, dedupe: pagePackages },
  plugins: [svelte()],
  // A test that asks for a page (`@vitest-environment happy-dom`) gets Svelte's browser build.
  environments: { client: { resolve: { conditions: ["browser", "module", "development"] } } },
  // The page script in ../assets is also a part of this app.
  server: { fs: { allow: [".."] } },
  test: {
    // Outside CI, two workers: an uncapped run on the shared VPS starts hundreds of processes.
    maxWorkers: process.env.CI ? undefined : 2,
    environment: "node",
    include: ["tests/**/*.test.ts", "src/lib/usage/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
    unstubGlobals: true,
    server: {
      deps: {
        inline: [/@tanstack\/svelte-query/]
      }
    }
  }
});
