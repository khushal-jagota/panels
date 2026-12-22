import { fileURLToPath } from "node:url";

export const usageAliases = {
  "@t3tools/contracts": fileURLToPath(new URL("./src/lib/usage/contracts/index.ts", import.meta.url)),
  "vite-plus/test": "vitest",
};
