import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';

// Don't let browser-provided endpoints turn the daemon into a generic HTTP proxy.
const services = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const devicePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sessionPattern = /^[a-zA-Z0-9_-]{1,128}$/;

function subscriptionFor(input) {
  const { endpoint, keys } = input.subscription ?? {};
  if (typeof endpoint !== 'string' || endpoint.length > 4096) throw Error('Invalid endpoint');
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || !services.has(url.hostname) || url.port ||
      url.username || url.password || url.hash || url.pathname === '/') throw Error('Unsupported push service');
  if (typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string' ||
      !/^[\w-]{87}$/.test(keys.p256dh) || !/^[\w-]{22}$/.test(keys.auth)) throw Error('Invalid push keys');
  const subject = URL.parse(input.origin);
  if (!subject || subject.protocol !== 'https:' || subject.origin !== input.origin) throw Error('HTTPS required');
  return { id: input.id, origin: subject.origin, subscription: {
    endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth },
  } };
}

export function createPeer({ dataDirectory, logger }, send = sendNotification) {
  const file = join(dataDirectory, 'push.json');
  let state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { keys: generateVAPIDKeys(), devices: [] };
  // Mutations are synchronous and atomic; no awaits between snapshot and commit.
  function save(devices) {
    const next = { keys: state.keys, devices };
    const temp = `${file}.${randomUUID()}`;
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
    state = next;
  }
  if (!existsSync(file)) save([]);
  const viewing = new Map();
  function remove(device) {
    // A late 410 from a replaced subscription must not delete its successor.
    if (!state.devices.includes(device)) return;
    save(state.devices.filter(item => item !== device));
    viewing.delete(device.id);
  }
  async function deliver(device, payload, name) {
    // Keep the name out of the encrypted payload entirely unless this device
    // opted in. Missing preferences in v0.1 subscriptions mean private titles.
    const title = device.showSessionName === true && typeof name === 'string'
      ? name.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim() : '';
    const body = title ? { ...payload, sessionName: [...title].slice(0, 96).join('') } : payload;
    try {
      await send(device.subscription, JSON.stringify(body), {
        vapidDetails: { ...state.keys, subject: device.origin },
        TTL: 3600, urgency: payload.kind === 'input' ? 'high' : 'normal', timeout: 8000,
      });
      return true;
    } catch (error) {
      if (error?.statusCode === 404 || error?.statusCode === 410) remove(device);
      logger.warn('Push delivery failed', { status: Number(error?.statusCode) || 0 });
      return false;
    }
  }
  return {
    async request({ scope, operation, input }) {
      if (scope.kind !== 'machine') throw Error('Machine scope required');
      if (operation === 'key') return state.keys.publicKey;
      if (operation === 'notify') {
        const { sessionId, kind } = input;
        if (typeof sessionId !== 'string' || !sessionPattern.test(sessionId) || !['done', 'input', 'failed'].includes(kind)) {
          throw Error('Invalid notification');
        }
        for (const device of state.devices) {
          const active = viewing.get(device.id);
          if (active?.sessionId === sessionId && active.until > Date.now()) continue;
          // Never wait on Apple before releasing Pi's settlement handler.
          void deliver(device, { sessionId, kind }, input.sessionName).catch(() => logger.warn('Push cleanup failed'));
        }
        return null;
      }
      const id = input?.id;
      if (typeof id !== 'string' || !devicePattern.test(id)) throw Error('Invalid device');
      const device = state.devices.find(item => item.id === id);
      switch (operation) {
        case 'subscribe': {
          const next = subscriptionFor(input);
          const others = state.devices.filter(item => item !== device && item.subscription.endpoint !== next.subscription.endpoint);
          if (others.length >= 16) throw Error('Device limit reached');
          save([...others, next]);
          return true;
        }
        case 'unsubscribe':
          if (device) remove(device);
          return true;
        case 'status': return Boolean(device);
        case 'preferences': return { enabled: Boolean(device), showSessionName: device?.showSessionName === true };
        case 'set-title': {
          if (!device || typeof input.showSessionName !== 'boolean') throw Error('Invalid notification preference');
          const next = { ...device, showSessionName: input.showSessionName };
          save(state.devices.map(item => item === device ? next : item));
          return next.showSessionName;
        }
        case 'test': return device ? deliver(device, { kind: 'test' }, 'Example session') : false;
        case 'view':
          if (!device) return false;
          if (typeof input.sessionId === 'string' && sessionPattern.test(input.sessionId)) {
            viewing.set(id, { sessionId: input.sessionId, until: Date.now() + 30000 });
          } else viewing.delete(id);
          return true;
        default: throw Error('Unknown push operation');
      }
    },
  };
}

export default {
  apiVersion: 5, name: 'Push notifications',
  activate: context => ({ peer: createPeer(context) }),
};
