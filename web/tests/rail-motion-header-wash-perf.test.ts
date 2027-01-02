// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tokenMilliseconds } from '../src/lib/stage/seams';
import { createRailMotionController, type WorkspaceRailPresentation } from '../src/lib/workspaceRailMotion';
import { workspaceRailWash } from '../src/lib/workspaceRailWash';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  document.documentElement.style.removeProperty('--pulse-in');
});

describe('stage seams tokenMilliseconds memoization', () => {
  it('reads getComputedStyle once per token on the same element', () => {
    document.documentElement.style.setProperty('--pulse-in', '120ms');
    const spy = vi.spyOn(globalThis, 'getComputedStyle');
    expect(tokenMilliseconds('--pulse-in')).toBe(120);
    expect(tokenMilliseconds('--pulse-in')).toBe(120);
    expect(tokenMilliseconds('--pulse-in')).toBe(120);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('workspaceRailMotion batches surface reads before setting motion classes', () => {
  it('reads surfaces of both a moving card and a moving row inside it before either gets rail-moving', async () => {
    const root = document.createElement('div');
    const card = document.createElement('div');
    card.dataset.railMotion = 'card:m1';
    const row = document.createElement('div');
    row.dataset.railMotion = 'row:t1';
    card.appendChild(row);
    root.appendChild(card);
    document.body.appendChild(root);

    let cardY = 0;
    let rowY = 20;
    vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, 500));
    vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, cardY, 300, 80));
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, rowY, 280, 24));

    const origGetComputedStyle = globalThis.getComputedStyle.bind(globalThis);
    let sawRailMovingDuringBackgroundRead = false;
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((el: Element) => {
      const style = origGetComputedStyle(el);
      return new Proxy(style, {
        get(target, prop, receiver) {
          if (prop === 'backgroundColor' && (card.classList.contains('rail-moving') || row.classList.contains('rail-moving'))) {
            sawRailMovingDuringBackgroundRead = true;
          }
          return Reflect.get(target, prop, receiver);
        }
      });
    });

    const cardObj = {
      id: 't1',
      title: 'Ticket 1',
      group: 'running',
      conversation_signal: { working: false, message_for_owner: false }
    };
    const makePresentation = (title: string): WorkspaceRailPresentation => ({
      settledOpen: false,
      rail: {
        chiefGroups: [],
        items: [{ id: 'm1', title, groups: [{ key: 'running', cards: [{ ...cardObj, title }] }] }],
        settledItems: []
      } as never
    });

    let current = makePresentation('Manager A');
    const controller = createRailMotionController(
      () => root,
      () => current,
      (next) => {
        current = next;
        // Both card and row inside it move in the same update.
        cardY = 40;
        rowY = 76;
      }
    );

    controller.update(makePresentation('Manager A renamed'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sawRailMovingDuringBackgroundRead).toBe(false);
    controller.dispose();
  });
});

describe('workspaceRailWash ResizeObserver tracks sibling row resizes in the same host', () => {
  it('updates the selected row wash immediately when a row above it in .active-work-scroll closes', () => {
    let resizeCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) { resizeCallback = cb; }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const root = document.createElement('div');
    const scrollHost = document.createElement('div');
    scrollHost.className = 'active-work-scroll';
    const aboveRow = document.createElement('div');
    aboveRow.className = 'worker-row';
    const selectedRow = document.createElement('div');
    selectedRow.className = 'worker-row';
    selectedRow.setAttribute('aria-current', 'page');
    scrollHost.append(aboveRow, selectedRow);
    root.appendChild(scrollHost);
    document.body.appendChild(root);

    let selectedTop = 100;
    vi.spyOn(selectedRow, 'getClientRects').mockImplementation(() => [new DOMRect(0, selectedTop, 200, 30)] as unknown as DOMRectList);
    vi.spyOn(selectedRow, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, selectedTop, 200, 30));

    const wash = workspaceRailWash(root);
    const origin = scrollHost.querySelector<HTMLElement>('.rail-wash-origin');
    expect(origin).not.toBeNull();
    vi.spyOn(origin!, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 200, 300));

    // Initial decorate via ResizeObserver on root.
    resizeCallback!([{ target: root } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    const itemFill = scrollHost.querySelector<HTMLElement>('.rail-wash--item');
    expect(itemFill?.style.top).toBe('100px');

    // Now the row ABOVE selectedRow closes/shrinks, shifting selectedRow up to y=60 while scrollHost keeps its own size.
    selectedTop = 60;
    resizeCallback!([{ target: aboveRow } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    expect(itemFill?.style.top).toBe('60px');

    wash.destroy();
  });
});
