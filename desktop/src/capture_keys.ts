import { globalShortcut } from 'electron';
import type { CaptureKeys, CaptureKeysView } from './bridge';
import { readJson, writeJson } from './stored_json';

const SWITCH = 'capture-shortcut.json';
const CHOICE = 'capture-keys.json';
const USUAL: CaptureKeys = { code: 'KeyS', alt: true, shift: true, control: false, command: false };

const letter = (keys: CaptureKeys) => keys.code.replace(/^(Key|Digit)/, '');
/** In the order that macOS uses. */
export const keysText = (keys: CaptureKeys) =>
  (keys.control ? '⌃' : '') + (keys.alt ? '⌥' : '') + (keys.shift ? '⇧' : '') + (keys.command ? '⌘' : '') + letter(keys);
export const accelerator = (keys: CaptureKeys) =>
  [keys.control && 'Control', keys.alt && 'Alt', keys.shift && 'Shift', keys.command && 'Command', letter(keys)].filter(Boolean).join('+');
export function isCaptureKeys(value: unknown): value is CaptureKeys {
  const keys = value as CaptureKeys | null;
  return typeof keys?.code === 'string' && /^(Key[A-Z]|Digit\d)$/.test(keys.code) && !!(keys.alt || keys.control || keys.command);
}

/** The keys that show a window to the staff, in every app. */
export function captureKeys(press: () => void, changed: () => void, nobodyTakes: (letter: string, modifiers: number) => Promise<boolean>) {
  const stored = readJson<CaptureKeys>(CHOICE);
  let keys = isCaptureKeys(stored) ? stored : USUAL;
  let on = readJson<boolean>(SWITCH) !== false;
  let held = false;
  let taken = false;
  let paused = false;
  const hold = () => { held ||= !paused && globalShortcut.register(accelerator(keys), press); };
  const letGo = () => { if (held) globalShortcut.unregister(accelerator(keys)); held = false; };
  // The numbers of Carbon.
  const ask = (keys: CaptureKeys) => nobodyTakes(letter(keys),
    (keys.command ? 256 : 0) + (keys.shift ? 512 : 0) + (keys.alt ? 2048 : 0) + (keys.control ? 4096 : 0)).catch(() => true);
  /** One at a time: each question takes the keys alone for a moment, and two would find each other. */
  let last: Promise<unknown> = Promise.resolve();
  const free = (keys: CaptureKeys): Promise<boolean> => {
    const answer = last.then(() => ask(keys));
    last = answer;
    return answer;
  };
  /** macOS lets us register keys that another app holds alone, and then no press arrives. */
  async function look() {
    const asked = keys, isFree = await free(asked);
    const next = on && (!held || !isFree);
    if (paused || asked !== keys || next === taken) return;
    taken = next;
    changed();
  }
  if (on) hold();
  void look();
  return {
    view: (): CaptureKeysView => ({ keys, taken }),
    text: () => keysText(keys),
    accelerator: () => accelerator(keys),
    on: () => on,
    /** The other app can have taken the keys or given them back. */
    retry() { if (on) hold(); void look(); },
    async turn(next: boolean) {
      on = next;
      if (on) hold(); else letGo();
      writeJson(SWITCH, on);
      changed();
      await look();
    },
    /** While the person presses new keys, the old ones must not take a picture. */
    pause() { paused = true; letGo(); },
    resume() { paused = false; if (on) hold(); },
    free,
    use(next: CaptureKeys) {
      letGo();
      paused = false;
      keys = next;
      on = true;
      taken = false;
      hold();
      changed();
      void look();
      writeJson(CHOICE, keys);
      writeJson(SWITCH, true);
    },
    end: letGo,
  };
}
export type CaptureShortcut = ReturnType<typeof captureKeys>;
