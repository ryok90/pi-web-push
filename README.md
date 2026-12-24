# PI WEB Push

Get a notification when a [PI WEB](https://pi-web.dev/) agent finishes, fails, or needs your input. Tap the alert to open that session. On iPhone, it works through the Home Screen app, even when the app isn't open.

The host sends encrypted Web Push directly to the browser's push service. No separate relay, new public endpoint, bot account, or PI WEB patch. Notifications are opt-in on each device.

## Before you install

- Use a **private, single-user** PI WEB instance served over HTTPS. The plugin covers all top-level hosted sessions on the **local machine**. It does not separate users, filter projects, or monitor standalone Pi terminals.
- Keep the host online and awake. Its network must allow outbound HTTPS to your push service.
- On iPhone or iPad, use iOS/iPadOS 16.4 or later and **Add to Home Screen** from Safari. A regular Safari tab can't enroll for background push on iOS.
- Tested with PI WEB 1.202612.6 (plugin API v5) and Pi 1.10.0 on macOS. The package requires Node.js 22.19.0 or later. Push endpoints are restricted to Apple, Firebase Cloud Messaging and Mozilla; this isn't a guarantee of delivery on every browser.

## Install

In PI WEB, open **Settings → Packages → + Install** on the local machine and enter `npm:pi-web-push`. Alternatively, use the host terminal with the same Pi profile:

```sh
pi install npm:pi-web-push
```

Check that the package's **PI WEB** switch is on. Follow the restart guidance in Settings. A page reload alone won't load the new server plugin.

**Restarting interrupts hosted agents and terminals.** Wait for a safe time. For a native service installation, run `pi-web restart` and then `pi-web doctor` from a host terminal **outside PI WEB**. Reopen the app afterward.

## Turn on alerts

1. Open **Actions → Push notifications**, or tap **Alerts** next to the session's model controls.
2. Tap **Enable notifications** and allow the permission request.
3. Choose **Send test notification**. Check Notification Center. A successful response means the push service accepted the message, not that your device displayed it.
4. Start a run and switch away from PI WEB. Tap the notification to return to the session. Your usual sign-in still applies.

### Use the session name as the title

After enabling notifications, turn on **Show session name** on each device where you want it. It’s off by default, including after upgrading from 0.1. With the setting on, an alert might read:

> **Willow notes**<br>
> Your agent needs input.

Unnamed sessions still use **PI WEB**. iOS controls the separate “from” line. **Send test notification** uses **Example session** when names are enabled. Turning off notifications clears the preference for that device.

![Push settings with Show session name enabled](docs/notifications.png)

## What triggers an alert?

| Event | Alert |
| --- | --- |
| A run finishes after retries and queued follow-ups | Agent finished. Tap to review. |
| A run settles with a model error | Agent run failed. Tap to review. |
| PI WEB waits for an answer, private input or human intervention, or a blocking Pi dialog stays open for three seconds | Your agent needs input. |

Only top-level sessions send alerts. Tracked subsessions stay silent, even on errors or input requests. Independent sessions still send their own alerts.

A request for input replaces the completion alert for that turn. The plugin doesn't read prose to guess whether a question needs an answer. It skips aborts, child-session yields, relay dispatches and self-archiving. No old turns are replayed.

A focused, visible session normally mutes its own alerts on that device. The composer refreshes this signal every 15 seconds; it expires after 30 seconds. If the OS suspends the app immediately, a quick completion can still be muted. The test button bypasses muting. Alerts for a session share a notification tag and may replace one another.

## Privacy and trust

- By default, the encrypted payload contains only the event type and opaque session ID (type alone for a test). **Show session name** adds the title only for the device that opted in. Names, including automatically generated ones, may contain private details visible on your lock screen. No prompt or response is used as a fallback. Turning the setting off affects future alerts, not those already sent.
- The browser's push provider sees delivery metadata, including timing and the HTTPS origin used as the VAPID contact. The host generates its own keys. The service worker only handles push and clicks; it doesn't intercept page requests, cache PI WEB, or bypass authentication.
- **Treat everyone with PI WEB access as trusted.** The machine-scoped plugin relies on the host's access controls. Each enrolled device can receive notifications for all top-level local sessions, even after its web login expires. Up to 16 devices can enroll. Delivery is best effort, with a one-hour expiry and no plugin retry queue. Expired subscriptions (404/410) are removed.
- The host stores keys and subscriptions in `plugin-data/pi-web-push/push.json` under `PI_WEB_DATA_DIR` (default `~/.pi-web`). This file is private (0600), not encrypted at rest. Protect it and its backups like credentials. Never attach it to an issue. Other software running under the same OS account may be able to read it.

### Disable or revoke

**This device:** choose **Disable on this device** before clearing site data or removing the Home Screen app. To uninstall the plugin, disable each device, remove the package in Settings or run `pi remove npm:pi-web-push`, then restart as instructed.

**Lost device:** revoke its access to PI WEB first. Signing out alone doesn't stop push. To reset **all** subscriptions and keys, stop PI WEB including the session daemon at a safe time, delete **only** the plugin's `push.json` above, and start PI WEB again. Re-enable alerts on trusted devices. Already queued alerts may still arrive. Removing the package alone may leave state on disk.

## Troubleshooting

- **No Push notifications action:** select the local machine, check package status, and confirm the session daemon actually restarted. If the host CLI can't locate Pi, set `PI_WEB_PI_PACKAGE_DIR` to the installed Pi SDK package root before running it.
- **No permission prompt:** use the installed Home Screen app on iOS, verify HTTPS and check OS notification settings. Your proxy must serve the plugin's worker script from the same authenticated origin, not a login page. Don't exempt it from authentication.
- **Test accepted but silent:** check Focus and OS notification settings. If delivery fails or you reset the keys, reopen settings and re-enable notifications. If a normal run was silent, try a longer run with the app in the background.
- **Updates:** use Settings → Packages and follow its restart instructions. Reopen the app after updating. The plugin ID and worker scope are stable across package revisions.

See [development and verification](CONTRIBUTING.md) for local builds and tests. MIT; see [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
