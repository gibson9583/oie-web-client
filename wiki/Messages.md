# Messages

The Messages screen searches channel message history and opens connector-level
content. Message bodies can contain PHI, credentials, or other sensitive data;
use the minimum access required by your role.

![Message search and detail](https://raw.githubusercontent.com/wiki/gibson9583/oie-web-client/images/messages.png)

## Search

1. Choose a channel.
2. Add start/end dates, status, text, regex, connector, and advanced metadata
   criteria as needed.
3. Choose a page size and run Search.
4. Expand a message to see source and destination connector rows.

In **Advanced Search**, each content or metadata search condition has its
own fields. To remove one, Tab from its last field to **Delete** in the
highlighted row and press **Enter**. Choose **OK** to keep your changes,
then run **Search** to apply them.

Explicit PHI-oriented searches and message access can be audited by the engine.
Use narrow criteria to reduce both result size and exposure.

## Inspect consecutive messages with the keyboard

1. Open **Messages** from the channel, choose **Source** alone in the
   connector filter and run **Search**. You can press **Ctrl+Enter** or
   **⌘Enter** in the filters.
2. Tab into the results or use **Focus results** in the command palette.
   Press **Enter** to inspect the focused row. **Down** and **Up** now
   select and display one record at a time while focus stays in the list.
3. To include destinations, change the connector filter and search again.
   Use **Right** to expand a source and **Down** to inspect the displayed
   destinations in order. **Left** returns to the parent or collapses it.
4. Check the message and connector shown in the detail pane. If loading
   fails, press **Enter** on that row to retry. If only the attachment list
   failed, Enter reloads just that list. Use **Focus details** or
   Tab to reach the content tabs, mappings and attachments. From a detail
   control outside a text field, **Escape** returns to the result row
   after any open menu or dialog is dismissed.
5. Use the in-app return action to go back to the originating list.
   Verify the selected channel before choosing an editor or task.

## Detail pane

Select a source or destination row to load its content tabs. Depending on the
connector and engine data, tabs can include Raw, Processed Raw, Transformed,
Encoded, Sent, Response, Mappings, Errors, and Attachments. **Copy** uses the
currently visible content.

When a message came from another channel, the detail header shows its source
trail, oldest first, for example `Lab Intake #199 › Router #71478 › Results #722855`. The
last name is the current channel. Select a link to open that message. **Back**
returns to the current message. A channel you cannot see shows the start of its
ID. Mapping IDs remain plain values; double-click a value to view its full contents.

Message Trees appear when native engine endpoints or Web Support provide exact
serialization. Text formatting is client-side and can be controlled in
Administrator preferences.

## Attachment viewers

Open the **Attachments** tab or choose **View Attachment** from a message's
context menu. If the MIME type is wrong or too generic, use **Open with** to
choose an installed viewer such as Text, Image, or PDF. Choose **Automatic**
to return to MIME detection. The choice applies only to the current view and
leaves the stored attachment unchanged.

When a viewer matches, check **Always choose viewer automatically from MIME type**
to hide the chooser on future matches. The web client saves this preference
immediately for your account and engine in this browser. Your current viewer
stays open. Choose **Open with…** to override a match or clear the checkbox.
If no viewer matches, the chooser stays visible.

Whether **Text Viewer** opens automatically or you select it, use **Decode
Base64 Data** to switch between stored Base64 and decoded text. The viewer
checks this box by default only when decoding produces readable UTF-8.
This keeps ordinary words like `test` readable even though they also happen
to be valid Base64 for binary data.

The automatic DICOM viewer reassembles the whole message. To inspect an
individual file in a group, select another viewer under **Open with**.
The **Attachment** menu then appears so you can choose the file.

## Message tasks

- **Send Message** submits a new message to the selected channel.
- **Import Messages** imports XML files, folders, ZIP, TAR, TAR/GZip, or TAR/BZip2
  archives from your computer, or a file/folder/archive path on the server.
  **Include Sub-folders** controls recursion. Imported messages receive new IDs
  and are stored without processing through the channel.
- **Export Results** exports browser or server-side results and records audit
  events around sensitive exports.
- **Reprocess Message/Results** runs existing message data through the channel.
- **Remove Message/Results/All** permanently removes stored message data.
- **Select for Compare** and **Compare to Selection** compare related content.

## Partial and unknown outcomes

Bulk import/reprocess/removal can complete a prefix before a later item fails.
The UI retains recovery state when it cannot prove whether the current request
committed. Follow the offered Reconcile, Verified Committed, Skip, or Verified
Not Committed path; do not restart the whole file or repeat a destructive query
without verifying the engine first.

Exports and downloaded files are outside the application after creation. Store
them according to your organization’s PHI and retention policies.

