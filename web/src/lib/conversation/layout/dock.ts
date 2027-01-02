import { conversationMotion } from '../surfaceMotion';
import { observeVisibleViewport, visibleViewport } from '../../keyboardViewport';
import { restingHostRect, visibleHostBounds } from './geometry';
import { phonePlace } from '../../pageMove/travel.svelte';
import { layoutChangesJump } from '../../pageMove/artifactViewer.svelte';

/** The dock fires this on its host when `data-conversation-dock-transition` is removed, so a
 *  conversation that held work for the open wakes once, with the final geometry in place. */
export const DOCK_TRANSITION_END = 'conversation-dock-transition-end';

export function conversationDock(host: HTMLElement): { destroy(): void } {
  let pane: HTMLElement | null = null;
  let composer: HTMLElement | null = null;
  let reader: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let state: string | undefined;
  let lastHeight = 0;
  let readerHeight = 0;
  let frame = 0;
  let hovered = false;
  let mousePoint: { x: number; y: number } | null = null;
  let cachedTargetEl: HTMLElement | null = null;
  let cachedTargetHeight: number | null = null;
  let cachedGap: number | null = null;
  // Remember the press before outside dismissal can return an open pane to rest.
  let backgroundPress: { id: number; x: number; y: number } | null = null;
  function readTargetHeight(el: HTMLElement): number {
    if (cachedTargetEl !== el || cachedTargetHeight === null) {
      cachedTargetEl = el;
      cachedTargetHeight = parseFloat(getComputedStyle(el).getPropertyValue('--conversation-target')) || 0;
    }
    return cachedTargetHeight;
  }
  function readGap(): number {
    if (cachedGap === null) {
      cachedGap = parseFloat(getComputedStyle(host).getPropertyValue('--space-6')) || 0;
    }
    return cachedGap;
  }
  function outsideInput(target: EventTarget | null): target is Element {
    return target instanceof Element && target.closest('[data-conversation-box]') === null;
  }
  function allowedBackground(target: EventTarget | null): target is Element {
    return outsideInput(target) && !!layer?.contains(target)
      && target.closest('button, a, input, textarea, select, [role="button"], [role="listbox"], [contenteditable="true"]') === null;
  }
  function press(event: PointerEvent): void {
    backgroundPress = event.isPrimary && event.button === 0
      && pane?.dataset.conversationState === 'rest' && allowedBackground(event.target)
      ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }
  function movePress(event: PointerEvent): void {
    if (backgroundPress && (event.pointerId !== backgroundPress.id
      || event.clientX !== backgroundPress.x || event.clientY !== backgroundPress.y)) backgroundPress = null;
  }
  function cancelPress(): void { backgroundPress = null; }
  function activateBackground(event: MouseEvent): void {
    const origin = backgroundPress;
    backgroundPress = null;
    if (!origin || event.button !== 0 || pane?.dataset.conversationState !== 'rest'
      || !allowedBackground(event.target)) return;
    pane.querySelector<HTMLButtonElement>('[data-conversation-expand]')?.click();
  }
  const set = (name: string, value: number) => {
    const text = `${value}px`;
    if (host.style.getPropertyValue(name) !== text) host.style.setProperty(name, text);
  };
  function pointer(event: PointerEvent): void {
    movePress(event);
    if (!layer) return;
    mousePoint = event.pointerType === 'mouse' && event.type !== 'pointerleave' ? { x: event.clientX, y: event.clientY } : null;
    hovered = event.pointerType === 'mouse' && event.type !== 'pointerleave'
      && event.target instanceof Node && layer.contains(event.target)
      && outsideInput(event.target);
    host.toggleAttribute('data-conversation-dock-hover', hovered);
  }
  function endTransition(): void {
    host.removeAttribute('data-conversation-dock-transition');
    host.dispatchEvent(new CustomEvent(DOCK_TRANSITION_END, { bubbles: true }));
  }
  function releaseReader(): void {
    if (!reader) return;
    reader.style.removeProperty('height');
    reader.style.removeProperty('flex');
    reader.inert = false;
    reader.removeAttribute('aria-hidden');
  }
  let structureDirty = true;
  function measure(): void {
    frame = 0;
    if (structureDirty || (pane && !pane.isConnected) || (composer && !composer.isConnected) || (reader && !reader.isConnected)) {
      structureDirty = false;
      const nextPane = host.querySelector<HTMLElement>('[data-conversation-pane]');
      if (nextPane !== pane) { if (pane) sizes.unobserve(pane); pane = nextPane; if (pane) sizes.observe(pane); }
      const nextComposer = host.querySelector<HTMLElement>('[data-conversation-composer]');
      if (nextComposer !== composer) { if (composer) sizes.unobserve(composer); composer = nextComposer; if (composer) sizes.observe(composer); }
      reader = host.querySelector<HTMLElement>('.ticket-reading, .manager-reading');
      layer = pane?.closest<HTMLElement>('.conversation-layer') ?? null;
    }
    const menuOpen = !!pane?.querySelector('.chat-menu, .chat-add-menu, .listbox-picker-panel, .chat-overflow-menu');
    const publish = (bounds: ReturnType<typeof visibleHostBounds>): void => {
      set('--conversation-visible-top', bounds.top);
      set('--conversation-visible-bottom', bounds.bottom);
      set('--conversation-visible-left', bounds.left);
      set('--conversation-visible-right', bounds.right);
      set('--conversation-visible-height', bounds.height);
    };
    const readComposer = () => {
      if (!composer) return null;
      const top = composer.getBoundingClientRect().top;
      const overflow = composer.scrollHeight > composer.clientHeight + 1;
      const composerMenuOpen = composer.querySelector('.chat-menu') !== null;
      const threshold = composerMenuOpen ? readTargetHeight(pane ?? composer) + readGap() : 0;
      return { top, overflow, composerMenuOpen, threshold };
    };
    const writeComposer = (
      measured: NonNullable<ReturnType<typeof readComposer>>,
      rect: ReturnType<typeof restingHostRect>,
      bounds: ReturnType<typeof visibleHostBounds>,
    ): void => {
      const popupRoom = Math.max(0, measured.top - rect.top - bounds.top);
      set('--conversation-popup-height', popupRoom);
      composer!.toggleAttribute(
        'data-conversation-composer-constrained',
        measured.overflow || (measured.composerMenuOpen && popupRoom < measured.threshold),
      );
    };

    const nextState = pane && layer ? pane.dataset.conversationState : undefined;
    const stateChanged = !!(pane && layer && nextState !== state);
    const initialRest = stateChanged && state === undefined && (nextState ?? 'rest') === 'rest';

    if (!stateChanged || initialRest) {
      // Batch all DOM reads before any DOM writes to avoid forced reflows on mount and steady state.
      const rect = restingHostRect(host);
      const bounds = visibleHostBounds(rect, visibleViewport(menuOpen));
      const inTransition = !initialRest && host.hasAttribute('data-conversation-dock-transition');
      const measuredLayerHeight = pane && layer ? layer.getBoundingClientRect().height : 0;
      const measuredReaderHeight = pane && layer && reader && (initialRest || (state !== 'opened' && !inTransition))
        ? reader.getBoundingClientRect().height
        : null;
      let nextHovered = hovered;
      if (initialRest && layer) {
        const target = mousePoint ? document.elementFromPoint(mousePoint.x, mousePoint.y) : null;
        nextHovered = !!target && layer.contains(target) && outsideInput(target);
      }
      const composerMeasurement = readComposer();

      publish(bounds);
      if (pane && layer) {
        if (initialRest) {
          state = nextState;
          host.dataset.conversationDockState = 'rest';
          if (reader) {
            reader.inert = false;
            reader.removeAttribute('aria-hidden');
          }
          layer.style.removeProperty('height');
          hovered = nextHovered;
          host.toggleAttribute('data-conversation-dock-hover', hovered);
          layer.style.removeProperty('--conversation-dock-line');
          if (host.hasAttribute('data-conversation-dock-transition')) endTransition();
          releaseReader();
        }
        lastHeight = measuredLayerHeight;
        // The page under a floating dock keeps this much room at its end, so its last line can
        // always scroll clear of the dock however tall a draft or an unread excerpt makes it.
        if (state !== 'opened' && !inTransition) {
          set('--conversation-layer-height', lastHeight);
          // A message preview changes the bottom of the document. Publish readiness after its height.
          pane.toggleAttribute('data-rest-measured', !pane.hasAttribute('data-rest-pending'));
        }
        if (measuredReaderHeight !== null) readerHeight = measuredReaderHeight;
      }
      if (composerMeasurement) writeComposer(composerMeasurement, rect, bounds);
      return;
    }

    const activePane = pane!;
    const activeLayer = layer!;
    const previousState = state;
    const motion = conversationMotion(activePane);
    const from = motion.active(activeLayer) ? activeLayer.getBoundingClientRect().height : lastHeight;
    // On a phone the whole page moves instead (lib/phone/pages).
    // Behind an artifact's fade the conversation returns to rest at once: the file covers it.
    const willAnimate = previousState !== undefined && from > 0 && !phonePlace.on && !layoutChangesJump();
    const fromLine = willAnimate ? parseFloat(getComputedStyle(activeLayer, '::before').opacity) : 1;
    const lockedReaderHeight = previousState !== undefined && reader && !reader.style.height
      ? (readerHeight || reader.getBoundingClientRect().height)
      : null;

    motion.cancel(activeLayer);
    if (lockedReaderHeight !== null && reader) {
      reader.style.height = `${lockedReaderHeight}px`;
      reader.style.flex = 'none';
    }
    state = nextState;
    host.dataset.conversationDockState = nextState ?? 'rest';
    if (reader) {
      reader.inert = nextState === 'opened';
      if (nextState === 'opened') reader.setAttribute('aria-hidden', 'true');
      else reader.removeAttribute('aria-hidden');
    }
    activeLayer.style.removeProperty('height');
    if (!willAnimate) {
      activeLayer.style.removeProperty('--conversation-dock-line');
      // The move cancelled above never reaches its own end.
      if (host.hasAttribute('data-conversation-dock-transition')) endTransition();
      if (nextState !== 'opened') releaseReader();
    }

    // The state can change the host's own size, so the dock destination must be read after
    // the state changes. Batch all post-state reads before post-state writes.
    const rect = restingHostRect(host);
    const bounds = visibleHostBounds(rect, visibleViewport(menuOpen));
    const measuredLayerHeight = activeLayer.getBoundingClientRect().height;
    const wanted = nextState === 'opened' ? bounds.height : measuredLayerHeight;
    let nextHovered = hovered;
    if (nextState !== 'opened') {
      const target = mousePoint ? document.elementFromPoint(mousePoint.x, mousePoint.y) : null;
      nextHovered = !!target && activeLayer.contains(target) && outsideInput(target);
    }
    const measuredReaderHeight = reader && nextState !== 'opened' && !willAnimate
      ? reader.getBoundingClientRect().height
      : null;
    const composerMeasurement = readComposer();

    publish(bounds);
    if (nextState !== 'opened') {
      hovered = nextHovered;
      host.toggleAttribute('data-conversation-dock-hover', hovered);
    }
    if (willAnimate) {
      // Keep it bottom anchored throughout return. Rejoining the row is the final step.
      host.setAttribute('data-conversation-dock-transition', '');
      const movingLayer = activeLayer;
      // v9 (14): the dock's top edge fades with the dock: out over the start of opening,
      // and in over the end of the return, so it never shows alone on a tall moving layer
      // and never arrives after the dock lands.
      const toLine = nextState === 'opened' ? 0 : 1;
      void motion.move(activeLayer, progress => {
        movingLayer.style.height = `${from + (wanted - from) * progress}px`;
        movingLayer.style.setProperty('--conversation-dock-line', String(dockEdgeOpacity(fromLine, toLine, progress)));
      }, undefined, () => {
        movingLayer.style.removeProperty('height');
        movingLayer.style.removeProperty('--conversation-dock-line');
        endTransition();
        if (state !== 'opened') {
          const target = mousePoint ? document.elementFromPoint(mousePoint.x, mousePoint.y) : null;
          hovered = !!target && movingLayer.contains(target) && outsideInput(target);
          host.toggleAttribute('data-conversation-dock-hover', hovered);
        }
        if (state !== 'opened') releaseReader();
        schedule();
      });
    }
    const inTransition = host.hasAttribute('data-conversation-dock-transition');
    lastHeight = willAnimate && inTransition ? from : measuredLayerHeight;
    // The page under a floating dock keeps this much room at its end, so its last line can
    // always scroll clear of the dock however tall a draft or an unread excerpt makes it.
    if (state !== 'opened' && !inTransition) {
      set('--conversation-layer-height', lastHeight);
      // A message preview changes the bottom of the document. Publish readiness after its height.
      activePane.toggleAttribute('data-rest-measured', !activePane.hasAttribute('data-rest-pending'));
    }
    if (measuredReaderHeight !== null && !inTransition) readerHeight = measuredReaderHeight;
    if (composerMeasurement) writeComposer(composerMeasurement, rect, bounds);
  }
  function measureNow(): void { cancelAnimationFrame(frame); measure(); }
  function schedule(): void { if (!frame) frame = requestAnimationFrame(measure); }
  const insideThread = (target: EventTarget | Node | null): boolean =>
    target instanceof Element && target.closest('.chat-thread, [data-conversation-content]') !== null;
  const onScroll = (event: Event): void => {
    const target = event.target;
    if (target instanceof Element && target.closest('.chat-thread, .active-work-scroll') !== null) return;
    schedule();
  };
  const sizes = new ResizeObserver(schedule);
  const children = new MutationObserver(records => {
    let stateAttr = false;
    let relevant = false;
    for (const record of records) {
      if (record.type === 'attributes' && record.attributeName === 'data-conversation-state') {
        stateAttr = true;
        relevant = true;
        break;
      }
      if (!insideThread(record.target)) {
        relevant = true;
        if (record.type === 'childList') structureDirty = true;
      }
    }
    if (!relevant) return;
    if (stateAttr) measureNow();
    else schedule();
  });
  sizes.observe(host);
  children.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-state', 'data-rest-pending'] });
  host.addEventListener('pointerdown', press, true);
  host.addEventListener('click', activateBackground);
  window.addEventListener('pointermove', movePress, true);
  window.addEventListener('pointerup', movePress, true);
  window.addEventListener('pointercancel', cancelPress, true);
  host.addEventListener('pointerover', pointer);
  host.addEventListener('pointermove', pointer);
  host.addEventListener('pointerleave', pointer);
  const stopViewport = observeVisibleViewport(measureNow);
  window.addEventListener('scroll', onScroll, true);
  schedule();
  return { destroy() {
    cancelAnimationFrame(frame);
    if (pane && layer) conversationMotion(pane).cancel(layer);
    releaseReader();
    sizes.disconnect(); children.disconnect();
    host.removeEventListener('pointerdown', press, true);
    host.removeEventListener('click', activateBackground);
    window.removeEventListener('pointermove', movePress, true);
    window.removeEventListener('pointerup', movePress, true);
    window.removeEventListener('pointercancel', cancelPress, true);
    host.removeEventListener('pointerover', pointer);
    host.removeEventListener('pointermove', pointer);
    host.removeEventListener('pointerleave', pointer);
    stopViewport();
    window.removeEventListener('scroll', onScroll, true);
    delete host.dataset.conversationDockState;
    endTransition();
  } };
}

export const DOCK_EDGE_FADE_SHARE = 0.4;

export function dockEdgeOpacity(fromLine: number, toLine: number, progress: number): number {
  const travelled = Math.min(1, Math.max(0, progress));
  const start = toLine < fromLine ? 0 : 1 - DOCK_EDGE_FADE_SHARE;
  const faded = Math.min(1, Math.max(0, (travelled - start) / DOCK_EDGE_FADE_SHARE));
  return fromLine + (toLine - fromLine) * faded;
}
