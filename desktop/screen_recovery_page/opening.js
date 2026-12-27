// Runs before the first paint, so the page has the color of the screens that follow.
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
// The start stopped, and a message over this page says so.
if (location.search === '?stopped') document.documentElement.dataset.stopped = '';
