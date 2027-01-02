// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import InlineEdit from '../src/components/InlineEdit.svelte';
import PageChart from '../src/components/pageKit/PageChart.svelte';
import ChatChart from '../src/lib/markdown/charts/ChatChart.svelte';
import { renderMarkdownToElement } from '../src/lib/markdownPipeline';
import { serializeMarkdownDomToSource } from '../src/lib/markdownSerialize';

let mountChartCalls = 0;
let failFirstChartLoad = false;
let holdChartLoad = false;
let releaseChartLoad: (() => void) | null = null;
let renderedProps: unknown[] = [];

vi.mock('../src/lib/charts/mountChart', () => {
  return {
    get mountChart() {
      mountChartCalls += 1;
      if (failFirstChartLoad && mountChartCalls === 1) {
        throw new Error('Failed to fetch dynamically imported module: http://example/mountChart.js');
      }
      return (host: HTMLElement) => ({
        render(props: unknown) {
          renderedProps.push(props);
          const draw = () => {
            host.dataset.chartRendered = 'true';
            const inner = document.createElement('div');
            inner.className = 'rendered-chart';
            host.replaceChildren(inner);
          };
          if (holdChartLoad) {
            releaseChartLoad = draw;
          } else {
            draw();
          }
        },
        destroy() {
          delete host.dataset.chartRendered;
          host.replaceChildren();
        }
      });
    }
  };
});

afterEach(() => {
  document.body.innerHTML = '';
  mountChartCalls = 0;
  failFirstChartLoad = false;
  holdChartLoad = false;
  releaseChartLoad = null;
  renderedProps = [];
});

describe('synchronous markdown edit saves (no lost edits)', () => {
  it('saves a Guidance edit synchronously on blur so closeWorkflowSaves sees lastSave() immediately', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    let lastSave: { value: string; from: string } | null = null;
    const saveGuidance = (value: string, from: string) => {
      if (value === from || value === serializeMarkdownDomToSource(renderMarkdownToElement(from))) return;
      lastSave = { value, from };
    };
    const instance = mount(InlineEdit, {
      target,
      props: { value: 'Old guidance', markdown: true, multiline: true, onSave: saveGuidance }
    });
    flushSync();
    const editable = target.querySelector<HTMLElement>('[contenteditable]');
    expect(editable).not.toBeNull();
    editable!.dispatchEvent(new FocusEvent('focus'));
    editable!.textContent = 'Updated guidance before pagehide';
    editable!.dispatchEvent(new Event('input', { bubbles: true }));
    // Simulate closeWorkflowSaves(saves, endEdit): blur then read lastSave() immediately with no await.
    editable!.dispatchEvent(new FocusEvent('blur'));
    expect(lastSave).toEqual({ value: 'Updated guidance before pagehide', from: 'Old guidance' });
    void unmount(instance);
  });

  it('saves a Guidance edit even when the field unmounts immediately after blur', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const saved: string[] = [];
    const instance = mount(InlineEdit, {
      target,
      props: {
        value: 'Initial guidance',
        markdown: true,
        multiline: true,
        onSave: (value: string) => { saved.push(value); }
      }
    });
    flushSync();
    const editable = target.querySelector<HTMLElement>('[contenteditable]');
    expect(editable).not.toBeNull();
    editable!.dispatchEvent(new FocusEvent('focus'));
    editable!.textContent = 'Edited right before unmount';
    editable!.dispatchEvent(new Event('input', { bubbles: true }));
    editable!.dispatchEvent(new FocusEvent('blur'));
    // Unmount immediately on the same tick after blur.
    void unmount(instance);
    expect(saved).toEqual(['Edited right before unmount']);
  });
});

describe('PageChart lazy loading resilience and reserved height', () => {
  it('reserves height before mount, shows an error on load failure, and recovers on retry', async () => {
    failFirstChartLoad = true;
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(PageChart, {
      target,
      props: {
        block: { id: 'c1', kind: 'bar', title: 'Test', series: [{ name: 'A', points: [{ label: 'x', value: 1 }] }] } as never
      }
    });
    const host = target.querySelector<HTMLElement>('.chart-host');
    expect(host).not.toBeNull();
    // Reserves height immediately before async module resolves so page does not jump.
    expect(host!.style.minHeight).toBe('280px');

    await vi.waitFor(() => {
      const alertText = target.querySelector('[role="alert"]')?.textContent ?? '';
      expect(alertText).toContain('Chart could not load.');
      expect(alertText).not.toContain('Failed to fetch');
      expect(alertText).not.toContain('http://');
    });

    const retry = target.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retry?.textContent).toBe('Try again');
    retry!.click();
    flushSync();

    await vi.waitFor(() => {
      expect(target.querySelector('[data-chart-rendered="true"]')).not.toBeNull();
    });
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(renderedProps.length).toBeGreaterThan(0);
    void unmount(instance);
  });

  it('keeps ChatChart aria-busy until the chart actually draws inside [data-chart-surface]', async () => {
    holdChartLoad = true;
    const target = document.createElement('div');
    document.body.appendChild(target);
    const rafs: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafs.push(cb);
      return rafs.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
    try {
      const instance = mount(ChatChart, {
        target,
        props: {
          identity: 'chat-1',
          block: { id: 'c2', kind: 'bar', title: 'Chat', series: [{ name: 'A', points: [{ label: 'x', value: 1 }] }] } as never
        }
      });
      flushSync();
      const chatChart = target.querySelector<HTMLElement>('.chat-chart');
      expect(chatChart?.getAttribute('aria-busy')).toBe('true');

      // Run several animation frames while [data-chart-surface] is still empty (old .chart-host > * cleared aria-busy here).
      for (let i = 0; i < 4; i++) {
        while (rafs.length) rafs.shift()!(performance.now());
        await Promise.resolve();
      }
      expect(chatChart?.getAttribute('aria-busy')).toBe('true');

      // Once the chart actually renders DOM inside [data-chart-surface], aria-busy clears after height settles.
      await vi.waitFor(() => {
        expect(releaseChartLoad).not.toBeNull();
      });
      releaseChartLoad!();
      await Promise.resolve();
      for (let i = 0; i < 6; i++) {
        while (rafs.length) rafs.shift()!(performance.now());
        await Promise.resolve();
      }
      expect(chatChart?.getAttribute('aria-busy')).toBeNull();
      void unmount(instance);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });
});
