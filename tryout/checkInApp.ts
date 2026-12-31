// Temporary: runs the check of the closed page alone.
import { createRequire } from 'node:module';
const R = import.meta.dirname + '/..';
const { chromium } = createRequire(`${R}/tests/e2e/package.json`)('@playwright/test');
const { home } = await import('./home.ts');
const { stopServer } = await import(`${R}/tests/e2e/support/server.ts`);
const { checkInApp } = await import('./inApp.ts');
const { server, tickets } = await home(), browser = await chromium.launch();
try { console.log(JSON.stringify(await checkInApp({ server, browser, ticketId: tickets[0], file: process.env.TRYOUT_PAGE, out: process.env.TRYOUT_OUT }), null, 1)); } finally { await browser.close(); await stopServer(server); }
process.exit(0);
