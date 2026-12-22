/** The viewport places the final layout. Only the ink inside its measured rows
 * moves, so an animation never changes the scroll target it is moving toward. */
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
    // Prepending history and older background clocks are unrelated to the
    // live reply. Only the first new answer after the retained tail can grow.
    const lastKept = previous.findLastIndex(row => !row.working && old.has(row.node));
    const reply = working && previous.slice(lastKept + 1).find(row => row.node.matches('.chat-a'));
    const tail = previous[lastKept];
    // A second insert can arrive during the slide. Give every new row the
    // distance the preceding row still has to go, including its current move.
    const offset = (node: HTMLElement) => moves.get(node)?.playState === 'running'
      ? new DOMMatrix(getComputedStyle(node).transform).m42 : 0;
    const travel = tail ? old.get(tail.node)!.top - tail.top + offset(tail.node) : content.offsetHeight;
    if (before.length && !tail && !working) return;
    // The reply and the turn end arrive independently. Give the reply the
    // spinner's spot. If work continues, reveal the same spinner below it.
    if (reply && working?.node.isConnected) {
      working.node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, delay: duration, fill: 'backwards' });
    }
    for (const row of previous) {
      const { node, height } = row;
      const from = old.get(node);
      // A shared translation keeps the spacing between all retained rows intact.
      const dy = travel + oldEdge - edge;
      if (working && row === reply) {
        // Reveal the gray surface from the old bubble's bottom left. The text
        // fades independently at its final size and line breaks.
        node.animate([
          { transform: `scale(${working.width / row.width}, ${working.height / height})` },
          { transform: 'none' }
        ], { duration, easing, pseudoElement: '::before' });
        for (const child of node.querySelectorAll('.markdown-block, .file-preview')) {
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
