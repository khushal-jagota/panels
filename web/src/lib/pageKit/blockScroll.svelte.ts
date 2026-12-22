export const blockScroll = $state<{request: {holder: string; blockId: string} | null}>({request: null});

export function requestBlockScroll(holder: string, blockId: string): void {
  blockScroll.request = {holder, blockId};
}

export function scrollToBlock(root: HTMLElement, blockId: string, done: () => void): () => void {
  let frame = 0;
  const started = performance.now();
  const attempt = () => {
    const target = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
    if (target) { target.scrollIntoView({block: 'start', behavior: 'smooth'}); done(); return; }
    if (performance.now() - started > 5000) { done(); return; }
    frame = requestAnimationFrame(attempt);
  };
  frame = requestAnimationFrame(attempt);
  return () => cancelAnimationFrame(frame);
}
