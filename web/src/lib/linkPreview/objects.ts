/** The drawings of the small objects, on a grid of 48. Each has one colored part. Their colors are
 *  the `--link-object-*` tokens, the chart colors and the accents (LinkObject.svelte). A place, such
 *  as Review, has the icon of the bottom card in its tile. */
import type { LinkObject } from "./describe";

const sheet = (inner: string) => `<path class="ob-face" d="M12 6.5A3.5 3.5 0 0 1 15.5 3H28l9 9v29.5a3.5 3.5 0 0 1-3.5 3.5h-18a3.5 3.5 0 0 1-3.5-3.5Z"/><path class="ob-fold" d="M28 3v6.5a2.5 2.5 0 0 0 2.5 2.5H37Z"/>${inner}`;

export const OBJECTS: Record<Exclude<LinkObject, "review" | "usage" | "settings">, string> = {
  html: '<rect class="ob-face" x="4" y="8" width="40" height="32" rx="4"/><path fill="var(--chart-series-sky)" d="M8 8h32a4 4 0 0 1 4 4v4H4v-4a4 4 0 0 1 4-4Z"/><path class="ob-dots" d="M8.5 12h.01M12.5 12h.01M16.5 12h.01"/><rect class="ob-soft" x="9" y="21" width="13" height="14" rx="1.5"/><path class="ob-line" d="M26.5 22.5H39M26.5 28H39M26.5 33.5h7"/>',
  doc: sheet('<path class="ob-line" d="M17.5 19h14M17.5 25h14M17.5 31h14M17.5 37h8"/>'),
  table: sheet('<rect x="17" y="17" width="15" height="6" rx="1" fill="var(--chart-series-green)"/><path class="ob-line" d="M17.5 28h14M17.5 33h14M17.5 38h14"/>'),
  pdf: sheet('<rect x="8" y="24" width="24" height="12" rx="2.5" fill="var(--chart-series-red)"/><path stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M12.5 33v-6h1.8a1.7 1.7 0 0 1 0 3.5h-1.8M18.7 27v6h1.1a3 3 0 0 0 0-6ZM25.7 33v-6h3M25.7 30h2.4"/>'),
  zip: '<path class="ob-face" d="M6 14.5 9.5 7h29l3.5 7.5V37a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4Z"/><path class="ob-soft" d="M6 14.5h36V17H6Z"/><rect x="19" y="14.5" width="10" height="11" rx="1.5" fill="var(--chart-series-ochre)"/>',
  app: '<rect class="ob-face" x="4" y="7" width="40" height="27" rx="4"/><path class="ob-stand" d="M19 34h10l1.5 6h-13Z"/><circle cx="24" cy="20.5" r="6.5" fill="var(--accent-done)"/><path fill="#fff" d="m22.2 17.3 5 3.2-5 3.2Z"/>',
  site: '<circle cx="24" cy="24" r="18" fill="var(--chart-series-blue)"/><path stroke="rgb(255 255 255 / 80%)" stroke-width="1.7" d="M6.5 24h35M24 6c10.5 10.5 10.5 25.5 0 36M24 6c-10.5 10.5-10.5 25.5 0 36"/>',
  pr: '<circle class="ob-face" cx="24" cy="24" r="19"/><g stroke="var(--accent-done)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="17" cy="15.5" r="3"/><circle cx="17" cy="32.5" r="3"/><circle cx="31" cy="32.5" r="3"/><path d="M17 18.5v11M31 29.5V20a4 4 0 0 0-4-4h-3.5M26 13l-3 3 3 3"/></g>',
  mail: '<rect class="ob-face" x="4" y="10" width="40" height="28" rx="4"/><path class="ob-line thick" d="m6.5 13.5 15 11.5a4 4 0 0 0 5 0l15-11.5"/>',
  link: '<rect class="ob-face" x="6" y="6" width="36" height="36" rx="9"/><g stroke="var(--chart-series-violet)" stroke-width="3" stroke-linecap="round"><path d="M21.5 26.5a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-1.3 1.3M26.5 21.5a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l1.3-1.3"/></g>',
  gone: sheet('<path class="ob-line thick" d="m19.5 22.5 10 10M29.5 22.5l-10 10"/>'),
  sound: `<circle class="ob-face" cx="24" cy="24" r="19"/><path class="ob-ink ob-go" d="M20 16.5v15L32 24Z"/><path class="ob-ink ob-hold" d="M18 17h4v14h-4zM26 17h4v14h-4z"/>`,
  image: '<rect class="ob-face" x="4" y="8" width="40" height="32" rx="4"/><circle cx="15" cy="18" r="3.5" fill="var(--chart-series-ochre)"/><path fill="var(--chart-series-teal)" d="M8 36l9-10 6 6 8-10 9 11v3a0 0 0 0 1 0 0H8Z"/>',
  screen: '<rect class="ob-face" x="4" y="8" width="40" height="32" rx="4"/><path class="ob-soft" d="M8 8h8v32H8a4 4 0 0 1-4-4V12a4 4 0 0 1 4-4Z"/><path class="ob-line" d="M22 16h15M22 22h15M22 28h9"/>',
};
