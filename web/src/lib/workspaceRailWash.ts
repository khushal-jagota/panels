/** Rail decoration only: the open row and keyboard focus. Selection and interaction remain owned by
 * the existing controls, and a row under the pointer is a key (assets/app.css). */
type Box = { left: number; top: number; width: number; height: number; radius?: string };
type Layer = { node: HTMLDivElement; box: Box | null; radius: string; animation: Animation | null; fade: Animation | null; arrival: number };
type Host = { node: HTMLElement; origin: HTMLDivElement; item: Layer; focus: Layer };
type Target = { node: HTMLElement; host: Host; group: HTMLElement | null; itemBox: Box };
const properties = ['left', 'top', 'width', 'height'] as const;
const rows = '.identity, .worker-row, .settled-row';
const marks = '.item-head, .worker-row, .settled-title';
const rowOf = (mark: HTMLElement | null) => mark?.closest<HTMLElement>(rows) ?? null;
const sameBox = (a: Box | null, b: Box) =>
  a !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

export function workspaceRailWash(root: HTMLElement) {
  const hosts = new Map<HTMLElement, Host>();
  const ghosts = new Map<HTMLElement, { target: HTMLElement; animation: Animation }>();
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  let current: Target | null = null;
  let frame = 0;
  let followUntil = 0;
  let disposed = false;
  // A search of the whole rail is slow, so a frame that only follows a move uses the rows it knows.
  let rowsChanged = true;
  let selected: HTMLElement | null = null;
  let focused: HTMLElement | null = null;
  const observed = new Set<Element>();
  const tokens = new Map<string, string>();
  const css = (name: string) => {
    let value = tokens.get(name);
    if (value === undefined) { value = getComputedStyle(root).getPropertyValue(name).trim(); if (value) tokens.set(name, value); }
    return value;
  };
  const ms = (name: string) => {
    const value = css(name);
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed * (value.endsWith('ms') ? 1 : 1000) : 0;
  };
  function layer(host: HTMLElement, kind: string): Layer {
    const node = document.createElement('div');
    node.className = `rail-wash rail-wash--${kind}`;
    node.hidden = true;
    node.setAttribute('aria-hidden', 'true');
    if (kind === 'focus') host.append(node); else host.prepend(node);
    return { node, box: null, radius: '', animation: null, fade: null, arrival: 0 };
  }
  /* Measure from the host's padding-box origin, not its border box, so fills stay on their rows
   * whatever scrollbar gutter the host keeps. */
  function originOf(host: HTMLElement): HTMLDivElement {
    const node = document.createElement('div');
    node.className = 'rail-wash-origin';
    node.setAttribute('aria-hidden', 'true');
    node.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;';
    host.prepend(node);
    return node;
  }
  function discover() {
    for (const node of root.querySelectorAll<HTMLElement>('.manager-card, .active-work-scroll, .settled-body')) {
      if (!hosts.has(node)) { hosts.set(node, {node, origin: originOf(node), item:layer(node,'item'), focus:layer(node,'focus')}); resize.observe(node); }
    }
    for (const node of root.querySelectorAll('.manager-card, .identity, .worker-row, .settled-row')) { if (!observed.has(node)) {observed.add(node);resize.observe(node);} }
    for (const node of observed) if (!root.contains(node)) {resize.unobserve(node);observed.delete(node);}
    for (const [node,host] of hosts) if (!root.contains(node)) {
      resize.unobserve(node);
      for (const part of [host.item,host.focus]) {part.animation?.cancel();part.fade?.cancel();part.node.remove();}
      host.origin.remove();
      hosts.delete(node);
    }
  }
  /* Each Ticket keeps its full height while its wrapper slides. Clip its fill to the
   * visible part of the row so the fill never extends over the card below. A pressed key stands
   * a little off its place, so its own move comes off: the fill belongs where the row rests. */
  function visibleRect(node: HTMLElement): DOMRect {
    const rect = node.getBoundingClientRect();
    if (node.style.translate || node.dataset.key === 'down' || node.matches(':hover, :active')) {
      rect.y -= parseFloat(getComputedStyle(node).translate.split(' ')[1] ?? '') || 0;
    }
    const clip = node.closest<HTMLElement>('.workspace-ticket-bucket');
    // Only the slide clips a row. A row in transit can leave its wrapper.
    if (!clip) return rect;
    const maybeClipping = Boolean(
      clip.style.overflowY || clip.style.overflow || clip.style.animation ||
      (typeof clip.getAnimations === 'function' && clip.getAnimations().length > 0)
    );
    if (!maybeClipping || getComputedStyle(clip).overflowY === 'visible') return rect;
    const group = clip.getBoundingClientRect();
    const top = Math.max(rect.top, group.top), bottom = Math.max(top, Math.min(rect.bottom, group.bottom));
    return new DOMRect(rect.left, top, rect.width, bottom - top);
  }
  function radiusOf(node: HTMLElement): string {
    return node.style.borderRadius || getComputedStyle(node).borderRadius;
  }
  function geometry(node: HTMLElement): Target | null {
    const hostNode = node.closest<HTMLElement>('.manager-card, .active-work-scroll, .settled-body');
    const host = hostNode && hosts.get(hostNode);
    if (!host || !root.contains(node) || !node.getClientRects().length) return null;
    const base = host.origin.getBoundingClientRect();
    const local = (rect: DOMRect): Box => ({left:rect.left-base.left,top:rect.top-base.top,width:rect.width,height:rect.height});
    const group = node.closest<HTMLElement>('.manager-card');
    const itemBox: Box = {...local(visibleRect(node)), radius:radiusOf(node)};
    return {node,host,group,itemBox};
  }
  const style = (box: Box) => ({
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  function draw(part: Layer, box: Box, travel = false) {
    const radius = box.radius ?? '';
    if (radius !== part.radius) {
      part.node.style.borderRadius = radius;
      part.radius = radius;
    }
    if (travel) {
      part.arrival = performance.now() + ms('--motion-wash');
      if (!media.matches) followUntil = Math.max(followUntil, part.arrival);
    }
    if (sameBox(part.box, box)) return;
    const next = style(box);
    const remaining = part.arrival - performance.now();
    const shouldAnimate = !part.node.hidden && !media.matches && remaining > 0;
    const from = shouldAnimate ? (() => {
      const computed = getComputedStyle(part.node);
      return { left: computed.left, top: computed.top, width: computed.width, height: computed.height };
    })() : null;
    part.animation?.cancel();
    part.animation = null;
    part.node.style.left = next.left;
    part.node.style.top = next.top;
    part.node.style.width = next.width;
    part.node.style.height = next.height;
    if (from) {
      part.animation = part.node.animate([from, next], { duration: remaining, easing: css('--motion-move') });
    }
    part.box = { left: box.left, top: box.top, width: box.width, height: box.height };
  }
  function hide(part: Layer) {
    // A write of the same value still makes the browser style the layer again.
    if (part.node.hidden && !part.animation && !part.fade) return;
    part.animation?.cancel();part.fade?.cancel();part.animation=null;part.fade=null;part.arrival=0;part.node.hidden=true;
  }
  function fadeIn(part: Layer, box: Box, duration: number) {
    hide(part);draw(part,box);part.node.hidden=false;
    if (!media.matches) part.fade=part.node.animate([{opacity:0},{opacity:1}],{duration,easing:css('--motion-move')});
  }
  function fadeOut(part: Layer, target: HTMLElement, duration: number) {
    if (part.node.hidden) return;
    if (!media.matches) {
      const ghost = part.node.cloneNode(true) as HTMLElement;
      for (const key of properties) ghost.style[key]=getComputedStyle(part.node)[key];
      ghost.classList.add('rail-wash--leaving');
      part.node.after(ghost);
      const animation=ghost.animate([{opacity:getComputedStyle(part.node).opacity},{opacity:0}],{duration,easing:css('--motion-move')});
      ghosts.set(ghost,{target,animation});
      animation.onfinish=()=>{ghost.remove();ghosts.delete(ghost);};
    }
    hide(part);
  }
  const identity = (node: HTMLElement) => node.dataset.railMotion ?? node.getAttribute('href') ?? node.closest<HTMLElement>('[data-settled-item]')?.dataset.settledItem ?? (node.matches('.identity') ? node.closest<HTMLElement>('[data-rail-motion]')?.dataset.railMotion : undefined);
  function select(next: Target | null) {
    // A bucket move recreates a keyed row in a different bucket. It is still the same selection.
    if (current && next && current.host===next.host && identity(current.node) && identity(current.node)===identity(next.node)) {
      if (current.node!==next.node) {current.host.item.arrival=0;current.host.item.animation?.cancel();current.host.item.animation=null;}
      current=next;return;
    }
    if (current?.node === next?.node && current?.host === next?.host && current?.group === next?.group) {current=next;return;}
    const prev=current;
    // A click on the row under the pointer: the key goes down and the selected fill is already
    // there, with no fade or travel.
    const clicked=Boolean(next?.node.matches(':hover'));
    const sameHost=prev && next && prev.host===next.host;
    const sameGroup=sameHost && prev.group && prev.group===next.group;
    const deepen=prev && next && prev.group && next.group && prev.group!==next.group;
    if (prev && !sameGroup) fadeOut(prev.host.item,prev.node,ms(deepen?'--motion-wash':'--motion-base'));
    if (next) {
      if (clicked) {hide(next.host.item);draw(next.host.item,next.itemBox);next.host.item.node.hidden=false;}
      else if (sameGroup) draw(next.host.item,next.itemBox,true);
      else fadeIn(next.host.item,next.itemBox,ms(deepen?'--motion-wash':'--motion-slow'));
    }
    current=next;
  }
  function findRows() {
    if (!rowsChanged) return;
    rowsChanged = false;
    discover();
    selected=rowOf(root.querySelector<HTMLElement>(marks.split(', ').map(s=>`${s}[aria-current="page"]`).join(', ')));
    focused=rowOf(root.querySelector<HTMLElement>(marks.split(', ').map(s=>`${s}:focus-visible`).join(', ')));
  }
  function decorate() {
    findRows();
    select(selected?geometry(selected):null);
    if (current) {
      draw(current.host.item,current.itemBox);current.host.item.node.hidden=false;
    }
    for (const [node,ghost] of ghosts) {
      const target=geometry(ghost.target);
      if (target) Object.assign(node.style,style(target.itemBox));
    }
    const focus=focused?geometry(focused):null;
    for (const host of hosts.values()) {
      if (focus?.host===host) {draw(host.focus,focus.itemBox);host.focus.node.hidden=false;} else hide(host.focus);
    }
  }
  function follow() {
    frame=0;if(disposed)return;
    decorate();
    if (!current && !focused && !ghosts.size) return;
    if (performance.now()<followUntil || root.hasAttribute('data-rail-motion-busy')) frame=requestAnimationFrame(follow);
  }
  function update(keepFollowing = false) {
    if (keepFollowing) followUntil=Math.max(followUntil, performance.now()+ms('--motion-wash'));
    if (!frame) frame=requestAnimationFrame(follow);
  }
  function onScroll() {
    update(ghosts.size > 0 || performance.now() < followUntil);
  }
  function onResize() {
    update(false);
  }
  function preferenceChanged() {
    if (media.matches) {
      for (const host of hosts.values()) for (const part of [host.item,host.focus]) {part.animation?.cancel();part.fade?.cancel();part.animation=null;part.fade=null;part.arrival=0;}
      for (const [node,ghost] of ghosts) {ghost.animation.cancel();node.remove();} ghosts.clear();
    }
    update(false);
  }
  function updateRows() {
    rowsChanged = true;
    update(false);
  }
  const ownLayer=(node: Node)=>node instanceof Element && node.closest('.rail-wash, .rail-wash-origin')!==null;
  const observer=new MutationObserver(records=>{
    let changed=false;
    let moved=false;
    for (const {target,type,attributeName,addedNodes,removedNodes} of records) {
      if (ownLayer(target) || type==='childList' && [...addedNodes,...removedNodes].every(ownLayer)) continue;
      changed=true;
      if (type==='childList') { rowsChanged=true; moved=true; }
      else if (attributeName==='aria-current') rowsChanged=true;
    }
    if(changed)update(moved);
  });
  observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['aria-current','class','style','data-rail-motion-busy']});
  // Waiting for the next frame left a sliding group's fill one frame behind its row.
  const hostOf=(node: Element | null)=>node?.closest<HTMLElement>('.manager-card, .active-work-scroll, .settled-body')??null;
  const resize=new ResizeObserver(entries=>{
    if(disposed)return;
    const selectedHost=hostOf(selected);
    const focusedHost=hostOf(focused);
    const relevant=entries.some(({target})=>{
      if(target===root||target===selected||target===focused||target===current?.host.node)return true;
      const entryHost=hostOf(target);
      return (selectedHost!==null&&(entryHost===selectedHost||target.contains(selectedHost)))||(focusedHost!==null&&(entryHost===focusedHost||target.contains(focusedHost)));
    });
    if(!relevant)return;
    decorate();
  });resize.observe(root);
  root.addEventListener('focusin',updateRows);root.addEventListener('focusout',updateRows);
  root.addEventListener('scroll',onScroll,true);window.addEventListener('resize',onResize);media.addEventListener('change',preferenceChanged);
  findRows();update(false);
  return {destroy(){
    disposed=true;cancelAnimationFrame(frame);observer.disconnect();resize.disconnect();
    root.removeEventListener('focusin',updateRows);root.removeEventListener('focusout',updateRows);root.removeEventListener('scroll',onScroll,true);
    window.removeEventListener('resize',onResize);media.removeEventListener('change',preferenceChanged);
    for(const host of hosts.values()){host.origin.remove();for(const part of [host.item,host.focus]){part.animation?.cancel();part.fade?.cancel();part.node.remove();}}
    for(const [node,ghost]of ghosts){ghost.animation.cancel();node.remove();}
  }};
}
