/**
 * Only the ink inside measured rows moves, so an animation never changes the scroll target it is
 * moving toward.
 */
type Row = {
  node: HTMLElement;
  top: number;
  height: number;
  width: number;
  working: boolean;
};

function rows(content: HTMLElement): Row[] {
  const bottom = content.getBoundingClientRect().bottom;
  const result: Row[] = [];
  for (const wrapper of content.querySelectorAll<HTMLElement>(':scope > [data-conversation-transcript] > [data-conversation-view-key]')) {
    if (!wrapper.offsetHeight) continue;
    const node = wrapper.querySelector<HTMLElement>('.chat-u, .chat-a, .c2-turn, .c2-status, .cv-item') ?? wrapper.firstElementChild;
    if (!(node instanceof HTMLElement)) continue;
    result.push({ node, top: wrapper.getBoundingClientRect().top - bottom, height: wrapper.offsetHeight, width: node.offsetWidth, working: wrapper.dataset.conversationViewKey === 'working' });
  }
  return result;
}

export function watchFocusMotion(content: HTMLElement, allowed: (before: Row[], after: Row[]) => boolean) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const style = getComputedStyle(content);
  const easing = style.getPropertyValue('--timing-ease').trim();
  const duration = parseFloat(style.getPropertyValue('--timing-move-duration'));
  const fade = parseFloat(style.getPropertyValue('--timing-state-duration'));
  let previous = rows(content);
  const thread = content.parentElement!;
  let edge = thread.getBoundingClientRect().bottom;
  let width = content.clientWidth;
  const moves = new WeakMap<HTMLElement, Animation>();

  const stop = () => {
    for (const {node} of previous) moves.get(node)?.cancel();
  };
  const observer = new ResizeObserver(() => {
    const before = previous;
    previous = rows(content);
    const oldEdge = edge;
    edge = thread.getBoundingClientRect().bottom;
    const resized = width !== content.clientWidth;
    width = content.clientWidth;
    if (resized || reduced.matches || !allowed(before, previous)) {
      stop();
      return;
    }
    const old = new Map(before.map(row => [row.node, row]));
    const working = before.find(row => row.working);
    const lastKept = previous.findLastIndex(row => !row.working && old.has(row.node));
    const reply = working && previous.slice(lastKept + 1).find(row => row.node.matches('.chat-a'));
    const tail = previous[lastKept];
    // A second insert can arrive during the slide, so give every new row the preceding row's
    // remaining distance, including its current move.
    const offset = (node: HTMLElement) => moves.get(node)?.playState === 'running'
      ? new DOMMatrix(getComputedStyle(node).transform).m42 : 0;
    const travel = tail ? old.get(tail.node)!.top - tail.top + offset(tail.node) : content.offsetHeight;
    if (before.length && !tail && !working) return;
    if (reply && working?.node.isConnected) {
      working.node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, delay: duration, fill: 'backwards' });
    }
    for (const row of previous) {
      const { node } = row;
      const from = old.get(node);
      const dy = travel + oldEdge - edge;
      // The bubble of the clock becomes the first bubble of the reply. A reply that starts with a picture fades in.
      const firstPart = node.querySelector<HTMLElement>('.message-part');
      if (working && row === reply && firstPart?.matches('.message-words')) {
        firstPart.animate([
          { transform: `scale(${working.width / firstPart.offsetWidth}, ${working.height / firstPart.offsetHeight})` },
          { transform: 'none' }
        ], { duration, easing, pseudoElement: '::before' });
        for (const child of firstPart.querySelectorAll('.markdown-block')) {
          child.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, delay: duration * .35, fill: 'backwards' });
        }
      } else if (!from) {
        node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, fill: 'backwards' });
      }
      if (Math.abs(dy) < .5) continue;
      moves.get(node)?.cancel();
      moves.set(node, node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration, easing }));
    }
  });
  observer.observe(content);
  observer.observe(thread);
  return () => { observer.disconnect(); stop(); };
}
