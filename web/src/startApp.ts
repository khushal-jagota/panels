import AppWithQueryClient from "./AppWithQueryClient.svelte";
import UpdateCover from "./components/UpdateCover.svelte";

import { readPreviewOrigin } from "./lib/appPreview";
import { ensureDebug } from "./lib/debug";
import { mount, tick, unmount } from "svelte";
import { queries } from "./lib/queryCatalogue";
import { queryClient } from "./lib/queryClient";
import { changesView, managerView, previewView, reviewView, ticketView } from "./lib/pageReads";
import type { DriversResponse } from "./lib/drivers/contracts";
import { restoreUpdateHandoff } from "./lib/updates/handoff";
import { restoreSavedSession } from "./lib/savedSession";
import { desktopBridge } from "./desktop/bridge";
import { wasSharingFor } from "./desktop/homeSharing";
import { pictureUrl } from "./lib/sidebarCards";
import { keepPushSubscription } from "./lib/pushSubscription";
import { followInstallPrompt } from "./lib/phone/installedApp.svelte";
import { registerServiceWorker } from "./lib/serviceWorkerRegistration";
import { readUpdateSession, startingUpdateProgress, takeDesktopUpdateDone } from "./lib/updates/cover";

ensureDebug();
// These screens ask for a newer app on a page, so the app opens no window of its own for that.
if (desktopBridge()?.updateForHome) document.documentElement.dataset.asksForNewerApp = "true";
// The Mac app keeps its picture of the office until App knows whether this home opens one (docs/setup-office.md).
document.documentElement.toggleAttribute("data-office-opens", true);
void queryClient.prefetchQuery(queries.homeSetup());
const drivers = queryClient.prefetchQuery(queries.drivers());

registerServiceWorker();
followInstallPrompt();

// Fonts and marks load on first draw and land after the page, which moved the first Ticket page.
const whenIdle = (work: () => void) => {
  if ("requestIdleCallback" in window) requestIdleCallback(work, { timeout: 2000 }); else setTimeout(work, 1000);
};
whenIdle(() => { for (const face of document.fonts) void face.load().catch(() => undefined); });
whenIdle(() => { void keepPushSubscription().catch(() => undefined); });
whenIdle(() => {
  for (const load of [ticketView, managerView, reviewView, previewView, changesView]) void load().catch(() => undefined);
});
void drivers.then(() => whenIdle(() => {
  for (const driver of queryClient.getQueryData<DriversResponse>(queries.drivers().queryKey)?.drivers ?? []) new Image().src = driver.icon.url;
}));

// A lost server cannot send the pictures of the card that says so. The document keeps them from the
// start, because the browser can drop an image that nothing holds.
whenIdle(() => {
  for (const name of ["cant-reach", "back-again"] as const) {
    const image = new Image();
    image.hidden = true;
    image.alt = "";
    image.src = pictureUrl(name);
    document.body.append(image);
  }
});

// The Mac app holds a picture of the office until Add iPhone shows its own (desktop/src/held_picture.ts).
if (wasSharingFor("iphone")) document.documentElement.setAttribute("data-office-opens", "");
takeDesktopUpdateDone(Date.now());
const handoff = startingUpdateProgress(readUpdateSession(), Date.now());
const bootCover = handoff ? mount(UpdateCover, { target: document.body, props: { view: handoff.view, boot: true } }) : null;
restoreUpdateHandoff();
void Promise.all([restoreSavedSession(queryClient), readPreviewOrigin()]).finally(async () => {
  mount(AppWithQueryClient, { target: document.getElementById("app") as HTMLElement });
  await tick();
  if (bootCover) void unmount(bootCover);
  // The Mac app of an earlier version waits for the second name.
  document.documentElement.dataset.regularStaffReady = document.documentElement.dataset.panelsReady = "true";
});
