import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { usageAliases } from "../../usage-aliases.mjs";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync } from "node:fs";

const root = fileURLToPath(new URL(".", import.meta.url));
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

export async function workspace(files) {
  const sidebar = "../../../server/sidebar/";
  for (const dir of readdirSync(new URL(sidebar, import.meta.url), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const story = read(sidebar + dir.name + "/index.html");
    const code = story.match(/<script type="module">([^]*?)<\/script>/)?.[1];
    if (!code) throw new Error("Missing story script for " + dir.name);
    files.set("workspace-stories/" + dir.name + ".js", `(async () => { "use strict";\n${code}\n})();\n`);
  }
  const result = await build({
    root,
    base: "./",
    configFile: false,
    logLevel: "error",
    resolve: {
      alias: [
        ...Object.entries(usageAliases).map(([find, replacement]) => ({ find, replacement })),
        // Desk supplies BoardRoute's external pane, including all destinations the sample can open.
        {
          find: /^\.\.\/(?:routes\/(?:Ticket|Review|Settings|FilePreview|WhatHasChanged)Route|components\/(?:ManagerWorkspace|ChiefConversation))\.svelte$/,
          replacement: root + "external.js",
        },
        { find: "../ManagedHtmlDocument.svelte", replacement: root + "StoryFrame.svelte" },
        { find: "../savedEntries", replacement: root + "external.js" },
        // The sandbox keeps text in memory and has no saved chat to recover.
        { find: "../../lib/review/lateDrafts", replacement: root + "external.js" },
        // None of the sample records has an embedded chart.
        { find: /^.*\/PageChart\.svelte$/, replacement: root + "external.js" },
        { find: "../lib/conversation/preview.svelte", replacement: root + "activity.js" },
      ],
    },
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
  const font = files.get("docs/inter.woff2").toString("base64");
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
