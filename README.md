# PI WEB Push

A local Pi package with a companion extension, a PI WEB v5 plugin and a push-only service worker. No extra public server, Cloudflare rule or patch to PI WEB. Tested with Pi 1.10.0 and PI WEB 1.202612.6 on macOS. Intended for one trusted user on the local PI WEB machine, served over HTTPS.

## Install

From a Mac terminal, not a terminal inside PI WEB:

```sh
cd ~/git/pi-web-push
npm ci --ignore-scripts
npm run build
pi install "$PWD"
```

The local package is loaded in place. Keep the directory and its dependencies. The build bundles the public companion bridge, not another Pi runtime. The web plugin is enabled by default for a new install. Check **Settings → Packages** if you previously disabled it.

When it's safe to interrupt **all hosted agents and terminals**, run `pi-web restart` from the Mac terminal and then `pi-web doctor`. A browser reload alone cannot activate a new server plugin. After source updates, rebuild before restarting.

## Enable a device

1. On iOS 16.4+, open the installed Home Screen app, not a Safari tab. Reopen or reload it after plugin installation. Sign in normally.
2. Open **Actions → Push notifications** or tap **Alerts** beside the model controls in a session.
3. Tap **Enable notifications**, allow notifications and choose **Send test notification**. The test bypasses foreground muting. Acceptance by the push provider isn't proof of delivery; check Notification Center and Focus settings.
4. Start a run, switch away from the app, and tap its notification to open the session. You may need to sign in again. The Mac must be awake and online. The phone app need not be open.

Use **Disable on this device** before removing the Home Screen app. Re-enable after clearing browser data or resetting the server keys. To remove the package, disable alerts on devices, run `pi remove "$HOME/git/pi-web-push"` from a Mac terminal and restart PI WEB when safe.

## Behavior and privacy

- Only sessions hosted by PI WEB can reach the paired plugin. Regular CLI sessions don't send notifications. There is no replay of old turns.
- `agent_settled` sends a completion or model failure after automatic retries/follow-ups. Aborts, yielding to child sessions, relay dispatch and self-archive are skipped. Successful `ask_user`, `request_private_input` and `request_human_intervention` tool results signal input **instead** of completion. A blocking Pi UI prompt still open after three seconds gets an input alert. Plain text questions aren't parsed.
- A visible, focused session composer on a subscribed device refreshes a 30-second mute for that session every 15 seconds. This is best effort: if iOS suspends the app before sending the visibility change, a very quick completion may be muted. Other devices/sessions are independent. Notifications are grouped by session.
- The notification payload contains only an event kind and opaque session ID. The service worker constructs a same-origin `?session=` link; no message, prompt, file, project name or login token is included. The worker has no fetch handler and does not cache PI WEB.
- Server-side `push.json` in the host-assigned plugin data directory contains private VAPID keys and subscriptions (mode 0600). Keep this out of source control and treat it as a secret. The plugin does not isolate data from other code running as the same macOS account. Enrolled devices can receive generic alerts even after an Access login expires; opening the session still requires Access.
- Uses `web-push` directly with the browser's push service. The browser supplies its HTTPS origin as the VAPID subject. Supported endpoints: Apple, FCM, Mozilla. Up to 16 subscriptions. Delivery is best effort with a one-hour TTL, no background retry queue. Expired subscriptions (404/410) are discarded. No third-party bot or notification relay.

## Local verification

```sh
npm test
npm run test:smoke
```

`npm test` checks settlement, input requests, muting, validation, persistence, delivery failures and encrypted request generation. The smoke test uses a disposable loopback PI WEB instance with a fresh agent profile, a local mock model, a simulated PushManager and a recording sender instead of Apple's network. It exercises the real Pi loop, companion bridge, mobile-size Chrome UI, enable/test/disable, worker registration and a synthetic push/click. It doesn't prove iOS delivery. Requires installed Chrome and the locked PI WEB install (or set `PUSH_TEST_PI_WEB_BIN` to its launcher directory and `PI_WEB_PI_PACKAGE_DIR` to your Pi SDK installation).
