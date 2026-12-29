# Interface Tour

The authenticated shell has five persistent regions:

1. **Navigation rail** — Monitor, Design, Manage, and Other sections.
2. **Title bar** — current screen, environment identity, timezone, theme, and
   account menu.
3. **Task pane** — actions for the current view or selection.
4. **Main workspace** — the active list, form, editor, or detail view.
5. **Status bar** — engine connection, authenticated user, and local time.

The navigation and task panes can be collapsed. **Customize** changes visible
navigation items and ordering without changing authorization.

The account menu provides Change Password and session actions. The **Other**
section opens the engine REST API documentation, Keyboard Shortcuts, About,
the project homepage, and the issue-reporting link. About is the quickest way
to record the client version, commit, build date, deployment mode, and engine
version when reporting a problem.

## Command palette

Press **Ctrl+K** or **⌘K** to search registered views, channels, templates, and commands.

With an empty search, **Suggested** offers destinations related to your current content, above the separate **Recent** section. From a channel's messages, jump to its editor or linked code template libraries and templates. From an editor, jump to that channel's messages. Selections in Dashboard (including Cards), Channels, and Code Templates provide related destinations too. Template links select the exact library or template, and navigation keeps the usual unsaved-change prompts.

![Command palette](https://raw.githubusercontent.com/wiki/gibson9583/oie-web-client/images/command-palette.png)

Useful search prefixes:

- `/` limits results to views.
- `#` limits results to channels.
- `>` limits results to commands.

The palette uses the same registry and permission checks as the navigation
rail. Hiding **Keyboard Shortcuts** with **Customize** leaves the command
available in the palette.

## Selection-driven tasks

Most list screens show only safe, always-available tasks until you select a row.
Selection reveals actions such as Edit, Export, Enable, Deploy, or Delete. Right
clicking a row opens the same action family in a context menu.

## Using the keyboard

Use **Tab** and **Shift+Tab** to move between controls. At the start of the
page, **Skip to main content** moves past the navigation. If Safari skips
buttons or links on macOS, try **Option+Tab** or enable full keyboard
navigation in the browser. Compact windows have a navigation toggle.

Choose **Other → Keyboard Shortcuts** in the navigation rail or press **?**
outside a text field or editor. Each row pairs an action with its keys.
Clear **Use ? to open keyboard shortcuts** to turn off the single-key shortcut.
You can still open the dialog from the rail or search for **Keyboard Shortcuts**
in the command palette.

| To do this | Use |
| --- | --- |
| Jump between visible regions | **F6** or **Shift+F6**. If the browser takes F6, open the command palette and type **Focus** to find navigation, tasks, filters, results and details. |
| Open the palette | **Ctrl+K** or **⌘K** outside code editors, or use the account menu. |
| Run a Messages or Events search | **Ctrl+Enter** or **⌘Enter** in the filters, or the Search button. |
| Save changes in an editor | **Ctrl+S** or **⌘S** when the ordinary Save action is available. This keeps validation and confirmation steps. Use the separate controls for creating or deploying a channel. |
| Change tabs | Focus the tab strip and use **Left** or **Right**. Use **Tab** to enter the panel. |
| Resize adjacent panes | Tab to the divider. Use the arrows perpendicular to the divider, or **Home** and **End** for the limits. |
| Leave a menu, picker or dismissible dialog | **Escape** closes one layer. Use the choices in a required prompt. |

Browser and operating system shortcuts can take precedence. Use the visible
buttons, menu entries and ordinary Tab navigation when a key is unavailable.
Browser Back and Forward keep their usual meaning.

### Lists and trees

Tab into a list once. The focus outline shows where the next key will act.
The selection highlight shows which records the task pane will use. In
Dashboard and Channels, moving the outline leaves the selection alone.

- **Up** and **Down** move one visible row. **Home** and **End** go to the
  first and last rows. **Page Up** and **Page Down** move about one screen.
  Use the pager to load another page.
- **Right** opens a branch or enters its first child. **Left** closes it
  or returns to its parent.
- **Space** selects or toggles a row. In lists supporting multiple selection,
  **Shift+Up** and **Shift+Down** extend a range. Check the selection before
  using a batch command.
- **Enter** opens the row's normal editor or details, or selects the row.
  In Messages and Events it shows details for the focused record.
- **F2** enters controls inside a row. **Tab** moves through them and out of
  the list. **Escape** returns to the row.
- Use **Shift+Enter** to open row or column actions. **Shift+F10**, the
  **Menu** key and the actions button also open the menu.
  Use the arrows to move, **Right** and **Left** for submenus, and **Enter**
  to choose. Tab to a sortable heading to change the sort. Where the table
  supports it, use column actions to choose visible columns, move a column
  left or right, or adjust its width.

### Editing without dragging

- In **Customize** navigation, use **Alt+Up** or **Alt+Down** on an item
  or group. Items can cross group boundaries.
- In **Channels**, use the channel menu to move a channel to another group.
  In the editor, use **Move Dest. Up** and **Move Dest. Down**. For rules
  and transformer steps, use the move commands in the row menu.
- In a filter, transformer, alert or Data Pruner, choose the insertion field
  by moving the caret with an arrow key or typing. Check **Insert into** beside
  the reference or variable list. Tab through other fields without changing
  that destination. Press **Enter** on the variable or reference, or use
  **Insert Accessor** in a message tree. Check the value before saving.
- Code editors use Tab for indentation. To leave an editable code pane,
  press **Ctrl+M** (**Ctrl+Shift+M** on macOS), then **Tab** or
  **Shift+Tab**. Repeat the toggle to restore indentation. Read-only and
  comparison panes allow Tab directly. Dismiss suggestions before leaving.
- In the DICOM attachment viewer, use the toolbar and sliders for zoom,
  window and level. Use **Shift+Arrow** on the viewer to pan.

## Theme, fonts, density, and timezone

- Use the sun/moon title-bar button for the saved light/dark theme.
- Choose Server, Local, or UTC time from the title-bar timezone control.
- Set table density, UI font, and data font under **Settings → Administrator**.
- Review pending preference changes in the live preview before saving.

The data font applies to tables, message payloads, identifiers, and code-like
content; the UI font applies to navigation, labels, forms, and buttons.
