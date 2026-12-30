import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

// A trial never imports main, which would start setup, cleanup and home connections.
if (process.argv.includes('--update-trial')) {
  void app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    await window.loadFile(join(__dirname, '../packed/screen_recovery_page/opening.html'));
    process.stdout.write('ready ' + app.getVersion(), () => app.exit(0));
  }).catch(() => app.exit(1));
} else {
  require('../main');
}
