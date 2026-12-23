const deviceKey = 'pi-web-push.device';
const enabledKey = 'pi-web-push.enabled';

// PI WEB serves both versioned and stable asset URLs. Keep the registration
// (and its subscription) scoped to this plugin, not to a single build hash.
const worker = new URL('./worker.js', import.meta.url);
worker.pathname = worker.pathname.replace(/\/revisions\/sha256(?:%3A|:)[a-f0-9]{64}\//i, '/');
const scope = new URL('./', worker);

function peerFor(context) {
  return context.backend?.forScope({ kind: 'machine' });
}

async function prepareWorker() {
  const reg = await navigator.serviceWorker.register(worker, { scope: scope.href });
  // navigator.serviceWorker.ready waits for a controller of the *page*, which
  // this push-only worker intentionally isn't.
  if (reg.active) return reg;
  const installing = reg.installing ?? reg.waiting;
  if (!installing) throw Error('No worker');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(false), 15000);
    function finish(ok) {
      clearTimeout(timer);
      installing.removeEventListener('statechange', check);
      if (ok) resolve(); else reject(Error('Worker activation failed'));
    }
    function check() {
      if (installing.state === 'activated') finish(true);
      if (installing.state === 'redundant') finish(false);
    }
    installing.addEventListener('statechange', check);
    check();
  });
  return reg;
}

function showSettings(context, signal) {
  const peer = peerFor(context);
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'push-title');
  // All dynamic status is assigned using textContent, never interpolated HTML.
  dialog.innerHTML = `<link rel="stylesheet" href="${new URL('./style.css', import.meta.url)}">
    <h2 id="push-title">Push notifications</h2>
    <p>Get alerts for completed runs, errors and requests for input.</p>
    <p role="status">Checking this device…</p>
    <div class="titles" hidden>
      <label><input type="checkbox" aria-describedby="push-privacy">Show session name</label>
      <p id="push-privacy">Session names may reveal private details on your lock screen.</p>
    </div>
    <button type="button" class="primary" disabled>Enable notifications</button>
    <button type="button" class="test" hidden>Send test notification</button>
    <form method="dialog"><button>Close</button></form>`;
  dialog.className = 'pi-push';
  document.body.append(dialog);
  const status = dialog.querySelector('[role=status]');
  const toggle = dialog.querySelector('.primary');
  const titles = dialog.querySelector('.titles');
  const showName = titles.querySelector('input');
  const test = dialog.querySelector('.test');
  const close = () => dialog.close();
  dialog.addEventListener('close', () => {
    dialog.remove();
    signal.removeEventListener('abort', close);
  }, { once: true });
  signal.addEventListener('abort', close, { once: true });
  dialog.showModal();
  if (!peer?.request || !window.isSecureContext || !navigator.serviceWorker || !window.Notification || !window.PushManager) {
    status.textContent = 'On iPhone, open PI WEB from the Home Screen on iOS 16.4 or later. Push requires HTTPS and the server plugin.';
    return;
  }

  let id, reg, key, enabled, sub;
  function matchesServer() {
    return sub && String(new Uint8Array(sub.options.applicationServerKey)) === String(key);
  }
  function update(on, showSessionName = false) {
    enabled = on;
    localStorage.setItem(enabledKey, String(on));
    toggle.textContent = on ? 'Disable on this device' : 'Enable notifications';
    titles.hidden = test.hidden = !on;
    showName.checked = on && showSessionName;
    status.textContent = on ? 'Enabled on this device.' : 'Off on this device.';
    window.dispatchEvent(new Event('pi-web-push-change'));
  }
  async function busy(action) {
    toggle.disabled = test.disabled = showName.disabled = true;
    try {
      await action();
    } catch {
      status.textContent = Notification.permission === 'denied'
        ? 'Allow notifications for PI WEB in your device settings, then try again.'
        : 'Could not connect. Check your login, network and push permissions, then reopen this panel.';
    } finally {
      toggle.disabled = test.disabled = showName.disabled = !key || !reg;
    }
  }
  toggle.onclick = () => busy(async () => {
    if (enabled) {
      await peer.request('unsubscribe', { id });
      update(false);
      await sub?.unsubscribe();
      sub = null;
      return;
    }
    // The iOS permission request must start directly from this tap.
    if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
      throw Error('Permission denied');
    }
    if (sub && !matchesServer()) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await peer.request('subscribe', { id, origin: location.origin, subscription: sub.toJSON() });
    update(true);
  });
  showName.onchange = () => busy(async () => {
    const requested = showName.checked;
    try {
      await peer.request('set-title', { id, showSessionName: requested });
    } catch (error) {
      showName.checked = !requested;
      throw error;
    }
    status.textContent = showName.checked ? 'Session names shown on this device.' : 'Session names hidden on this device.';
  });
  test.onclick = () => busy(async () => {
    status.textContent = await peer.request('test', { id })
      ? 'Test accepted by the push service. Check Notification Center.'
      : 'Delivery failed. Disable and re-enable notifications to reconnect.';
  });
  void busy(async () => {
    id = localStorage.getItem(deviceKey) || crypto.randomUUID();
    localStorage.setItem(deviceKey, id);
    const [registration, publicKey, preferences] = await Promise.all([
      prepareWorker(), peer.request('key', {}), peer.request('preferences', { id }),
    ]);
    reg = registration;
    key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    sub = await reg.pushManager.getSubscription();
    update(preferences.enabled && Boolean(matchesServer()) && Notification.permission === 'granted',
      preferences.showSessionName);
  });
}

// Presence expires if iOS suspends the app before the final message arrives.
function composer(context, lifetimeSignal) {
  const peer = peerFor(context);
  if (!peer?.request || context.machineId !== 'local') return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-button';
  button.textContent = 'Alerts';
  button.title = 'Push notifications';
  button.onclick = () => showSettings(context, lifetimeSignal);
  const { signal, sessionId } = context;
  function presence() {
    const id = localStorage.getItem(deviceKey);
    if (!id || localStorage.getItem(enabledKey) !== 'true') return;
    const visible = !signal.aborted && document.visibilityState === 'visible' && document.hasFocus() && button.getClientRects().length > 0;
    void peer.request('view', { id, sessionId: visible ? sessionId : null }).catch(() => {});
  }
  const timer = setInterval(presence, 15000);
  for (const event of ['focus', 'blur', 'pagehide', 'pageshow', 'pi-web-push-change']) {
    window.addEventListener(event, presence, { signal });
  }
  document.addEventListener('visibilitychange', presence, { signal });
  signal.addEventListener('abort', () => { clearInterval(timer); presence(); }, { once: true });
  requestAnimationFrame(presence);
  return button;
}

export default {
  apiVersion: 5, name: 'Push notifications',
  activate: ({ lifetimeSignal }) => ({ contributions: {
    actions: [{
      id: 'settings', title: 'Push notifications', group: 'Notifications',
      enabled: context => context.catalog.machineId === 'local',
      run: context => showSettings(context, lifetimeSignal),
    }],
    composerModelControls: [{ id: 'alerts', create: context => composer(context, lifetimeSignal) }],
  } }),
};
