import type { CaptureNotice } from './bridge';
import { INSTALLED_NAMES } from './installation_names';

export const APP_ID = INSTALLED_NAMES.mac_app_identifier.newest;
/** The app ID that macOS asked the person about. Apps with the earlier ID saved `true`. */
export type PermissionAnswer = { asked?: string | true };
/** An answer for another ID does not count: this app is not in the list of macOS before macOS asks. */
export const macOSAsked = (known: PermissionAnswer | null): boolean => known?.asked === APP_ID;

type Rect = { x: number; y: number; width: number; height: number };

/** What the helper sees of the permission: the true answer, and the windows that macOS shows for it. */
export interface PermissionSight {
  allowed: boolean;
  settingsInFront: boolean;
  /** System Settings started a moment ago, so its window can still be on the way. */
  settingsOpening?: boolean;
  settings?: Rect;
  dialog?: Rect;
  question?: Rect & { id: number; pid: number };
  /** "… is requesting to bypass the system private window picker", in front of a picture. */
  allowQuestion?: Rect;
}
/** What the guide does next. `ask` opens the page of System Settings. `beside`: the window of macOS that it stands next to. */
export type GuideStep =
  | { do: 'show'; notice: CaptureNotice; beside?: Rect }
  | { do: 'wait' | 'openSettings' | 'denied' | 'allowed' };

/** macOS shows its question a moment after the first try. */
const QUESTION_MS = 3_000;
/** From one window of macOS to the next. */
const BETWEEN_MS = 2_500;
/** We cannot read the list, so the guide also says what to do if the app is not in it. */
const HINT_MS = 12_000;

const show = (title: string, text: string, beside: Rect | undefined, more: { demo?: 'switch' | 'plus'; action?: string; stop?: boolean } = {}): GuideStep =>
  ({ do: 'show', notice: { kind: 'guide', title, text, ...more }, beside });

/**
 * The way from the first question to the permission, one look at a time. macOS decides which windows
 * it shows and in which order, so each step follows from what is on the screen, never from a count.
 */
export function permissionGuide(from: 'question' | 'settings', started: number) {
  let inSettings = from === 'settings';
  let asked = false;
  let quiet = started;
  let turned: number | undefined;
  let hint = started;
  return (seen: PermissionSight, appAllowed: boolean, now: number): GuideStep => {
    if (seen.allowed && appAllowed) return { do: 'allowed' };
    if (seen.question) {
      asked = true;
      quiet = now;
      return show('Choose Open System Settings', 'It opens on the right page.', seen.question);
    }
    if (!inSettings) {
      if (seen.settings && seen.settingsInFront) inSettings = true;
      else if (seen.settingsOpening || now - quiet < (asked ? BETWEEN_MS : QUESTION_MS)) return { do: 'wait' };
      else if (asked) return { do: 'denied' };
      else {
        // The person answered this question long ago, so macOS does not ask again.
        inSettings = true;
        return { do: 'openSettings' };
      }
      hint = now;
    }
    if (seen.allowed) {
      turned ??= now;
      if (seen.dialog) {
        turned = now;
        return show('Choose Quit & Reopen', 'Your staff keep working.', seen.settings);
      }
      if (now - turned < BETWEEN_MS) return { do: 'wait' };
      return show('One step left', 'Regular Staff must open again.', seen.settings, { action: 'Open again', stop: true });
    }
    turned = undefined;
    if (seen.dialog) {
      hint = now;
      return show('Enter your password', 'macOS asks for it before the switch turns on.', seen.settings, { stop: true });
    }
    return Math.floor((now - hint) / HINT_MS) % 2
      ? show('Press + and choose Regular Staff', 'If it is not in the list yet.', seen.settings, { demo: 'plus', stop: true })
      : show('Turn on Regular Staff', 'Then we take you to the next step.', seen.settings, { demo: 'switch', stop: true });
  };
}

const GAP = 18;
/** Next to the window of macOS and never on it. Without one, at the bottom center. */
export function besideWindow(size: { width: number; height: number }, area: Rect, window?: Rect): Rect {
  const within = (value: number, start: number, room: number) => Math.round(Math.max(start, Math.min(start + room, value)));
  const at = (x: number, y: number) => ({ ...size, x: within(x, area.x, area.width - size.width), y: within(y, area.y, area.height - size.height) });
  const bottom = area.y + area.height;
  if (window) {
    const center = window.x + (window.width - size.width) / 2, middle = window.y + (window.height - size.height) / 2;
    if (window.y + window.height + GAP + size.height <= bottom) return at(center, window.y + window.height + GAP);
    if (window.x + window.width + GAP + size.width <= area.x + area.width) return at(window.x + window.width + GAP, middle);
    if (window.x - GAP - size.width >= area.x) return at(window.x - GAP - size.width, middle);
    if (window.y - GAP - size.height >= area.y) return at(center, window.y - GAP - size.height);
  }
  return at(area.x + (area.width - size.width) / 2, bottom - size.height - GAP);
}
