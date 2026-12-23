import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import extension from '../build/extension.js';
import { createPeer } from '../server.js';

function fixture(t, send) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'push-'));
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
  const warnings = [], pushes = [];
  const logger = { warn: (...args) => warnings.push(args) };
  const start = () => createPeer({ dataDirectory, logger }, send ?? (async (sub, body, opts) => {
    // Exercise the real library's payload encryption and VAPID signing without sending.
    assert.equal(generateRequestDetails(sub, body, opts).method, 'POST');
    pushes.push(JSON.parse(body));
  }));
  const peer = start();
  const call = (operation, input = {}) => peer.request({ scope: { kind: 'machine' }, operation, input });
  const hooks = new Map();
  extension({
    on(name, handle) { hooks.set(name, handle); },
    events: { emit(name, message) {
      assert.equal(name, 'pi-web:companion-backend:discover');
      assert.equal(message.pluginId, 'pi-web-push');
      message.accept(() => ({ forScope: () => ({ request: call }) }));
    } },
  });
  const emit = (name, event = {}) => hooks.get(name)(event, { sessionManager: { getSessionId: () => 'session-9' } });
  return { pushes, warnings, call, emit, start, dataDirectory };
}
function device() {
  return {
    id: randomUUID(), origin: 'https://notify.example',
    subscription: {
      endpoint: 'https://web.push.apple.com/' + randomUUID(),
      keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
    },
  };
}
const assistant = { role: 'assistant', stopReason: 'stop', content: 'not for notifications' };

test('retry, completion, error and abort only notify on final settlement', async t => {
  const { call, emit, pushes } = fixture(t);
  await call('subscribe', device());
  const failure = { ...assistant, stopReason: 'error' };
  emit('agent_start');
  emit('agent_end', { messages: [failure] });
  emit('agent_start');
  emit('agent_end', { messages: [assistant] });
  assert.equal(pushes.length, 0);
  await emit('agent_settled');
  await emit('agent_settled');
  emit('agent_start');
  emit('agent_end', { messages: [failure] });
  await emit('agent_settled');
  emit('agent_start');
  emit('agent_end', { messages: [assistant] });
  await emit('agent_settled', { aborted: true });
  assert.deepEqual(pushes, [{ kind: 'done', sessionId: 'session-9' }, { kind: 'failed', sessionId: 'session-9' }]);
});

test('PI WEB input tools replace completion, without sending sensitive details', async t => {
  const { call, emit, pushes } = fixture(t);
  await call('subscribe', device());
  for (const toolName of ['ask_user', 'request_human_intervention', 'request_private_input', 'yield_to_subsessions']) {
    emit('agent_start');
    emit('agent_end', { messages: [assistant, { role: 'toolResult', toolName, isError: false,
      details: { reason: 'private', interventionRequired: toolName !== 'yield_to_subsessions' } }] });
    await emit('agent_settled');
  }
  assert.deepEqual(pushes, Array(3).fill({ kind: 'input', sessionId: 'session-9' }));
});

test('blocking prompts debounce and cancel on shutdown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, emit, pushes } = fixture(t);
  await call('subscribe', device());
  emit('ui_prompt_start'); emit('ui_prompt_end');
  t.mock.timers.tick(3100);
  assert.equal(pushes.length, 0);
  emit('ui_prompt_start');
  t.mock.timers.tick(3100);
  emit('ui_prompt_start'); emit('session_shutdown');
  t.mock.timers.tick(3100);
  assert.deepEqual(pushes, [{ kind: 'input', sessionId: 'session-9' }]);
});

test('subscriptions persist privately, deduplicate and can be removed', async t => {
  const { call, start, dataDirectory, pushes } = fixture(t);
  const d = device();
  const key = await call('key');
  await call('subscribe', d);
  await call('subscribe', d);
  assert.equal(statSync(join(dataDirectory, 'push.json')).mode & 0o777, 0o600);
  const reloaded = start();
  assert.equal(await reloaded.request({ scope: { kind: 'machine' }, operation: 'key' }), key);
  await reloaded.request({ scope: { kind: 'machine' }, operation: 'notify', input: { sessionId: 'a', kind: 'failed' } });
  assert.equal(pushes.length, 1);
  assert.equal(await call('test', d), true);
  await call('unsubscribe', d);
  assert.equal(await call('status', d), false);
  assert.equal(await call('test', d), false);
});

test('presence only mutes the matching device and session until expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { call, pushes } = fixture(t);
  const d = device();
  await call('subscribe', d);
  await call('subscribe', device());
  await call('view', { id: d.id, sessionId: 'a' });
  const notify = sessionId => call('notify', { kind: 'done', sessionId });
  await notify('a'); await notify('b');
  t.mock.timers.tick(30001);
  await notify('a');
  assert.deepEqual(pushes.map(p => p.sessionId), ['a', 'b', 'b', 'a', 'a']);
});

test('reject arbitrary destinations and unrecognized notifications', async t => {
  const { call } = fixture(t);
  for (const endpoint of ['http://127.0.0.1/', 'https://other.example/x', 'https://web.push.apple.com:8443/x', 'https://web.push.apple.com@other.example/x']) {
    const d = device();
    d.subscription.endpoint = endpoint;
    await assert.rejects(call('subscribe', d));
  }
  await assert.rejects(call('notify', { kind: 'raw', sessionId: 'a' }));
  await assert.rejects(call('notify', { kind: 'done', sessionId: 'https://other.example' }));
});

test('prune expired endpoints, retain transient failures, redact diagnostics', async t => {
  let statusCode = 503;
  const { call, warnings } = fixture(t, async () => { throw Object.assign(Error('sensitive endpoint'), { statusCode }); });
  const d = device();
  await call('subscribe', d);
  assert.equal(await call('test', d), false);
  assert.equal(await call('status', d), true);
  statusCode = 410;
  await call('notify', { kind: 'done', sessionId: 'a' });
  await flush();
  assert.equal(await call('status', d), false);
  assert.doesNotMatch(JSON.stringify(warnings), /sensitive endpoint/);
});
