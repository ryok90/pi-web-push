// Push only: no fetch handler, offline cache, or authentication exceptions.
const messages = {
  done: 'Agent finished. Tap to review.',
  failed: 'Agent run failed. Tap to review.',
  input: 'Your agent needs input.',
  test: 'Notifications are working.',
};
self.addEventListener('push', event => {
  const { kind, sessionId, sessionName } = event.data.json();
  const title = typeof sessionName === 'string' ? sessionName.trim() : '';
  event.waitUntil(self.registration.showNotification(title || 'PI WEB', {
    body: messages[kind] ?? 'Session updated.',
    tag: sessionId ? 'pi-' + sessionId : 'pi-test',
    data: { sessionId },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  // The worker lives at <base>/pi-web-plugins/pi-web-push/browser/.
  const url = new URL('../../../', self.registration.scope);
  const id = event.notification.data?.sessionId;
  if (id) url.searchParams.set('session', id);
  event.waitUntil(self.clients.openWindow(url.href));
});
