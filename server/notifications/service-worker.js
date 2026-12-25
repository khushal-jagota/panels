const FALLBACK_ROUTE = '/#/workspace';
const ICON = '/static/icon-192.png';

function isSupportedRoute(route) {
  return (
    typeof route === 'string' &&
    (Object.values(destinations.exact).includes(route) ||
      Object.values(destinations.prefixes).some((prefix) => route.startsWith(prefix)))
  );
}

function notificationPayload(event) {
  try {
    const value = event.data?.json();
    if (
      value &&
      typeof value.title === 'string' &&
      typeof value.body === 'string' &&
      isSupportedRoute(value.route) &&
      typeof value.tag === 'string'
    ) {
      return value;
    }
  } catch {}
  return {
    title: 'Regular Staff',
    body: 'Regular Staff has an update.',
    route: FALLBACK_ROUTE,
    tag: 'panels-update',
  };
}

self.addEventListener('push', (event) => {
  const payload = notificationPayload(event);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: ICON,
      badge: ICON,
      tag: payload.tag,
      // Without this, a replaced notification from the same sender makes no new alert.
      renotify: payload.urgent === true,
      data: { route: payload.route },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destination = event.notification.data?.route;
  const route = isSupportedRoute(destination) ? destination : FALLBACK_ROUTE;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const existing = windows.find(
        (client) => new URL(client.url).origin === self.location.origin,
      );
      if (existing) {
        return existing.navigate(route).then(() => existing.focus());
      }
      return self.clients.openWindow(route);
    }),
  );
});

// A second window can have a draft that only its session storage can see.
self.addEventListener('message', (event) => {
  if (event.data !== 'check-outbox-windows' || !event.ports[0]) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      event.ports[0].postMessage(windows.length === 1 && windows[0].id === event.source.id);
    }),
  );
});
