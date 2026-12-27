const IPHONE_BODY_PX = 17;
const LARGEST = 1.5;
/** A screen that is wider has the wide layout, which does not change. */
const PHONE_MOST_PX = 720;

/** The page follows the text size of the iPhone. The browser draws the whole page larger, as if the
 *  screen were narrower, so no part of the app has to know. Only Safari on a touch screen gives the size. */
export function followPhoneTextSize(): void {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport || !CSS.supports("font", "-apple-system-body") || navigator.maxTouchPoints === 0) return;
  const plain = viewport.content;
  const turned = window.matchMedia("(orientation: landscape)");
  const fit = () => {
    const scale = Math.min(LARGEST, Math.max(1, bodySize() / IPHONE_BODY_PX));
    const { width, height } = window.screen;
    const across = turned.matches ? Math.max(width, height) : Math.min(width, height);
    const grows = scale > 1 && across <= PHONE_MOST_PX;
    // Without a width, the browser takes the width of the screen divided by the scale.
    const content = grows ? plain.replace(/width=device-width,\s*initial-scale=[\d.]+/, `initial-scale=${scale.toFixed(3)}`) : plain;
    if (viewport.content !== content) viewport.content = content;
  };
  fit();
  turned.addEventListener("change", fit);
  document.addEventListener("visibilitychange", fit);
}

function bodySize(): number {
  const probe = document.createElement("div");
  probe.style.font = "-apple-system-body";
  document.documentElement.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return size || IPHONE_BODY_PX;
}
