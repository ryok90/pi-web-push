import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  const sessionManager = { getEntries: () => [], getSessionId: () => 'session-9', getSessionName: () => 'Willow notes' };
  const emit = (name, event = {}) => hooks.get(name)(event, { sessionManager });
  return { pushes, warnings, call, emit, start, dataDirectory, sessionManager };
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

test('tracked children stay silent, but parents and independent forks still notify', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, emit, pushes, sessionManager } = fixture(t);
  await call('subscribe', device());
  const marker = { type: 'custom', customType: 'pi-web.subsession.spawned',
    data: { version: 1, spawnedBySessionId: 'root', spawnedSessionId: 'session-9' } };
  sessionManager.getEntries = () => [marker];
  for (const messages of [[assistant], [{ ...assistant, stopReason: 'error' }],
    [assistant, { role: 'toolResult', details: { interventionRequired: true } }]]) {
    emit('agent_start');
    emit('agent_end', { messages });
    await emit('agent_settled');
  }
  emit('ui_prompt_start');
  t.mock.timers.tick(3100);
  assert.deepEqual(pushes, []);

  for (const id of ['root', 'fork']) {
    sessionManager.getSessionId = () => id;
    sessionManager.getEntries = () => id === 'root' ? [{ type: 'custom', customType: 'pi-web.subsession.link' }] : [marker];
    emit('agent_start');
    emit('agent_end', { messages: [assistant] });
    await emit('agent_settled');
  }
  assert.deepEqual(pushes, [{ kind: 'done', sessionId: 'root' }, { kind: 'done', sessionId: 'fork' }]);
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

test('session names are opt-in per device, survive reload and never leak after opt-out', async t => {
  const { call, pushes, emit, start, sessionManager } = fixture(t);
  const { id, ...rest } = device();
  await call('subscribe', { id, ...rest });
  await call('subscribe', device());
  const change = showSessionName => call('set-title', { id, showSessionName });
  await assert.rejects(change('true'));
  assert.deepEqual(await call('preferences', { id }), { enabled: true, showSessionName: false });
  await change(true);
  assert.deepEqual(await start().request({ scope: { kind: 'machine' }, operation: 'preferences', input: { id } }),
    { enabled: true, showSessionName: true });
  const finish = async () => {
    emit('agent_start');
    emit('agent_end', { messages: [assistant] });
    await emit('agent_settled');
  };
  const generic = { sessionId: 'session-9', kind: 'done' };
  await finish();
  assert.deepEqual(pushes.splice(0), [{ ...generic, sessionName: 'Willow notes' }, generic]);
  sessionManager.getSessionName = () => '  New\nname  ';
  await finish();
  assert.deepEqual(pushes.splice(0), [{ ...generic, sessionName: 'New name' }, generic]);
  for (const name of [undefined, '  ']) {
    sessionManager.getSessionName = () => name;
    await finish();
    assert.deepEqual(pushes.splice(0), [generic, generic]);
  }
  sessionManager.getSessionName = () => 'Private title';
  await change(false);
  await finish();
  assert.deepEqual(pushes, [generic, generic]);
});

test('re-enrollment clears name consent and old clients keep boolean status', async t => {
  const { call, pushes } = fixture(t);
  const d = device();
  await call('subscribe', d);
  await call('set-title', { id: d.id, showSessionName: true });
  await call('test', d);
  assert.deepEqual(pushes.pop(), { kind: 'test', sessionName: 'Example session' });
  await call('notify', { sessionId: 'a', kind: 'input', sessionName: '🚲'.repeat(2000) });
  assert.equal([...pushes.pop().sessionName].length, 96);
  await call('unsubscribe', d);
  await assert.rejects(call('set-title', { id: d.id, showSessionName: true }));
  await call('subscribe', d);
  assert.equal(await call('status', d), true);
  await call('notify', { sessionId: 'a', kind: 'failed', sessionName: 'Private' });
  assert.deepEqual(pushes, [{ sessionId: 'a', kind: 'failed' }]);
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

test('device and scope checks bound enrollment without blocking replacement', async t => {
  const { call, start } = fixture(t);
  await assert.rejects(start().request({ scope: { kind: 'project' }, operation: 'key' }));
  await assert.rejects(call('subscribe', { ...device(), id: '-'.repeat(36) }));
  await assert.rejects(call('subscribe', { ...device(), origin: 'http://notify.example' }));
  const d = device();
  await call('subscribe', d);
  for (let i = 1; i < 16; i++) await call('subscribe', device());
  await assert.rejects(call('subscribe', device()), /limit/);
  const replacement = { ...device(), id: d.id };
  await call('subscribe', replacement);
  const moved = { ...replacement, id: randomUUID() };
  await call('subscribe', moved);
  assert.equal(await call('status', d), false);
  assert.equal(await call('status', moved), true);
});

test('existing keys and subscriptions survive upgrades; offline reset revokes all devices', async t => {
  const { dataDirectory, start } = fixture(t);
  const file = join(dataDirectory, 'push.json');
  const keys = generateVAPIDKeys();
  const d = device();
  writeFileSync(file, JSON.stringify({ keys, devices: [d] }));
  const get = (peer, operation) => peer.request({ scope: { kind: 'machine' }, operation, input: { id: d.id } });
  const upgraded = start();
  assert.equal(await get(upgraded, 'key'), keys.publicKey);
  assert.equal(await get(upgraded, 'test'), true);
  rmSync(file);
  const reset = start();
  assert.notEqual(await get(reset, 'key'), keys.publicKey);
  assert.equal(await get(reset, 'test'), false);
});

test('a late expiry cannot remove a replacement subscription', async t => {
  const { promise, reject } = Promise.withResolvers();
  const { call } = fixture(t, () => promise);
  const d = device();
  await call('subscribe', d);
  const delivery = call('test', d);
  await call('subscribe', { ...device(), id: d.id });
  reject(Object.assign(Error('expired'), { statusCode: 404 }));
  assert.equal(await delivery, false);
  assert.equal(await call('status', d), true);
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
