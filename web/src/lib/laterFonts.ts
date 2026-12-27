const KEPT = "panels.fonts";

/** On a first visit no font file loads before the data of the first screen: over a slow network the fonts took half of the
 *  start. Later visits have the files, and draw with them at once. */
export function holdFonts(): void {
  if (location.protocol === "panels:") return;
  try { if (localStorage.getItem(KEPT)) return; } catch {}
  document.documentElement.toggleAttribute("data-fonts-later", true);
  // A home that does not answer never has its first screen.
  setTimeout(loadFonts, 20_000);
}

let asked = false;
/** The other faces wait for the one of the most text, so that they do not share the network with it. */
export function loadFonts(): void {
  if (asked) return;
  asked = true;
  document.documentElement.removeAttribute("data-fonts-later");
  const [text, ...others] = document.fonts;
  void text?.load()
    .then(() => Promise.all(others.map((face) => face.load())))
    .then(() => localStorage.setItem(KEPT, "1"))
    .catch(() => undefined);
}
