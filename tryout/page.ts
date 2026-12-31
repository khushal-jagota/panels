// Temporary: the script of the closed try-out page. The movement is the app's own code. Only the wiring is written again here.
import { followKeyPresses } from '../web/src/lib/keyPress.ts';
import { createSidebarMotion } from '../web/src/lib/stage/sidebarMotion.ts';
import { sidebarFeel } from './feel.ts';

const q = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as unknown as T;
for (const canvas of document.querySelectorAll<HTMLCanvasElement>('canvas[data-still]')) {
  const image = new Image();
  image.onload = () => canvas.getContext('2d')!.drawImage(image, 0, 0);
  image.src = canvas.dataset.still!;
}
followKeyPresses(document);
const shell = q('.board-workspace-shell'), card = q('[data-stage-top-card]'), button = q<HTMLButtonElement>('[data-stage-sidebar-button]');
const pip = q('[data-stage-review-pip]'), focus = q('.stage-top-card-focus');
const motion = createSidebarMotion(() => shell, () => q('.page-frame'));
const glyphs = { now: button.querySelector('svg')!.outerHTML, key: q<HTMLTemplateElement>('#glyph-key').innerHTML.trim() };
let hidden = false;
function toggle(): void {
  motion.before();
  hidden = !hidden;
  shell.classList.toggle('board-workspace-shell--rail-hidden', hidden);
  card.classList.toggle('stage-top-card--away', hidden);
  pip?.classList.toggle('stage-review-pip--shown', hidden);
  focus.toggleAttribute('inert', hidden);
  button.setAttribute('aria-label', hidden ? 'Show sidebar' : 'Hide sidebar');
  button.setAttribute('aria-expanded', String(!hidden));
  motion.after(true, hidden);
}
function choose(feel: string): void {
  if (hidden) toggle();
  sidebarFeel.current = feel;
  shell.dataset.sidebarFeel = card.dataset.feel = feel;
  button.querySelector('svg')!.outerHTML = feel === 'key' ? glyphs.key : glyphs.now;
  for (const other of document.querySelectorAll<HTMLElement>('[data-feel-choice]')) other.setAttribute('aria-pressed', String(other.dataset.feelChoice === feel));
}
button.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || event.ctrlKey) return;
  if (sidebarFeel.current === 'once') toggle();
  if (sidebarFeel.current === 'pull') motion.pull(true, hidden);
});
for (const name of ['pointerleave', 'pointercancel']) button.addEventListener(name, () => { if (sidebarFeel.current === 'pull') motion.pull(false, hidden); });
document.addEventListener('click', (event) => {
  const target = event.target as Element;
  const choice = target.closest<HTMLElement>('[data-feel-choice]');
  if (choice) choose(choice.dataset.feelChoice!);
  else if (button.contains(target) && !(sidebarFeel.current === 'once' && event.detail > 0)) toggle();
  event.preventDefault();
}, true);
document.addEventListener('submit', (event) => event.preventDefault(), true);
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') { event.preventDefault(); event.stopPropagation(); if (!event.repeat) toggle(); }
}, true);
choose('now');
