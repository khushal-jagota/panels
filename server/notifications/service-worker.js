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
      (isSupportedRoute(value.route) || isReminder(value)) &&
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
    if (!copy) return fetch(request);
    const late = new Promise((resolve) => setTimeout(resolve, ANSWER_MS, null));
    const answer = await Promise.race([fetch(request).catch(() => null), late]);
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

function isReminder(value) {
  return value.tag?.startsWith('reminder:') && value.route?.startsWith('/#/');
}

function buttonUrl(value) {
  if (typeof value !== 'string') return;
  if (value.startsWith('#/')) return '/' + value;
  if (value.startsWith('/#/')) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
  } catch {}
}

async function show(payload) {
  const reminder = isReminder(payload);
  const endpoint = '/api/notifications/desktop/reminders/' + encodeURIComponent(payload.tag);
  if (reminder) {
    const response = await fetch(endpoint);
    if (!response.ok) return;
    const { active, shown } = await response.json();
    if (!active || shown) return;
  }
  const button = reminder && buttonUrl(payload.button?.url);
  await self.registration.showNotification(payload.title, {
    body: payload.body,
    icon: ICON,
    badge: ICON,
    tag: payload.tag,
    renotify: payload.urgent === true,
    data: { route: payload.route, ...(button ? { button } : {}) },
    ...(button
      ? { actions: [{ action: 'open', title: payload.button.label }] }
      : {}),
  });
  if (!reminder) return;
  for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    client.postMessage('reminder-shown');
  }
  const receipt = await fetch(endpoint + '/shown', { method: 'PUT' });
  if (receipt.ok && !(await receipt.json()).active) {
    // Withdrawal can race the display, after the last open tab checked its notifications.
    for (const item of await self.registration.getNotifications({ tag: payload.tag })) item.close();
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(show(notificationPayload(event)));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data;
  const reminder = isReminder({ tag: event.notification.tag, route: data?.route });
  const button = reminder && event.action === 'open' && buttonUrl(data?.button);
  if (button && button.startsWith('https:')) {
    event.waitUntil(self.clients.openWindow(button));
    return;
  }
  const route = button || (reminder || isSupportedRoute(data?.route) ? data.route : FALLBACK_ROUTE);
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
