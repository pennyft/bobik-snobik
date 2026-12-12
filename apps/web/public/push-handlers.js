/* global self */
self.addEventListener('push', (event) => {
  const payload = event.data?.json();
  if (
    typeof payload?.path !== 'string' ||
    !/^\/admin\/corrections\?operationId=[a-f0-9-]{36}$/i.test(payload.path)
  )
    return;
  event.waitUntil(
    self.registration.showNotification('Новая операция учёта', {
      icon: '/icon-192.png',
      data: { path: payload.path },
      tag: payload.path,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = event.notification.data?.path;
  if (
    typeof path === 'string' &&
    /^\/admin\/corrections\?operationId=[a-f0-9-]{36}$/i.test(path)
  )
    event.waitUntil(self.clients.openWindow(path));
});
