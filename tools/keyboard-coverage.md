# Keyboard navigation checklist

Baseline 3af677e. Reviewed VIEW_ROUTES, the command, nav and panel registries, and pointer, click, double click, hover, drag, drop, resize, context menu and key listeners in client and bundled plugin TypeScript and CSS. This is an implementation and test inventory. A row with a keyboard path is not a claim that every combination has an automated test.

| Surface and command path | Entry and exit | Initial gap | Regression coverage to check |
|---|---|---|---|
| Login, SSO, engine selector, welcome, expiry → submit / onLoginSuccess / onLogout | Tab, native submit, modal dismissal | Unassociated labels, repeated Enter | login, welcome, sso, operator journey |
| Shell, rail, account, palette → activate, router.navigate, registerCommands, withMovedItem / withMovedGroup | Tab, Ctrl/Cmd+K, Escape | Skip, regions, compact drawer, group order, help, editor chord ownership | command-palette*, nav-customize, journey |
| Dashboard and Channels → TreeTable, card handlers, moveChannelsToGroup, View Messages, editor handoff | Arrows, Space, Enter, tasks, return | Page keys, menu, nested actions, cards, scroll and focus | dashboard, channels-cache, list-scroll-memory, lists-keyboard |
| Messages with or without channel → search, selectMessage, showDetail, content, attachments, compare, Edit and Send | Filters, results, details, pager | Custom rows, destination traversal, stale detail, header and value actions | message-*, metadata-search, inspection-keyboard |
| Events → search/runSearch, EventDetail and export | Date controls, filter, DataTableHost, detail, pager | Selection on movement and count errors | events, inspection-keyboard |
| Channel edit, source, destinations, connector forms, dependencies and guided new/edit → Save Changes / finish(false) | Tabs, controls, return | Reorder, variable drag, validation and nested rows | channel-*, connector-*, wizard-*, editors-keyboard |
| Filter, transformer, response → rules, steps, iterator, references, Save Channel | Tree, editor, return | Drag accessors, context-only commands | step-*, iterator-*, message-trees, editors-keyboard |
| Code Templates and Global Scripts → library/template tree, scripts, saveAll / save | Tabs, Monaco, diff, dialog | Move, fullscreen and editor escape | code-template-*, global-scripts, monaco-*, editors-keyboard |
| Alerts, classic and guided new/edit → selection, editTask, enable/delete, save or finish(false) | Table, task pane, tabs, wizard | Batch target, alert channel state controls | alert-*, wizard-*, task-button-permissions |
| Users and Extensions → edit, password, role, connector/plugin selection, properties | Table, tasks, modal | Context action access, two lists | users, engine-plugins, rbac |
| Settings → Server, Administrator, Tags, Configuration Map, Database Tasks, Resources, plugin panels | Tabs, active tasks, forms, dialog | Context-only map commands, nested resource fields, active save | settings-*, datapruner-save, database-* |
| Shared DataTable, TreeTable, DOM tabs, Radix tabs, segmented controls, menus, prompts, compare and toasts | Tab, F2, arrows, Escape | Roving stops, columns, stale invokers, repeats, split handles | keyboard, dialog-actions, accessibility, journey |
| Dashboard plugins → Server Log showDetail, Global Maps showValue, Connection Status | Tab, select and inspect, close | Double click, live updates | server-log, dashboard |
| Attachment viewers → image, PDF, text and DICOM | Toolbar, canvas and modal | DICOM pointer pan, zoom, window and size | dicom-viewer, viewer-lifecycle |
| Data Pruner, Directory resource, HTTP auth, MLLP and transformer steps | Tab, fields, add/remove and insert | Archive drag, selected step rows | datapruner-*, tcp-*, step-* |
| Database, DICOM, document, file, HTTP, JavaScript, JMS, SMTP, TCP, VM, WS connector registrations and delimited, DICOM, EDI, HL7v2/v3, JSON, NCPDP, raw, XML types | Form controls through host React and plugin slots, Tab out | Connector value insertion and custom fields | connector-*, datatype-*, jms-*, http-* |
| External plugin slots | Existing host controls and Tab, plugin retains its own key handlers | Extension-specific trapping cannot be assumed | settings-plugin-lifecycle, plugin integration |

Swing references in the engine checkout include MessageBrowser.valueChanged, EventBrowser selection listeners, DashboardPanel, ChannelPanel and ChannelSetup. Consecutive inspection follows the Swing selection model. Row Enter never initiates a send, deployment, deletion or database task. Browser editing and navigation shortcuts stay native.

## Behavior matrix

| Condition | Expected result |
|---|---|
| Unavailable permission, hidden command, no eligible selection, busy editor, new wizard | No shortcut write. The normal handler and permission checks apply. |
| Multiple selected rows, context menu, changing data | Arrows preserve batch. Explicit selection and menu actions retain their intended target or stop. |
| Sort, collapse, refresh, paging, deletion, empty results | Retain logical key, then parent or survivor, then empty state. Never transfer a selection implicitly. |
| Search errors, late success or failure, deep inspection | Current identity owns details. Count failure preserves usable rows. Explicit retry uses the current ID. |
| Repeat, cancellation, unsaved edits, failed or partial save | One accepted invocation, existing validation and prompts, explicit retry. |
| Modal above menu, removed opener, compact popover, editor suggestions | Innermost layer owns keys. Return to a surviving control. |
| Session change and browser-reserved key | Discard focus memory, keep native Tab and visible controls available. |

## Implementation review

The keyboard columns below describe the intended checks for this branch. The
mocked tests use real browser input. They can verify focus, permissions, control
state and captured requests. They cannot verify an assistive technology's speech,
native browser chrome or a particular deployed plugin.

| Screen | Implemented path | Automated evidence and remaining checks |
|---|---|---|
| Login and shell | Field labels and native validation, skip link, region cycle, palette destinations, titled help and preference, Customize menu and move keys, account and sign out | Operator and administration journeys. Existing login, SSO, welcome, navigation and session tests also run. Check OS-reserved keys with browser chrome. |
| Dashboard and Channels | One active row per collection, keyboard ranges separate from pointer modifiers, card and tree actions, explicit group move, column commands, restored scroll and focus | List journeys and mixed-input Dashboard cases cover polling, changed membership, 1,000 channels, cards, columns and batch targeting. Check touch targets on hardware. |
| Messages | Source ID zero and connector ID retained, inspection by movement, latest-response guard, retry, staged advanced criteria, content, mapping and comparison commands, removal guards | Operator, inspection and editor journeys cover the failed-connector path, source-only search, stale responses and explicit retries. Content and attachment regressions include pointer cases. Check payload-specific accessibility with representative formats. |
| Events | Search and date controls, inspection selection, details, paging, independent count errors | Compact inspection journey, Events and search feedback tests. |
| Channel and alert editors, wizards, filters, transformers | Safe Save registration, scoped actions, row controls and reorder menus, reference insertion, validation, cancel and return | Operator and editor journeys plus wizard, connector and save lifecycle regressions. Every connector and import format has not been replayed by keyboard. |
| Templates, scripts and compare | Library selection, script tabs, editor focus mode, suggestions, value insertion, comparison close and diff exit | Editor journeys and Monaco, template and global script regressions. Check OS key mappings and Monaco's internal split control manually. |
| Users, Alerts and Extensions | Separate focus and selection, role-gated activation, row actions, confirmation focus, labeled lists | Administration and restricted operator journeys plus role, plugin and authorization tests. |
| Settings and plugins | Tab guard, Configuration Map rows, save for the current task, resource and auth labels, Server Log, Global Maps, Connection Status, Data Pruner, attachment viewer and DICOM controls | Administration, editor and plugin tests. The extension boundary uses a test Settings panel. Third-party keyboard handling remains plugin-owned. |
| Shared controls | Native controls and tab strips, F2 and Escape, column menus, splitters, focus-visible and forced colors, top-layer checks, retry and pending guards | All keyboard suites, existing accessibility, menu, editing and pointer regressions. Screen readers, physical IMEs, zoom, high-contrast themes and mobile keyboards still need independent checks. |

### Regression decisions

- Keep the loading indicator distinct from the live selection count. Page refresh
  can finish with a nonempty selection.
- Restore a canceled automatic tab switch to the selected tab. Refocusing the
  rejected tab would start a second dirty prompt.
- A confirmed library membership write can outlive its editor. Its progress
  dialog admits destination lookup in the palette. Commands and background
  actions remain blocked. A confirmation above progress takes priority.
- Compare stage loads are tied to the selected record, connector and current
  comparison intent. A pending delete continues to use its captured IDs.
- Rerun affected pointer and accessibility suites after changing any selector,
  with the same command target, order and outcome assertions.

## Visual walkthrough

These screenshots show the Web Administrator in Chromium using the mocked
engine fixtures. For key sequences, see the [Interface Tour](../wiki/Interface-Tour.md#using-the-keyboard)
and [Messages](../wiki/Messages.md#inspect-consecutive-messages-with-the-keyboard).

### Login and navigation

- [Login with keyboard focus on the password field](../wiki/images/keyboard-navigation/login.png)
- [Skip to main content before the navigation rail](../wiki/images/keyboard-navigation/skip-navigation.png)
- [Keyboard Shortcuts under Other in the navigation rail](../wiki/images/keyboard-navigation/keyboard-help-nav.png)
- [Keyboard Shortcuts dialog with grouped actions and the question mark preference](../wiki/images/keyboard-navigation/keyboard-help.png)
- [Command palette destinations for the five visible regions](../wiki/images/keyboard-navigation/region-commands.png)
- [Move a navigation group using its actions menu](../wiki/images/keyboard-navigation/customize-navigation.png)

### Dashboard and Channels

- [Dark theme cards with separate focus and selection](../wiki/images/keyboard-navigation/dashboard-cards.png)
- [Keyboard focus on a Server Log entry in the Dashboard dock](../wiki/images/keyboard-navigation/dashboard-log.png)
- [Channels with two selected rows and focus on a third](../wiki/images/keyboard-navigation/channels-focus.png)
- [Channel actions with Move to Group highlighted](../wiki/images/keyboard-navigation/channels-actions.png)
- [Move to Group dialog showing the affected channels and destination](../wiki/images/keyboard-navigation/move-to-group.png)
- [Channels at 375 px with Row actions focused inside the Status cell](../wiki/images/keyboard-navigation/channels-phone.png)

### Messages and Events

- [Message 40 with its failed Archive connector focused and the matching detail open](../wiki/images/keyboard-navigation/messages.png)
- [Messages at 800 px with compact filters and a focused destination](../wiki/images/keyboard-navigation/messages-compact.png)
- [Send Message with keyboard focus on the Archive destination checkbox](../wiki/images/keyboard-navigation/send-message.png)
- [Compact Messages filters and date and time picker](../wiki/images/keyboard-navigation/message-filters.png)
- [Comparison prompt showing both message and connector identities](../wiki/images/keyboard-navigation/confirm-compare.png)
- [Read-only message comparison with Close focused](../wiki/images/keyboard-navigation/compare.png)
- [Selected event and its detail pane](../wiki/images/keyboard-navigation/events.png)
- [DICOM viewer with keyboard focus on the Window slider](../wiki/images/keyboard-navigation/dicom-window.png)

### Channel editing and scripting

- [Channel wizard on Dependencies with the previous step focused](../wiki/images/keyboard-navigation/channels-wizard.png)
- [Destinations list with focus on a connector](../wiki/images/keyboard-navigation/channel-destinations.png)
- [Destination menu with Move Dest. Up focused](../wiki/images/keyboard-navigation/channel-actions.png)
- [Transformer actions with Move Step Up focused](../wiki/images/keyboard-navigation/transformer-actions.png)
- [Expanded code view with a keyboard-selectable reference and editor exit instructions](../wiki/images/keyboard-navigation/transformer-reference.png)
- [Code Templates tree and row actions](../wiki/images/keyboard-navigation/templates.png)
- [Global Scripts editor with Monaco suggestions](../wiki/images/keyboard-navigation/script-suggestions.png)

### Administration

- [Users with focus on the nested row actions button](../wiki/images/keyboard-navigation/users-actions.png)
- [Alerts batch selection and actions](../wiki/images/keyboard-navigation/alerts-actions.png)
- [Alert wizard with a visited step focused](../wiki/images/keyboard-navigation/alerts-wizard.png)
- [Configuration Map row with Edit Value focused](../wiki/images/keyboard-navigation/settings-map-actions.png)
- [Extensions with keyboard selection on a plugin](../wiki/images/keyboard-navigation/extensions.png)
