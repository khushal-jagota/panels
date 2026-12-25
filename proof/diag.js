// Throwaway: says where a start stops. It changes the start only when RS_DIAG names a mode.
const { app } = require('electron');
const { appendFileSync } = require('node:fs');
const t0 = Date.now(), mode = process.env.RS_DIAG || 'base', file = process.env.RS_DIAG_LOG;
const log = (...a) => { const s = `${mode} ${String(Date.now() - t0).padStart(6)} ${a.join(' ')}\n`; if (file) try { appendFileSync(file, s); } catch {} };
log('main', process.argv.slice(1).join(' '));
app.whenReady().then(() => log('app ready'));
for (const e of ['window-all-closed', 'before-quit', 'child-process-gone', 'render-process-gone', 'gpu-info-update']) app.on(e, (_x, a, b) => log(e, JSON.stringify(a && a.reason ? a : b && b.reason ? b : '')));
app.on('browser-window-created', (_e, w) => {
  log('window created, visible', w.isVisible());
  const early = mode === 'early' ? setTimeout(() => { log('early show'); w.show(); }, 0) : 0;
  for (const e of ['ready-to-show', 'show', 'hide', 'closed', 'unresponsive', 'focus', 'maximize']) w.on(e, () => log('window', e));
  const c = w.webContents;
  for (const e of ['did-start-loading', 'did-start-navigation', 'dom-ready', 'did-finish-load', 'did-stop-loading']) c.on(e, () => log('page', e, c.getURL().slice(0, 60)));
  c.on('did-fail-load', (_x, code, text) => log('page did-fail-load', code, text));
  c.once('did-finish-load', () => { if (mode === 'fallback') setTimeout(() => { if (!w.isVisible()) { log('fallback show'); w.show(); } }, 1000); });
  for (const s of [3, 8, 12]) setTimeout(() => { if (!w.isDestroyed()) log(`at ${s}s after creation: visible`, w.isVisible(), 'bounds', JSON.stringify(w.getBounds())); }, s * 1000);
});
for (const s of [5, 13]) setTimeout(() => log(`${s}s after start`), s * 1000);
require('./main.js');
