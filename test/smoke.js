// Run against a disposable PI WEB profile. Never inherit the active daemon's
// socket, configuration, provider credentials, projects, or port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, stat, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { prepare, checkRuns, simulateDelivery } from './fixture.js';
import { installPackage } from './package.js';

const simulate = process.argv.includes('--simulate-push');
const bin = resolve('node_modules/@jmfederico/pi-web/dist/bin');
const root = await mkdtemp('/tmp/pi-push-');
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const env = {
  HOME: root, PATH: process.env.PATH, USER: process.env.USER, SHELL: '/bin/sh',
  PI_WEB_PI_PACKAGE_DIR: resolve('node_modules/@earendil-works/pi-coding-agent'),
  PI_CODING_AGENT_DIR: join(root, 'agent'), PI_WEB_DATA_DIR: join(root, 'data'),
  PI_WEB_CONFIG: join(root, 'config.json'), PI_WEB_SESSIOND_SOCKET: join(root, 'test.sock'),
  PI_WEB_PORT: String(port), PI_WEB_HOST: '127.0.0.1',
};
const services = [];
let browser, model, logs = '';
try {
  await mkdir(env.PI_CODING_AGENT_DIR);
  const pkg = await installPackage(root);
  if (simulate) await simulateDelivery(root, pkg);
  model = await prepare(env.PI_CODING_AGENT_DIR, pkg);
  await writeFile(env.PI_WEB_CONFIG, JSON.stringify({ hostAccess: { mode: 'restricted', hosts: [] } }));
  for (const name of ['pi-web-sessiond.sh', 'pi-web-server.sh']) {
    const child = spawn(join(bin, name), [], { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    services.push(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-6000); });
  }
  let manifest;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (services.some(c => c.exitCode !== null)) break;
    const response = await fetch(origin + '/pi-web-plugins/manifest.json').catch(() => undefined);
    if (response?.ok) { manifest = await response.json(); break; }
    await delay(200);
  }
  const push = manifest?.plugins.find(p => p.id === 'pi-web-push');
  assert.ok(push?.pairedRequestVersion, 'Expected a paired push plugin');
  const state = await stat(join(env.PI_WEB_DATA_DIR, 'plugin-data/pi-web-push/push.json'));
  assert.equal(state.mode & 0o777, 0o600);
  console.log('Paired PI WEB plugin loaded:', simulate ? 'recording sender' : 'unmodified tarball');
  browser = await chromium.launch({
    headless: true, channel: process.env.CI ? undefined : 'chrome',
    args: ['--disable-background-networking'],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['notifications'] });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error.message));
  page.setDefaultTimeout(8000);
  if (simulate) await page.addInitScript(() => {
    // The Chromium headless shell can report "denied" even after granting a
    // permission. Model the user gesture and permission alongside PushManager.
    let permission = 'default';
    Object.defineProperty(Notification, 'permission', { get: () => permission });
    Notification.requestPermission = async () => {
      if (!navigator.userActivation.isActive) throw Error('Expected an enable tap');
      permission = 'granted';
      return permission;
    };
    let sub;
    PushManager.prototype.getSubscription = async () => sub;
    PushManager.prototype.subscribe = async options => {
      sub = {
        options,
        toJSON: () => ({ endpoint: 'https://web.push.apple.com/fixture', keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) } }),
        unsubscribe: async () => { sub = null; return true; },
      };
      return sub;
    };
  });
  await page.goto(origin);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Show Actions', exact: true }).first().click();
  await page.getByText('Push notifications', { exact: true }).first().click();
  const panel = page.getByRole('dialog', { name: 'Push notifications' });
  await panel.getByText('Off on this device.').waitFor();
  const worker = context.serviceWorkers().find(w => w.url().endsWith('/worker.js'));
  assert.ok(worker, 'Expected an active service worker');
  assert.equal(await worker.evaluate(() => self.registration.scope), `${origin}/pi-web-plugins/pi-web-push/browser/`);
  console.log('Mobile settings, paired request, service worker registration OK');
  if (simulate) {
    await panel.getByText('Enable notifications').click();
    await panel.getByText('Enabled on this device.').waitFor();
    const names = panel.getByRole('checkbox', { name: 'Show session name' });
    assert.equal(await names.isChecked(), false);
    await names.check();
    await panel.getByText('Session names shown on this device.').waitFor();
    if (process.argv.includes('--screenshot')) await panel.screenshot({ path: 'docs/notifications.png' });
    await panel.getByText('Close', { exact: true }).click();
    await page.getByRole('button', { name: 'Show Actions', exact: true }).first().click();
    await page.getByText('Push notifications', { exact: true }).first().click();
    await panel.getByText('Enabled on this device.').waitFor();
    assert.equal(await names.isChecked(), true);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 1);
    await panel.getByText('Send test notification').click();
    await panel.getByText(/Test accepted/).waitFor();
    await checkRuns(origin, root);
    await names.uncheck();
    await panel.getByText('Session names hidden on this device.').waitFor();
    await panel.getByText('Disable on this device').click();
    await panel.getByText('Off on this device.').waitFor();
  }
  await worker.evaluate(async () => {
    let done;
    const event = new Event('push');
    event.data = { json: () => ({ sessionId: 'demo-1', kind: 'input', sessionName: 'Willow notes' }) };
    event.waitUntil = p => { done = p; };
    self.registration.showNotification = async (title, options) => { self.alert = { title, options }; };
    self.dispatchEvent(event);
    await done;
  });
  const alert = await worker.evaluate(() => self.alert);
  assert.equal(alert.title, 'Willow notes');
  assert.equal(alert.options.data.sessionId, 'demo-1');
  assert.match(alert.options.body, /input/);
  const target = await worker.evaluate(async () => {
    const event = new Event('notificationclick');
    let target;
    self.clients.openWindow = async url => { target = url; };
    event.notification = { data: self.alert.options.data, close() {} };
    event.waitUntil = p => { void p; };
    self.dispatchEvent(event);
    return target;
  });
  assert.equal(target, origin + '/?session=demo-1');
  console.log('Synthetic input push and click handled (no external delivery)');
} catch (error) {
  console.error(logs.split('\n').filter(l => /error|failed|invalid|pi-web-push/i.test(l)).map(l => l.slice(0,240)).join('\n'));
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) console.error(await page.evaluate(() => ({
    permission: window.Notification?.permission,
    status: document.querySelector('.pi-push [role=status]')?.textContent,
  })));
  throw error;
} finally {
  model?.close();
  await browser?.close();
  for (const child of services.reverse()) {
    if (child.exitCode !== null || !child.pid) continue;
    const stopped = once(child, 'exit');
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 4000);
    await stopped;
    clearTimeout(kill);
  }
  await rm(root, { recursive: true, force: true });
}
