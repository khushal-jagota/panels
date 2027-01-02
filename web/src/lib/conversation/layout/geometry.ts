import type { LayoutRectangle, VisibleHostBounds } from './contracts';

// The live page fills its frame. Only its slide moves the two left edges apart.
export function restingHostRect(host: HTMLElement): LayoutRectangle {
  const rect = host.getBoundingClientRect();
  const page = host.closest('[data-page-frame] > section');
  const frame = page?.parentElement;
  if (!page || !frame?.hasAttribute('data-page-swipe')) return rect;
  const slide = page.getBoundingClientRect().left - frame.getBoundingClientRect().left;
  return { top: rect.top, left: rect.left - slide, width: rect.width, height: rect.height };
}

export function visibleHostBounds(host: LayoutRectangle, viewport: LayoutRectangle): VisibleHostBounds {
  const top = Math.min(host.height, Math.max(0, viewport.top - host.top));
  const left = Math.min(host.width, Math.max(0, viewport.left - host.left));
  const bottom = Math.min(host.height, Math.max(0, host.top + host.height - viewport.top - viewport.height));
  const right = Math.min(host.width, Math.max(0, host.left + host.width - viewport.left - viewport.width));
  return { top, bottom, left, right, height: Math.max(0, host.height - top - bottom), width: Math.max(0, host.width - left - right) };
}
