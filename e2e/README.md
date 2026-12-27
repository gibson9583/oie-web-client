# End-to-end tests

Use Playwright for browser behavior. See the [test guide](TESTING.md)
for Vitest, Node and HTTP checks.

By default, Playwright runs the app and the Node server with a mock engine.
The browser intercepts `/api/*` requests. You need no engine or credentials.

- `ui` runs every mocked test in Chromium.
- `firefox` and `webkit` run every case in the files that match
  [`CROSS_BROWSER`](../playwright.config.ts). These include accessibility,
  layout, sign-in, downloads, Monaco, saves and plugin recovery.
- `live` and `live-webkit` use a real engine. Set `E2E_LIVE=1` to enable them.

## Run

Install the browsers with `npx playwright install chromium firefox webkit`.
Follow the workspace resource checks and watchdog rules for discovery and test runs.
Use one worker locally. Start with Chromium. Run one project at a time.
Wait for builds and other test suites to finish.

```bash
npm run e2e -- --project=ui --workers=1 e2e/login.spec.ts
# After a production build, for test-only edits
npx playwright test --project=ui --workers=1 e2e/login.spec.ts
npx playwright test --project=firefox --workers=1 e2e/login.spec.ts
npx playwright test --project=webkit --workers=1 e2e/login.spec.ts
```

Use `npx playwright test --list --project=ui --workers=1` to list cases
without starting a browser. Change the project name to check another browser.

Each worker starts its own server on a free port with a [fixed configuration](base.ts).
It ignores your `config.json` and does not contact your engine.
Import `test` from `./base.js` to route `page.goto('/…')` to this server.

Check Safari separately before a release.
On macOS, the step-control test uses Safari's
[Option-Tab keyboard navigation](https://support.apple.com/en-ae/guide/safari/cpsh003/mac).
SSO tests use a local identity provider with real HTTP redirects and mock engine endpoints.
Multipart tests inspect `FormData` because WebKit omits blob contents from intercepted requests.
Live tests check multipart delivery.

### Live mode

Start OIE and the web administrator. Set the expected version for the deployed client.
The examples use the version from this checkout.

```bash
export E2E_EXPECT_CLIENT_VERSION="$(node -p 'require("./package.json").version')"

# web admin already running on :3030, proxying to your engine
E2E_USER=admin E2E_PASS=admin npm run e2e:live -- --workers=1

# Docker/Node on another local port
E2E_BASE_URL=http://localhost:3031 E2E_USER=admin E2E_PASS=admin npm run e2e:live -- --workers=1

# WAR mounted in the local OIE servlet container (self-signed TLS is accepted)
E2E_BASE_URL=https://localhost:8443/oie-webadmin E2E_EXPECT_DEPLOYMENT=war \
  E2E_USER=admin E2E_PASS=admin npm run e2e:live -- --workers=1
```

The smoke test creates, reads and deletes an undeployed channel.
It expects OIE 4.6.0. Set `E2E_EXPECT_ENGINE_VERSION` to check another version.
Set `E2E_WEB_SUPPORT=0` if the deployment has no Web Support plugin.
The other live tests require the disposable engine or upgrade state from the contract runner.

## Layout

| File | Purpose |
|---|---|
| `playwright.config.ts` (repo root) | Mocked Chromium, Firefox and WebKit plus opt-in live Chromium and WebKit |
| `base.ts` | the `test` specs import: one server per worker, fixed config, per-worker `baseURL` |
| `server-harness.ts` | `startWebAdmin()` — boots a real web-administrator server on a free port |
| `sso.spec.ts` | the engine-hosted OIDC flow, mocked in the browser: provider, engine endpoints, and the ticket login |
| `fixtures.ts` | canned engine responses in the XStream wire shapes the client expects |
| `mock.ts` | `mockEngine(page, overrides)` route interceptor + `login()` helper |
| `*.spec.ts` | mocked workflow tests (login, dashboard + `cards` card view, channels, `channel-wizard`/`alert-wizard` guided builders, …) |
| `live.spec.ts` and `*.live.spec.ts` | Opt-in real-engine smoke, runtime, message removal and upgrade contracts |

## Adding tests / fixtures

`mockEngine` merges your overrides onto the happy-path defaults. Keys are
`"METHOD /path"` (no `/api`, optional exact query); `*` matches one path segment. Values:
a string (text/plain), an object/array (JSON), `{ __status, body }` for a
specific status, or an async/sync function `(req) => value` for stateful responses. Match
the **engine wire shape** (single root key, `{ key: [...] }` lists) so the
client's `unwrap`/`asList` parse it.

Unexpected POST/PUT/PATCH/DELETE requests fail the test and report their query
and body. Add a fixture for the actual contract, with request assertions where
the write is under test; do not add a blanket success wildcard. Query-specific
fixtures precede path-only defaults (parameter order is normalized). Returning
`false` is an engine refusal, not an empty successful response. Default channel,
library and identity fixtures target OIE 4.6.0; compatibility tests should opt
into an older engine explicitly. Read-only serialization POSTs default to 501
to exercise the viewer's raw-content fallback.
# Owned OIE 4.6.0 operational contracts

After building Node and WAR, run `python3 tools/engine-contract.py --archive
/path/to/oie_unix_4_6_0.tar.gz --out /path/to/new-evidence-directory` from the
repository root. The runner accepts only the pinned official distribution hash,
creates a fresh loopback engine and Derby database, and runs Node and WAR through
Chromium and WebKit. Add `--plugin /path/to/websupport-<version>.zip` for the
companion API cases. Install those Playwright browsers and Java 17 first; `--java`
can select the Java executable explicitly.

The operational test checks channel CRUD, multipart group/template/library writes,
stale library rejection, core graph GET/PUT retries and silent cycle rejection
with or without Web Support, filter/transformer execution, and exact destination selection.
It invokes the actual Java `Client.processMessage(channelId, RawMessage)` overload
used by Swing and compares normalized connector IDs, statuses and responses with
the web RawMessage request. It then adds a third destination while the web send
dialog is open and verifies that all selected still means all deployed destinations.
The response also proves source-map whitespace and embedded equals signs arrived. An anonymous browser must fail to read or delete the owned channel.
This is a Swing **client contract** comparison, not desktop UI automation.

The runner saves browser results and attachments, engine logs, final API observations,
input hashes and process/cleanup receipts. It stops only its own processes and removes
its isolated engine/database after observation and shutdown, including failed runs.
The pinned input archive is retained once; old cleaned installations are not reusable
runtime evidence. Never point cleanup at a development/reference engine.

For a 0.9.0 → candidate → 0.9.0 rehearsal, also pass `--baseline-war` with the
official v0.9.0 WAR and `--baseline-node` with a built archive from the clean
v0.9.0 tag (including its locked production dependencies). The runner validates
both identities, restarts its engine between phases, and verifies that external
Node configuration and a saved channel/transformer survive unchanged. Each phase
retains its own artifact identity, browser results and engine observations.

CI prepares those pinned inputs once with `tools/prepare-contract-inputs.sh`,
checks out the companion API at an explicit commit, and requires the live engine
matrix before publication. On Linux, `--docker-image` and
`--baseline-docker-image` run the same processing and upgrade contracts against
already-built images using host networking. Containers have a unique ownership
label and CID receipt; only those containers are stopped. An unconfirmed container
identity or failed cleanup prevents claiming a cleaned run. CI tests amd64 and
arm64 before saving and promoting the exact images.
