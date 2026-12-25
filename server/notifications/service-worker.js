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

// Only the app on a phone's Home Screen asks for the worker with this word. The page writes the copy
// (web/src/lib/phone/savedStart.ts).
if (self.location.search === '?saved-start') {
  const ANSWER_MS = 4000;
  const saved = (request) =>
    caches.match(request, { cacheName: 'panels-saved-start', ignoreVary: true });

  async function savedFirst(request) {
    return (await saved(request)) ?? fetch(request);
  }

  async function serverFirst(request) {
    const copy = await saved(request.mode === 'navigate' ? '/' : request);
    // The two style files keep their names, so the browser can hold the ones of an old release.
    const ask = () =>
      request.mode === 'navigate' ? fetch(request) : fetch(request, { cache: 'no-cache' });
    if (!copy) return ask();
    const late = new Promise((resolve) => setTimeout(resolve, ANSWER_MS, null));
    const answer = await Promise.race([ask().catch(() => null), late]);
    // A proxy answers with 502 for a home that is away.
    return answer && answer.status < 500 ? answer : copy;
  }

  self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    // A name under /_app/assets/ changes with its content, so its copy is never old.
    if (url.pathname.startsWith('/_app/assets/') || url.search === '?saved-start')
      event.respondWith(savedFirst(request));
    else if (
      url.pathname.startsWith('/assets/') ||
      (request.mode === 'navigate' && url.pathname === '/')
    )
      event.respondWith(serverFirst(request));
  });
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
