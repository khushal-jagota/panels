import wall from "@assets/wrapped/wall.webp?inline";
import you from "@assets/wrapped/you.webp?inline";
import serif from "@assets/fonts/AbrilFatface-Regular.ttf?inline";
import sans from "@assets/fonts/Figtree-Variable.ttf?inline";
import tokens from "@assets/tokens.css?raw";
/** A page of its own cannot load from the app, so it brings the fonts, the cloth and the colors of the felt. */
export const assets = { wall, you };
const own = [
  ...new Map(
    [...tokens.matchAll(/--((?:colour|avatar|felt)[\w-]*):([^;]+);/g)]
      .reverse()
      .map(([, name, value]) => [name, value]),
  ),
]
  .map(([name, value]) => `--${name}:${value}`)
  .join(";");
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: `:root{${own}}@font-face{font-family:WrappedSerif;src:url(${serif})}@font-face{font-family:WrappedSans;font-weight:300 900;src:url(${sans})}`,
  }),
);
