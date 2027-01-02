import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { usageAliases } from "../../usage-aliases.mjs";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const root = fileURLToPath(new URL(".", import.meta.url));
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

export async function workspace(files) {
  const result = await build({
    root,
    configFile: false,
    logLevel: "error",
    resolve: { alias: usageAliases },
    plugins: [svelte()],
    build: {
      write: false,
      target: "es2022",
      modulePreload: false,
      assetsInlineLimit: (file) =>
        file.endsWith(".felt") ? /\/(centurion|wizard|toadstool|diver|officer)\.felt$/.test(file) : undefined,
      rollupOptions: {
        input: root + "entry.js",
        output: {
          inlineDynamicImports: true,
          format: "iife",
          entryFileNames: "workspace.js",
          assetFileNames: (asset) =>
            asset.names.includes("grain.png") ? "pictures/grain.png" : "characters/[name][extname]",
        },
      },
    },
  });
  const font = readFileSync(new URL("../../../assets/fonts/InterVariable.woff2", import.meta.url)).toString(
    "base64",
  );
  const tokens = read("../../../assets/tokens.css").replace(/@font-face\s*\{[^}]*\}/g, (face) =>
    face.includes("/InterVariable.woff2")
      ? face.replace("/assets/fonts/InterVariable.woff2", "data:font/woff2;base64," + font)
      : "",
  );
  let styles = tokens + read("../../../assets/app.css");
  for (const part of result.output) {
    if (part.type === "chunk") files.set(part.fileName, part.code);
    else if (part.fileName.endsWith(".css")) styles += part.source;
  }
  files.set("workspace.css", styles + read("desk.css"));
  files.set("workspace.html", read("workspace.html"));
}
