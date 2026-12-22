import type { LayoutRectangle } from './conversation/layout/contracts';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

const SETTLED_FRAMES = 10;
const MAX_FOLLOW_FRAMES = 90;

export interface ViewportReading {
  textEntryFocused: boolean;
  layoutWidth: number;
  layoutHeight: number;
  visual: LayoutRectangle | null;
}

function textEntryFocused(): boolean {
  const element = document.activeElement;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * On iPhone Safari, the visual viewport's offsetTop and element rectangles use different origins,
 * so their difference is used.
 */
export function visualViewportClientRect(): LayoutRectangle | null {
  const visual = window.visualViewport;
  if (!visual) return null;
  const page = document.documentElement.getBoundingClientRect();
  return { top: visual.pageTop + page.top, left: visual.pageLeft + page.left, width: visual.width, height: visual.height };
}

function readViewport(): ViewportReading {
  return {
    textEntryFocused: textEntryFocused(),
    layoutWidth: document.documentElement.clientWidth,
    layoutHeight: document.documentElement.clientHeight,
    visual: visualViewportClientRect(),
  };
}

/**
 * iPhone Safari can report the keyboard-sized screen one last time as the keyboard closes and
 * never again.
 */
export function visibleViewportFrom(reading: ViewportReading, menuOpen = false): LayoutRectangle {
  if ((!reading.textEntryFocused && !menuOpen) || !reading.visual) return { top: 0, left: 0, width: reading.layoutWidth, height: reading.layoutHeight };
  return reading.visual;
}

export function visibleViewport(menuOpen = false): LayoutRectangle {
  return visibleViewportFrom(readViewport(), menuOpen);
}

/**
 * iPhone Safari can leave a page that cannot scroll pushed up behind the closed keyboard, so it
 * is put back at its top.
 */
export function observeVisibleViewport(listener: () => void): () => void {
  let frame = 0;
  let followed = 0;
  let still = 0;
  let last = '';
  function step(): void {
    frame = 0;
    const visual = window.visualViewport;
    const key = `${visual?.pageTop},${visual?.pageLeft},${visual?.offsetTop},${visual?.offsetLeft},${visual?.width},${visual?.height},${document.documentElement.clientWidth},${document.documentElement.clientHeight},${textEntryFocused()}`;
    still = key === last ? still + 1 : 0;
    last = key;
    const root = document.scrollingElement ?? document.documentElement;
    if (!textEntryFocused() && root.scrollHeight <= root.clientHeight && (window.scrollX || window.scrollY)) window.scrollTo(0, 0);
    listener();
    followed += 1;
    if (still < SETTLED_FRAMES && followed < MAX_FOLLOW_FRAMES) frame = requestAnimationFrame(step);
  }
  function follow(): void {
    followed = 0;
    still = 0;
    if (!frame) frame = requestAnimationFrame(step);
  }
  function visibility(): void { if (document.visibilityState === 'visible') follow(); }
  const visual = window.visualViewport;
  visual?.addEventListener('resize', follow);
  visual?.addEventListener('scroll', follow);
  window.addEventListener('resize', follow);
  window.addEventListener('pageshow', follow);
  document.addEventListener('focusin', follow);
  document.addEventListener('focusout', follow);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    cancelAnimationFrame(frame);
    visual?.removeEventListener('resize', follow);
    visual?.removeEventListener('scroll', follow);
    window.removeEventListener('resize', follow);
    window.removeEventListener('pageshow', follow);
    document.removeEventListener('focusin', follow);
    document.removeEventListener('focusout', follow);
    document.removeEventListener('visibilitychange', visibility);
  };
}
