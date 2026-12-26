# Test workflow and coverage audit

Run commands at the npm workspace root with Node 22.23.4 and `npm ci`.
Use the cheapest layer that can reproduce the failure. Keep user-visible
browser behavior in the mocked suite and server compatibility in the owned
OIE contracts.

## Local feedback

```sh
npm run test:fast
npm run test:fast -- tests/save.test.ts -t 'missing name'
npm run test:watch -- tests/components/rbac.test.ts
npm test
npm run lint
npm run typecheck
npm run build -w web-administrator
npm run test:http
```

Only files matching `tests/**/*.test.{ts,tsx}` enter Vitest. It starts in Node.
Add `// @vitest-environment jsdom` for browser APIs. React Testing Library
mounts real views. [The shell harness](../tests/components/app.tsx) loads a
fresh module graph, router, query client and plugin registry for each boot.
[Fixture transport](../tests/engine.ts) reuses the Playwright engine router,
preserves FormData and rejects unexpected writes even when a view catches
the exception. Assert calls and payloads outside fixture callbacks. Release
held promises and clear any test-owned controllers or observers on teardown.

[Vitest resolution](../vitest.config.mjs) prefers TS/TSX over generated JS,
maps the three public framework packages and absolute module URLs, and
deduplicates React. [The identity check](../tests/framework.test.ts) exercises
the API, authorization, store and connector React bridge across import styles.
Vitest requires no production build. `npm test` still prepares vendor assets
and runs the 39 core and nine server scripts, then the Node tooling suite.
The [HTTP checks](../tools/packaged/http.test.mjs) start a real Node child
after build. CI verifies and unpacks the release archive in a separate directory
so missing packaged files cannot be supplied by the source checkout.

For test-only browser edits, reuse the current build and follow the
[Playwright instructions](README.md). On the OIE Mac every Playwright launch,
including discovery, requires the workspace resource preflight and independent
watchdog. Use one worker, Chromium first and other engines in sequence.
Never overlap these with builds or other suites. Do not restart after a
resource stop. CI publishes the discovery manifests for review without a
local browser run.

## Reproduce the counts

```sh
npm run test:baseline
npm run test:manifest -- --shards
```

The first command checks out no branch. It reads the pinned Git archive into
a temporary directory, lists each project with the original configuration,
and verifies each full title against the immutable baseline. It needs the
base Git object and the locked Playwright 1.64.1 installation. Alternatively
`npm run test:baseline -- /path/to/unfiltered-report.json` verifies an existing
JSON discovery report. Neither command updates the fixed budget.

The second command lists both modes plus each actual CI shard separately,
then compares sorted file and full-title identities. The unsharded Chromium
project is deliberately unfiltered. Missing cases, extra cases, accidental
title collisions, repeated jobs and incomplete partitions fail the audit.
Omit `--shards` for unsharded discovery and the in-memory partition check.
See `release-artifacts/browser-plan/` for before/after lists, matrices,
individual shard lists and totals. The CI artifact is named `browser-plan`.
To verify replacements from executed results, run the following in order.

```sh
npm test
npm run test:fast:ci
node tools/browser-audit.mjs fast
# After building the Node runtime
npm run test:http
node tools/browser-audit.mjs http
```

A receipt must identify the passing file and test title. The checks reject
missing and skipped replacements. Each CI browser job compares its final JSON
report with its exact assignment, accepts passing retries and keeps the
original trace. The two intentional Firefox/WebKit CPU-throttling skips
remain scheduled and counted. No other skip is accepted. Retries, wiki
screenshots and the separate live projects are excluded from these counts.

| Schedule | Chromium | Firefox | WebKit | Total | Reduction from base |
|---|---:|---:|---:|---:|---:|
| Main `3af677ec7c262e44b56108674a942d73c5d1bfb0` | 2,364 | 1,636 | 1,636 | 5,636 | — |
| Ordinary PR | 2,115 | 557 | 557 | 3,229 | 2,407 / 5,636 = 42.707594% |
| Full | 2,115 | 1,469 | 1,469 | 5,053 | 583 / 5,636 = 10.344216% |

The maximum is `min(3324, floor(5636 × 58 / 100)) = 3268`. The ordinary
matrix has 39 executions of headroom. The [historical main run](https://github.com/gibson9583/oie-web-client/actions/runs/51425659940)
used 176m 21s of aggregate mocked browser runner time. Elapsed time was
16m 07s. These counts predict neither metric for the new workflow. Measure
both across comparable completed runs, including setup and retries, before
drawing timing conclusions.

## Reconciliation and maintenance

The review CSV came from [the keyboard branch run](https://github.com/gibson9583/oie-web-client/actions/runs/51659713123)
at `b301b574`, with 2,398 Chromium, 1,667 Firefox and 1,667 WebKit cases.
All 2,398 inventory rows matched that report by file and expanded title.
Of those, 2,363 match main. The [35 branch-only titles](catalog/inventory-only.jsonl)
include 30 keyboard journeys across five new files, two Dashboard cases,
one IME case and two halves of one Clone validation case. Main retains its
combined Clone case. This explains 99 branch-only executions against three
main-only executions. No keyboard branch changes were applied. Both the
single-Escape Set Data Types case and the Channel Writer catalog retry pass
on this main base. This dialog has no inline handler returning focus to the
row. Check that first Escape and the second Escape that closes the dialog
when the keyboard work lands. The Channel Writer check scopes the status,
stored ID and Refresh button to the channel picker and checks recovery.

* [Baseline](catalog/baseline.jsonl) records each original file, title path,
  line, proposal, planning group and attempt milliseconds in Chromium,
  Firefox, WebKit order. A single number means Chromium only. Weights come
  from the reviewed run. The combined Clone uses the sum of the split
  measurements. The baseline digest is fixed in [the scheduler](../tools/browser-catalog.mjs).
* [Migrations](catalog/migrations.jsonl) records the original case, exact
  replacement file and title, retained browser case and rationale. All 249
  proposals apply. There are 20 merges, 13 Pilot, 5 HTTP, 48 Models, 78 of
  80 Extract and all 83 Component moves. Two Extract cookie-replacement
  journeys stay in browsers because changing the engine or account forces a
  real reload. Two ordinary plugin registration failures moved instead.
  Total moves are 207 Vitest, 17 Node tooling and 5 post-build HTTP.
* [Ordinary selection](catalog/ordinary.jsonl) explicitly adds 249 cases
  to the 308 retained Native cases per additional browser. The 249 comprise
  239 risk-selected cases and ten formerly Chromium-only accessibility and
  layout cases. That expansion adds 20 executions to both modes. Full mode
  retains every existing additional-engine requirement after the 603
  migrated or merged executions. Exact paths prevent `export.spec.ts`
  from implicitly matching `editor-export.spec.ts`. The latter retains a
  successful browser export from every entry point and representative
  failure and logout checks.
* For a new case, add an object to [additions](catalog/additions.json) with
  `file` including `e2e/`, `path` as an array of describe titles and the leaf
  title, `group`, `ms` and a reviewable `reason`. Use one entry per generated
  variant. Use `Native set` for required all-engine journeys, `Select by risk`
  for full cross-engine coverage with explicit ordinary representatives, or
  `Chromium only` for Chromium-specific coverage. Supply three weights for
  cross-engine cases and one otherwise. Use an estimate from a similar
  journey until a report is available. Add exact file/path pairs for the
  ordinary representatives. Run discovery again. Never edit the baseline
  to accommodate growth.

Risk selection covers keyboard and focus behavior, native typing, menus,
drag and drop, narrow layouts, scrolling, assistive semantics, clipboard
and downloads, Monaco and fallback controls, browser XML parsing, cache and
worker recovery, SSO redirects, dynamic imports, save locking and interrupted
writes. Include both healthy and failing paths. Review the ordinary set when
adding a new control or failure mode. Treat an IME or keyboard journey as
native when it lands. The current base contains no unmerged IME suite.

## Execution and publication

[The policy](../tools/browser-policy.mjs) checks both parents of the PR
merge and compares the complete tree against its base with rename detection
off. This covers the old and new names without a paginated changed-files
API. Ordinary view, connector, model and plugin changes qualify on either
PR origin. Shared browser infrastructure, build inputs, authentication,
shell, server, workflow and shared runtime changes use full mode. Missing
history, ambiguous inputs and unknown contexts default to full. This
redesign changes CI and shared infrastructure, so its own PR will run full.

One generated include matrix schedules the mocked tests. The scheduler
sorts cases by measured duration descending, then assigns each to the
lightest shard with stable ties. The ordinary split is 7 Chromium, 2 Firefox
and 4 WebKit jobs. Full uses 5, 4 and 7. CI keeps four workers per Chromium
job and two on each other engine. Each job downloads the same verified
Node runtime. Discovery lists cases without executing a second suite.

No automatic PR event can publish an image. To request a preview, a
maintainer runs **CI** from **main** with the open same-repository PR number
and its exact reviewed head SHA. The trusted workflow validates the head
before checkout and runs full checks at that SHA. It rechecks the open PR,
repository and head before Docker login and again after both temporary
uploads, immediately before publishing `pr-N`. A stale SHA, fork, missing
artifact, wrong architecture, failed digest or incomplete prerequisite blocks
promotion. A failed final check can leave temporary validation tags.
Preview publication and cleanup on close share a per-PR concurrency group
so they run one at a time. A push after the final check still needs a new
preview request.

Main pushes and version tags use the same full gate. Pinned live OIE 4.6.0
Node and WAR contracts with and without Web Support, companion API tests,
0.9.0 upgrade and rollback, and both Docker architectures remain required.
Only the promotion job receives Docker credentials. It verifies both tested
archives before pushing, with no image rebuild. A tag release additionally
requires successful promotion and rechecks the original release receipt,
version, commit and hashes. See [workflow gate tests](../tools/browser-policy.test.mjs)
and [the release guide](../README.md#releasing).

## Behavior matrix

Each replacement has its own reported test title. A retained browser case
can support several replacements when they exercise the same interaction.

| Family | Fast checks and negative controls | Retained browser behavior |
|---|---|---|
| Fixture and task pilot | Assert fixture wire shapes. Dispatch clicks before and after enablement and permission revocation. Check the callback receiver and exact invocation count. | Real click on the tagged button's nested SVG |
| Invalid metadata | Missing or unreadable original columns block PUT. Session loss cancels confirmation. After an explicit refusal, a changed summary prevents an override using an obsolete warning. | Save, confirmation and conflict dialogs |
| Packaged HTTP | Verify denied and accepted cache requests, no cookie reset, fresh document nonces, hidden upstream URLs, production CSS and same-origin font responses. | Cache migration, script loading, font rendering and Monaco |
| Connector forms | Edit each migrated field through the real panel, compare the complete property object and preserve Java decimal text. | All 20 mounted round-trips check enabled metadata, the concrete class and the entire PUT for null scheme properties. Both File inputs explicitly include null. Keep immediate FTP switches and representative field edits. |
| Completion and queued writes | Dispose editors in different orders, invalidate superseded scopes and delay Disable before, during and after save. Check stage order and exact writes after refusal, failure or loss of a response. | Monaco focus, overlapping saves, list selection and deployment |
| Search and Send | Settle superseded requests before the latest result and verify pending feedback. Reject ten invalid destination responses, forbid fallback reads and sends, then check the XML retry and selected destinations. | Late completion after replacement, paging, narrow layouts and actual message submission |
| Authorization | Exercise direct routes with denied tasks, spy on lazy loaders and protected reads, then revoke while the Users module loads. An allowed route must read once. Provider startup failures stay cached. Ordinary registration failures still permit Dashboard. | Module downloads, import maps, partial provider installation and visible navigation |
| Export | Open each real handler. Fail file creation and check the error, or log out during the picker and verify zero subsequent reads or file creation. | Successful exports, native downloads, picker failure, cancellation and logout |
| Settings and account | Hold settings writes across logout and compare with a current-session failure. Fail profiles after accepted passwords. Check write order and values across policy rejection, lost responses, history checks and retries. | Preference and task controls, recovery after partial saves and real account menus |
| First login | Inject 401 and 421 during prerequisites and writes. Resolve pending requests after expiry. Check the exact write prefix and absence of a stale shell. | Account and engine replacement through cookies, reload and retry |

### Model and wizard checks

The 52 replacements here cover 48 Models and the four wizard recovery Extract proposals. The protocol references below are from the pinned OIE v4.6.0 tree (commit `cd1110e3`). They describe contract checks against source. The fast tests use synthetic failures and do not claim to have reproduced a bad server response on a live engine.

| Family | Production checks and negative controls | Retained browser behavior |
|---|---|---|
| Server Log (8) | Drive the five-second poll with deferred replies. Assert cursor sequence and complete ordered rows after an empty clone, eviction, advancing or failed history, Clear and Reset. DefaultServerLogController.java lines 21–59 bounds history at 100 and filters strictly greater IDs. Swing ServerLogClient.java lines 42–104 clears locally and retains received history. | Restart, Reset, remount, toolbar and actual rendered row order |
| Channels cache (2) | Mounted view owns one disabled observer. Refresh replaces row contents without automatic reads. Return cancels old expiry. Departure starts a new five-minute deadline. The lifetime is a web-only navigation contract. | Delayed revalidation, inactive expiry, selection and logout |
| Iterator (7) | Relocate through production Mapper and Builder paths, serialize children and reload before detach. Check literal selectors, prefix boundaries and ordered substitutions. Swing IteratorUtil.java lines 67–100 iterates configured prefixes. The web client's existing safeguards for unrelated prefixes and fixed repetitions remain. | Real picker, assignment, reorder, save and detach |
| Tags (15) | Both persistence paths keep drafts and issue zero writes on unreadable XML, one PUT on retry and no extra write when unchanged. Check exact Java strings, missing names, duplicate IDs and foreign-channel XML. ChannelServlet.java lines 136–149 and 309–315 returns assigned tags with an authorized channel. Global tags additionally require TAGS_VIEW. DefaultChannelController.java lines 466–502 compares IDs or names. | Native malformed XML, denied reads, visible errors and tag membership |
| Import (12) | On overwrite, Swing passes a null edit time from ChannelPanel.java line 1599 through Frame.java line 1755. Client.java (lines 1116–1133) sends the current client time as `startEdit`. The web client omits `startEdit` for both XML and JSON imports, so the engine uses server time (ChannelServlet.java lines 261–273). DefaultChannelController.java lines 399–403 can return false. Check exact PUT bodies, absence of startEdit under skewed clocks, fresh saver lookup, automatic same-user retry or explicit consent per Frame.java lines 1754–1769. Cancellation, session replacement, failed lookup, rejected retry and transport errors cannot trigger extra writes. | XML and JSON files, overwrite prompt, cancellation, lookup and retry errors |
| Wizard (8) | Double-submit, lose a committed create response and resume only after a matching read. Reject the same ID with description 1 instead of 1.0. Assert four multipart parts, stage order, dirty state and no duplicate confirmed writes. CodeTemplateServletInterface.java lines 203–236 defines the multipart fields. DefaultCodeTemplateController.java lines 623–639 can return librariesSuccess=false. DefaultConfigurationController.java lines 1145–1153 can decline a graph write without throwing. Verify by readback before deploy. | Real multipart, cleared columns, save and retry at each stage, logout during readback |
