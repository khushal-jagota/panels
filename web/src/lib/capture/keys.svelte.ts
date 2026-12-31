/** The keys that point at something. */
export type CaptureKeys = { code: string; alt: boolean; shift: boolean; control: boolean; command: boolean };

export const USUAL_KEYS: CaptureKeys = { code: "KeyS", alt: true, shift: true, control: false, command: false };

export const captureKeys = $state({ keys: USUAL_KEYS });

/** In the order that macOS uses: ⌃⌥⇧⌘. */
export function keysText({ code, alt, shift, control, command }: CaptureKeys): string {
  return (control ? "⌃" : "") + (alt ? "⌥" : "") + (shift ? "⇧" : "") + (command ? "⌘" : "") + code.replace(/^(Key|Digit)/, "");
}

export function pressesKeys(event: KeyboardEvent, keys = captureKeys.keys): boolean {
  return event.code === keys.code && event.altKey === keys.alt && event.shiftKey === keys.shift &&
    event.ctrlKey === keys.control && event.metaKey === keys.command;
}
