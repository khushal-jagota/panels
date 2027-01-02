import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { build } from "vite";
import { stories } from "../../server/sidebar/stories.ts";

const root = import.meta.dirname;
const template = readFileSync(resolve(root, "story.html"), "utf8");
const { chromium } = createRequire(
  resolve(root, "../../tests/e2e/package.json"),
)("@playwright/test");

async function bundleStory(id, input) {
  const entry = resolve(root, "explainers", id + ".ts");
  const sceneFile = resolve(root, "explainers", id + ".scenes.ts");
  const scenes =
    readFileSync(entry, "utf8") +
    (existsSync(sceneFile) ? readFileSync(sceneFile, "utf8") : "");
  const cast = [
    ...new Set(
      [...scenes.matchAll(/character: "(\w+)"/g)].map((match) => match[1]),
    ),
  ];
  const bundle = await build({
    configFile: false,
    root,
    logLevel: "warn",
    resolve: {
      alias: {
        "@wrapped": resolve(root, "../src/lib/wrapped"),
        "@assets": resolve(root, "../../assets"),
        "@story": entry,
      },
    },
    plugins: [
      {
        name: "story-cast",
        enforce: "pre",
        transform(code, path) {
          if (path.endsWith("/avatars/felt.ts"))
            return code.replace(
              "./felt/*.felt",
              "./felt/" +
                (cast.length > 1 ? "{" + cast + "}" : cast[0]) +
                ".felt",
            );
        },
      },
    ],
    build: {
      write: false,
      modulePreload: false,
      assetsInlineLimit: 1e9,
      rollupOptions: { input: resolve(root, input) },
    },
  });
  const [script] = bundle.output;
  if (bundle.output.length !== 1 || script.type !== "chunk")
    throw Error("Expected one script for " + id);
  return script.code;
}

const browser = await chromium.launch({
  args: ["--mute-audio", "--password-store=basic", "--use-mock-keychain"],
});
try {
  for (const { id, title } of stories) {
    const code = await bundleStory(id, "story.ts");
    const html = template
      .replace("<title>Story<", "<title>" + title + "<")
      .replace(
        ' src="./story.ts">',
        () => ">" + code.replaceAll("</script", "<\\/script"),
      );
    const folder = resolve(root, "../../server/sidebar", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(resolve(folder, "index.html"), html);

    const page = await browser.newPage();
    const picture = await page.evaluate(
      (await bundleStory(id, "picture.ts")) + "\nwindow.picture",
    );
    writeFileSync(
      resolve(folder, "picture.webp"),
      Buffer.from(picture.split(",")[1], "base64"),
    );
    await page.close();
  }
} finally {
  await browser.close();
}
