import type { CaptureKeys, CaptureKeysView } from "../../../../desktop/src/bridge";
import { desktopBridge } from "../../desktop/bridge";

/** The keys that point at something. A browser and an older Mac app always have these. */
const USUAL_KEYS: CaptureKeys = { code: "KeyS", alt: true, shift: true, control: false, command: false };

/** `taken`: another app on this Mac has the keys. */
export const captureKeys = $state<CaptureKeysView>({ keys: USUAL_KEYS, taken: false });

export function followCaptureKeys(changed: () => void): (() => void) | undefined {
  return desktopBridge()?.onCaptureKeys?.(view => { Object.assign(captureKeys, view); changed(); });
}
export const changeCaptureKeys = () => { void desktopBridge()?.changeCaptureKeys?.(); };

/** In the order that macOS uses. */
export function keyGlyphs({ code, alt, shift, control, command }: CaptureKeys): string[] {
  return [control && "⌃", alt && "⌥", shift && "⇧", command && "⌘", code.replace(/^(Key|Digit)/, "")].filter(glyph => !!glyph) as string[];
}
export const keysText = (keys: CaptureKeys) => keyGlyphs(keys).join("");

export function pressesKeys(event: KeyboardEvent, keys = captureKeys.keys): boolean {
  return event.code === keys.code && event.altKey === keys.alt && event.shiftKey === keys.shift &&
    event.ctrlKey === keys.control && event.metaKey === keys.command;
}
