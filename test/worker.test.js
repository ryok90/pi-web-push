import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('use a supplied name only as the title; legacy payloads retain PI WEB', async () => {
  let push, shown;
  const self = {
    registration: { showNotification: async (title, options) => { shown = { title, options }; } },
    addEventListener(name, callback) { if (name === 'push') push = callback; },
  };
  runInNewContext(readFileSync(new URL('../browser/worker.js', import.meta.url), 'utf8'), { self, URL });
  for (const sessionName of [undefined, '  ', 'Willow notes']) {
    let finished;
    push({
      data: { json: () => ({ kind: 'input', sessionId: 'demo', sessionName }) },
      waitUntil(task) { finished = task; },
    });
    await finished;
    assert.equal(shown.title, sessionName?.trim() || 'PI WEB');
    assert.equal(shown.options.body, 'Your agent needs input.');
    assert.equal(shown.options.tag, 'pi-demo');
    assert.deepEqual({ ...shown.options.data }, { sessionId: 'demo' });
  }
});

test('push worker keeps clicks on the HTTPS deployment path and out of the fetch pipeline', async () => {
  const handlers = {};
  let target;
  const self = {
    registration: { scope: 'https://notify.example/team/pi/pi-web-plugins/pi-web-push/browser/' },
    clients: { openWindow: async href => { target = href; } },
    addEventListener: (name, callback) => { handlers[name] = callback; },
  };
  runInNewContext(readFileSync(new URL('../browser/worker.js', import.meta.url), 'utf8'), { self, URL });
  assert.deepEqual(Object.keys(handlers).sort(), ['notificationclick', 'push']);
  for (const sessionId of [undefined, 'session-1', 'https://other.example/a#fragment']) {
    let finished;
    handlers.notificationclick({
      notification: { data: { sessionId }, close() {} },
      waitUntil(task) { finished = task; },
    });
    await finished;
    const expected = new URL('https://notify.example/team/pi/');
    if (sessionId) expected.searchParams.set('session', sessionId);
    assert.equal(target, expected.href);
  }
});
