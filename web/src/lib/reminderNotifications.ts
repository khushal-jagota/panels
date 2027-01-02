let registration: ServiceWorkerRegistration | undefined;
let tracking = false;
let timer: number | undefined;

export function watchReminders(worker: ServiceWorkerRegistration): void {
  if (!registration) navigator.serviceWorker.addEventListener("message", event => {
    if (event.data === "reminder-shown") {
      tracking = true;
      checkReminders();
    }
  });
  registration = worker;
  tracking = true;
  checkReminders();
}

// Use the existing change signal, including when a tab is in the background.
export function checkReminders(): void {
  if (!tracking || !registration?.getNotifications || timer !== undefined) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    void closeWithdrawn().catch(() => undefined);
  }, 250);
}

async function closeWithdrawn(): Promise<void> {
  const shown = (await registration!.getNotifications()).filter(item => item.tag.startsWith("reminder:"));
  tracking = shown.length > 0;
  for (const notification of shown) {
    const response = await fetch("/api/notifications/desktop/reminders/" + encodeURIComponent(notification.tag));
    if (response.ok && (await response.json()).active === false) notification.close();
  }
}
