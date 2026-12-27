# Field settings, history and review

## Editing a field

1. Choose **Schema** and configure a field, such as `product.price`. Enter the range, description and index setting. A corrected range clears its message as soon as both endpoints agree. A duplicate relationship field name works the same way.
2. Choose **Apply settings** to stay on the canvas or **Apply and edit field** to continue in **Fields**. Either action stages the settings together. In the inline editor, finish with **Done** to commit the field and its settings as one draft edit.
3. Hover over **Undo** or **Redo** to identify the change. The same description is available to assistive technology. Both editors support Ctrl or ⌘ with Z to undo and Shift with the same shortcut to redo. Text inputs retain native text editing.
4. Use Escape, Back or Cancel to leave a changed form. **Keep editing** preserves its values. **Discard changes** returns to the previous draft. Selecting another module does not change the target of a committed edit.

## What gets saved

A local design can keep up to 40 edits in memory. The history trims older entries above 32 MiB of serialized text while retaining the latest pair. A new edit after Undo clears Redo. Downloading **Save design** exports the current design without history.

When the page closes, a small local design may retain history in this tab. On reopening, the editor checks the draft slot, the project identity when present and the exact saved contents. Importing a design starts a new history even when the bytes match. A conflicting revision, unsupported history, private metadata or unavailable storage cannot replace the current draft. History across reload is optional and bounded to 512 KiB. Drafts containing literal defaults, secret or encrypted fields and large snapshots can have in-memory history only.

Opening a source folder starts separate, in-memory history. **Unapplied changes** means that the source still needs review. After a rejected review, **Keep editing** leaves the server message and reviewed revision visible in Fields and Schema. The message clears after a successful review of that task or a project reopen. Applying or reopening source establishes a new checkpoint. Editor undo cannot revert an applied database migration. For file recovery, see [source inspection and recovery](PLATFORM-SOURCE-INSPECTOR.md).

## Verification on 24 December 2026

The [field history regression](../tests/browser/field-history.cjs) passed nine cases in each of Chromium, Firefox and WebKit. Tests used local browser drafts for Go and Node.js and an isolated generated Node.js SQLite project. The server rejected an actual concurrent file edit. Restoring the exact authored bytes allowed the next source review. Cancelling the preview left the file unchanged. No database was contacted in this review.

| Criterion | Verdict | Observed result |
|---|---|---|
| F04.01–03 | Met | Applying 100–250, a description and Indexed to `product.price` formed one named edit. Undo and redo restored the complete field and CLI preview across editors, a different selection and reload. Editing after Undo removed the former future. The same content in another slot or an explicit import inherited no history. |
| F05.01–03 | Met | The actual Add relationship form rejected `sku` and `name`, then cleared the error on `categoryId` before submission. Correcting 100–25 to 100–250 cleared the range error. Keyboard focus and the error's accessible association followed the invalid control. An unrelated length correction retained the failed source review. |
| B1 | Met | Light and dark field panels and the compact prior-review notice used the shared outlines. |
| B2 | Not verified | These checks use the existing pickers without exercising the entire open-list matrix. |
| B3 | Met | Switching Fields and Schema created a Back destination and retained the selected module and displayed values. |
| B4 | Met | At 320 CSS pixels with 200% text the combined action stayed reachable and the dialog had no horizontal overflow. |
| B5 | Met | The settings dialog identified the selected field and kept the description on its own row. The prior revision appeared alongside the unresolved review. |
| W1 | Met | At 768 and 1440 CSS pixels Back preserved the original view, cursor and selection until explicit discard. |
| W2 | Met | The alternative draft, untouched selection and same-name project remained independent. |
| W3 | Met | Escape preserved 280 on Keep editing and restored 250 on Discard. |
| W4 | Not applicable | The import case checks the history boundary. No file transfer changed. |
| W5 | Met | A stale revision was rejected and the draft remained editable. Successful review and cancellation left source unchanged. |
| W6 | Not applicable | The history control makes no remote write. |
| W7 | Not applicable | Edit history applies to a single design, without bulk selection. |
| W8 | Not applicable | No report export runs from history. |

Run `node --test --test-concurrency=1 tests/browser/field-history.cjs` from the repository root with the local GUI test dependencies. Repeat with `KIMEPOP_GUI_ENGINE=webkit` and `KIMEPOP_GUI_ENGINE=firefox` and the matching private browser installations. Screenshots and sanitized logs are in `completion/platform/integrations/field-final-*` and `fieldFinal1.txt`. The broader editing and connection profile matrix in S01 has independent checks.
