import { usageAliases } from "./usage-aliases.mjs";
import { pagePackages } from "./page-packages.mjs";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";
import { appFold } from "./build/app-fold.mjs";
import { startFiles } from "./build/start-files.mjs";
import { markdownWorkerPlugins } from "./build/markdown-worker.mjs";

const backend = process.env.REGULAR_STAFF_WEB_BACKEND || "http://127.0.0.1:8787";

export default defineConfig({
  base: "/_app/",
  resolve: { alias: usageAliases, dedupe: pagePackages },
  plugins: [svelte(), appFold(), startFiles()],
  worker: { plugins: markdownWorkerPlugins },
  build: {
    outDir: "dist",
    emptyOutDir: true
  },
  server: {
    // The page script in ../assets is also a part of this app.
    fs: { allow: [".."] },
    host: "127.0.0.1",
    port: 5173,
    strictPort: false,
    proxy: {
      "/api": {
        target: backend,
        // The server compares the page's address with the Host, so the proxy must keep it.
        changeOrigin: false,
        ws: true
      },
      "/assets": {
        target: backend,
        changeOrigin: true
      },
      "/static": {
        target: backend,
        changeOrigin: true
      }
    }
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: false,
    proxy: {
      "/api": {
        target: backend,
        // The server compares the page's address with the Host, so the proxy must keep it.
        changeOrigin: false,
        ws: true
      },
      "/assets": {
        target: backend,
        changeOrigin: true
      },
      "/static": {
        target: backend,
        changeOrigin: true
      }
    }
  }
});
