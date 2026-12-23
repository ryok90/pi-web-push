# Development and verification

Use Node.js ≥22.19.0 and npm. Run from the checkout root on macOS or Linux:

```sh
npm ci --ignore-scripts
npm test
npm run test:package
npm run test:smoke
```

The smoke test needs Chrome. On Linux, also run `npm rebuild node-pty` to build the native module for PI WEB. CI uses the locked Playwright Chromium headless shell instead of system Chrome. To reproduce that browser selection, run `./node_modules/.bin/playwright-core install chromium --only-shell` and then `CI=true npm run test:smoke`.

- Unit tests cover settlement, prompts, foreground muting, validation, real encrypted request construction, persistence, revocation, and same-origin notification links.
- The package test builds a real tarball, checks the file list and imports each entry point after a script-free, production-only npm install outside the checkout. It may need registry access. The extension bundles PI WEB's public companion bridge, not another copy of Pi.
- The smoke test starts disposable loopback services with separate home, agent profile, data, port and daemon socket. The first pass uses an unmodified package. The second changes **only the disposable installation** to use a recording sender and a mock subscription. A loopback model drives real Pi completion, model failure and input events. A synthetic push and click check the worker. No real provider credentials, live instances or push services are used. Run `node test/smoke.js --simulate-push --screenshot` to refresh the cropped settings screenshot.
- The dev-only Pi SDK pins older versions of minimatch and semver. Root overrides select patched versions for the tests. Neither the SDK nor its dependencies ship in the extension bundle.

## Device check before release

Use a separate HTTPS PI WEB profile and a test device. Don't share a data directory or daemon with a running installation.

1. Install the candidate. Verify the settings action appears after restarting and that alerts are off until explicitly enabled.
2. On iOS, launch from the Home Screen, enable alerts and send a test. Confirm the device displays it rather than relying on the sender's acknowledgement.
3. Start a long run, lock the screen and check the completion alert. With the app closed, trigger an input request and a model error. Check that tapping each alert opens the correct session, including after reauthentication.
4. Verify that viewing a session mutes its own alerts but not another session's. Confirm no alert for an aborted run and no duplicate on a retry.
5. Upgrade without clearing data. Check that the original subscription still works and names stay off. Enable **Show session name** on only one device, verify the title and unnamed fallback, then switch it off. Disable it and check that a later run sends no alert. Test reset only with disposable data.

## Publish a stable version

1. Update the version in both manifests and land the reviewed commit on `main`.
2. Under **Actions → Publish to npm → Run workflow**, choose `main` and enter the exact version without a `v`. Alternatively: `gh workflow run publish.yml --ref main -f version=0.2.0` (substitute the new version). Pushes, pull requests and tags don't trigger publication.
3. Confirm the run succeeded, verify the npm version and provenance, and tag the run's exact commit for the GitHub release. The run's `npm-package` artifact contains the tested archive.

The workflow runs the checks matrix before giving a separate, dependency-free publish job OIDC permission. The GitHub environment `npm` must allow only the `main` branch. The npm trusted publisher must match `ryok90/pi-web-push`, `publish.yml` and the `npm` environment with direct publishing enabled. Don't add an npm token to GitHub.

For bug reports, include the Pi, PI WEB, browser and OS versions, the trigger and the result. Don't include session IDs, personal URLs, push endpoints, keys or unredacted logs.
