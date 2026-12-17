# Channels

The Channels screen is the design inventory for channels and channel groups.

![Channels inventory](https://raw.githubusercontent.com/wiki/gibson9583/oie-web-client/images/channels.png)

## What the list shows

- Channel name, group, enabled state, revision, and deployment information.
- Channel and group selection with a task pane and matching context menus.
- A bottom filter for quickly narrowing large inventories.

## Create a channel

Choose **New Channel**, then select:

- **Wizard** for a guided Basics → Dependencies → Channel Options → Source →
  Destinations → Scripts → Review flow.
- **Classic editor** for the full tabbed editor immediately.

The default can be changed under **Settings → Administrator** while retaining
the chooser when “Ask each time” is selected.

## Clone a channel

Select a channel and choose **Clone Channel**. Enter a unique name to open the
copy in the classic editor. Review the endpoints, tags, and enabled state before
choosing **Save Changes**. Cancelling the name prompt or leaving the editor
with **Don't Save** creates no channel.

## Organize channels

- Create, rename, and delete channel groups.
- Assign or drag channels between groups.
- Use tags for cross-group operational classification.

Group changes replace a shared server-side set. Refresh before editing and
resolve any conflict warning instead of overwriting another administrator’s
newer group changes.

## Import and export

Channel import accepts exported XML and prompts when names or IDs collide. The
workflow can also bring code-template libraries, dependencies, and group
membership when present. Bundled libraries use the same overwrite, copy, and
rename choices as standalone library imports. Group name conflicts offer overwrite
or create-new; a reused group ID with a different name receives a fresh ID.

A group import may save libraries and channels before its group record. Cancelling
a later decision keeps completed writes; the result reports partial completion.

After a partial or network-ambiguous import, reconcile the server inventory
before retrying. Re-importing an ID-less or partially committed package can
otherwise create duplicates.

Export preserves the engine model, including unknown extension fields. Store
exports securely because channel definitions can contain endpoints, scripts,
credentials, and operational metadata.

## Deploy and redeploy

Select one or more channels and choose Deploy/Redeploy. Deployment may involve
dependencies, so inspect the target list and resulting status. A timeout does
not prove that the engine rejected the operation; refresh and verify state
before retrying.

See [Channel Editors](https://github.com/gibson9583/oie-web-client/wiki/Channel-Editors) for design details.

