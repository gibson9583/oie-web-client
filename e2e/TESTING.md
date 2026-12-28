# Test guide

Use Node 22.23.4 to match CI. Run `npm ci` at the repository root.
Start with the smallest test that can reproduce the failure.

## Local checks

```sh
npm run test:fast
npm run test:fast -- tests/save.test.ts -t 'missing name'
npm run test:watch -- tests/components/rbac.test.ts
```

Vitest runs `tests/**/*.test.{ts,tsx}` directly from source.
It resolves framework imports to TypeScript and shares one copy of React.
The [framework test](../tests/framework.test.ts) checks these imports.
Use `// @vitest-environment jsdom` for DOM tests.
[Vitest](../vitest.config.mjs) disables Node Web Storage in its workers.
This lets jsdom supply `localStorage` and `sessionStorage` in both run and watch modes.

Use [`mountApp`](../tests/components/app.tsx) to start the app with a fresh
router, query client and plugin registry. The [engine mock](../tests/engine.ts)
uses the Playwright fixtures. It preserves `FormData` and rejects unexpected writes.
Check requests and payloads outside the fixture callbacks.
Resolve pending requests and remove test observers during cleanup.

Run the other checks separately. The HTTP tests require a production build.

```sh
npm test
npm run lint
npm run typecheck
npm run build -w web-administrator
npm run test:http
```

`npm test` prepares vendor assets and runs the core, server and Node tooling tests.
The [HTTP tests](../tools/packaged/http.test.mjs) start the built Node server.
In CI, the `artifacts` job verifies the release archive and unpacks it into a separate directory.
The tests use that copy so a file in the source tree cannot hide a missing asset.

## Coverage by test suite

| Suite | Tests | Files |
|---|---:|---:|
| Vitest | 1,368 | 126 |
| Playwright Chromium (`ui`) | 974 | 142 |
| Playwright Firefox (`firefox`) | 709 | 82 |
| Playwright WebKit (`webkit`) | 709 | 82 |

Chromium runs all mocked browser tests. Firefox and WebKit run the same
[subset of files](../playwright.config.ts). The three projects schedule
2,392 test runs. This count excludes retries and live engine tests.

## Find related tests

For 108 Playwright specs, the Vitest file uses the same base name.
Look for `e2e/<name>.spec.ts` and `tests/components/<name>.test.ts`.
For example, [iterator-substitutions.spec.ts](iterator-substitutions.spec.ts)
checks the Assign To Iterator dialog.
[iterator-substitutions.test.ts](../tests/components/iterator-substitutions.test.ts)
checks the saved expressions.

For these specs, also check the files in the last column.

| Playwright spec | Component tests | Additional Vitest checks |
|---|---|---|
| [channel-import-parity](channel-import-parity.spec.ts) | [Channel imports](../tests/components/channel-import-parity.test.ts) | [Group imports](../tests/components/channel-group-import.test.ts) |
| [channels-cache](channels-cache.spec.ts) | [Refresh and recovery](../tests/components/channels-cache.test.ts) | [XML reads and writes](../tests/models/channels-cache.test.ts) |
| [compare](compare.spec.ts) | [Message compare](../tests/components/messages-react.test.ts) | |
| [message-content](message-content.spec.ts) | [Display and resend](../tests/components/message-content.test.ts) | [XML parsing and decoding](../tests/models/message-content.test.ts) |

[Connector field state](../tests/components/connector-field-state.test.ts) and
[message destination order](../tests/components/message-destination-order.test.ts)
run only in Vitest.

The [Vitest connector tests](../tests/components/connector-roundtrip.test.ts) check that
saving a channel preserves each connector’s properties. For File Writer, they also
cover changing the file name and switching from FTP to WebDAV.
Playwright checks that you can [change the TCP Listener port](connector-roundtrip.spec.ts)
and [switch File Reader from FTP to local files](connector-save-valid.spec.ts).

| Other checks | Test files |
|---|---|
| Fixtures, save conflicts and task permissions | [mock](../tests/mock.test.ts), [save](../tests/save.test.ts), [task](../tests/task.test.ts) |
| Queued channel writes, editor scope and connector fields | [channel-queue](../tests/extract/channel-queue.test.ts), [completion-scope](../tests/extract/completion-scope.test.ts), [connector-fields](../tests/extract/connector-fields.test.tsx) |
| Search results and send requests | [message-search](../tests/extract/message-search.test.tsx), [send-message](../tests/extract/send-message.test.ts) |
| Channel cache lifetime, imports, tags and wizard retries | [channel-cache](../tests/models/channel-cache.test.ts), [channel-import](../tests/models/channel-import.test.ts), [channel-tags](../tests/models/channel-tags.test.ts), [wizard-recovery](../tests/models/wizard-recovery.test.ts) |
| Cache expiry, serialized expressions and log polling in Node | [channel-list-cache](../tools/channel-list-cache.test.mjs), [iterator-substitutions](../tools/iterator-substitutions.test.mjs), [server-log-session](../tools/server-log-session.test.mjs) |
| HTTP headers, cache rules, document nonces and fonts | [Packaged Node server](../tools/packaged/http.test.mjs) |

## Choose a test suite

Use Vitest for component behavior and direct calls to production modules.
Check request bodies and order. Test failed prerequisites, delayed replies,
session changes, partial writes and retries.

Use [Playwright](README.md) for these checks.

- Keyboard and input method editor (IME) input, focus and accessibility
- Drag and drop, layout, scrolling and Monaco
- Native clipboard access, downloads and browser cache behavior
- Single sign-on redirects, plugin import maps and browser-specific XML errors
- Visible save and recovery steps, cookie changes and page reloads

Use a [live engine](README.md#live-mode) to check server compatibility.

In [CI](../.github/workflows/ci.yml), `checks` runs `npm run test:fast`.
Each browser job uses the verified Node archive and Playwright's `--shard` option.
Chromium uses three shards with four workers each.
Firefox uses three shards and WebKit uses six. Both use two workers per shard.
