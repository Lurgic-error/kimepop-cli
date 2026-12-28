# Build an administration app

Use the companion CLI with the same single-service design used to generate a Go or Node.js service. The output is a standalone static app. Its register, form designer and record editor run without the Kimepop builder.

```sh
kimepop build-admin review.kimepop.json review-admin
```

In a checkout use `node bin/cli.js build-admin review.kimepop.json review-admin`. Choose a new directory. Serve its contents at a protected path such as `/admin/` on the same trusted HTTPS origin as that service’s `/api/v1/` routes. Serve JavaScript modules with a JavaScript MIME type. Keep the design file and the service project outside the static directory. Restrict embedding at the web server. The generator makes no hosting, grant, identity or database changes.

## Choose registers, fields and actions

Use a versioned JSON profile to build a narrower client. Omit `--profile` to keep the full supported interface. For example, a team that adjusts claim quantities can use the following `adjustments.json` file.

```json
{
  "version": 1,
  "registers": [
    {
      "name": "claims",
      "fields": ["title", "quantity"],
      "actions": ["list", "find", "query", "update", "batch"],
      "updateFields": ["quantity"]
    }
  ]
}
```

```sh
kimepop build-admin review.kimepop.json review-adjustments --profile adjustments.json
```

Choose register and field names from a default bundle’s `admin.json`. Register order sets navigation order and the initial register. Field order supplies the default layout. Each register needs at least one public field and the `list` action. The profile determines which fields enter the generated manifest. A layout can reorder them or hide a column. A copied layout with additional fields stops startup before sign-in.

| Action | Effect and dependencies |
| --- | --- |
| `list` | Show the register with paging and reload. |
| `query` | Filter, sort and group this page or all authorized pages up to 500 rows. |
| `design` | Open the form designer for the selected fields. |
| `find` | Open the latest record. The editor is read-only unless `update` is selected. |
| `create` | Add records. Include all required inputs. |
| `update` | Edit records through `find`. Optional `updateFields` narrows writes to the specified writable fields. Creation uses the separate `fields` list. |
| `batch` | Review and apply individual updates with the same field restrictions. Requires `update` and bulk support. |
| `listFiles` | Show attachment names and metadata. Requires `find` and managed file support. |
| `downloadFile`, `uploadFile` | Enable each transfer separately. Both require `listFiles`. Upload is a write even when record editing is disabled. |

The generator checks the profile before creating the output directory. Unknown, repeated, protected or unsupported selections fail generation. Keep the profile with the design outside the public bundle. Reapply it during upgrades. A reduced profile controls the interface only. The service still authorizes every request and may return other public fields to the authenticated browser. The client discards extra record fields before rendering. Enforce confidentiality and write restrictions in the service’s access and field policies.

## Review and edit

**Query scope** and **Match conditions** use inset buttons when space allows. At 480 CSS px or narrower, or earlier for long labels and narrow panels, choose the same value in a dropdown. Escape cancels a pending choice. Resizing preserves the query and results. See the Go and Node.js examples.

1. Connect with an application token. It stays in memory until sign-out or reload. Use **Register** to choose a module when there is more than one. The app obtains an authorized page of up to 25 records.
2. Choose **Add condition**, choose a field and comparison, then enter a value. **All** requires every condition. **Any** accepts a single matching condition. Choose **Sort by**, a direction and an optional integer **Total**. Choose **Group by** to see a record count and any selected total for each value. Choose [**This page** or **All pages**](QUERY-SCOPE.md). **Apply query** updates the results and summaries for that scope. On small screens the choices become dropdowns. The footer shows the service total before filtering. An explicit page or register change starts a new query.
3. Use **Open** on a specific record. The app fetches its latest version and verifies the returned ID. Edit permitted fields and choose **Save**. A patch includes changed, visible inputs and the original record version. **Reset** returns to the snapshot opened in this dialog. **Close** guards unsaved edits. **Add record** starts a separate blank form.
4. After a conflict, review the unsaved values before reopening the record. A rejected request leaves the form intact. If the response is lost, verify the actual change with the service owner before selecting **I verified the result**. A per-register pending marker in tab storage blocks new writes through reload. It holds no token, payload or record ID. The generic API has no common status-only lookup. Acknowledging the marker never repeats a request. Closing the tab removes that marker. The marker cannot protect another tab or device.

**Awaiting verification** also appears when an edit receipt refers to a different record or fails to confirm the next version. The editor keeps your local values and suspends Save. Batch controls stay hidden until you verify the outcome. See the local recovery checks.

### Edit a selected set

Choose **This page** for batch edits. When Find and Update are available and bulk actions are enabled, select rows on the visible page and choose **Edit selected**. Sorting preserves the selected IDs. Filtering a selected record out of the results clears the selection and announces it. Page changes and reloads also clear selection.

Choose one writable, unconditional field and a new value. **Review changes** reads each selected record and lists every ID, including exclusions. **Apply changes** repeats the checks before sending a separate versioned PATCH for each eligible record. Service authorization still applies to every write. Another editor can change a record between checks. A conflicting record stays unchanged by this batch. An uncertain response stops further writes. Close the dialog to see the individual outcomes under **Last batch**. The results last until dismissal, another completed batch, a register change, sign-out or reload. These edits carry no approval authority.

### Attach a file to a saved record

For a module with Find and `behavior.files` enabled, choose **Files** beside the record ID. Select one TXT, PDF, JPG or PNG file. Review its name, type and byte count. **Remove** clears the local selection. **Upload** sends the file to the record's private files endpoint. Each record accepts up to 20 files. The client allows 8 MiB per file and the service may apply a smaller limit. Files stay out of the layout, record form, and browser storage. Each successful upload changes the parent version.

The client compares the parent version again before it sends any file bytes. If the record still matches, the multipart request includes `X-Kimepop-Parent-Version` as a positive decimal integer. The service checks that version in the upload transaction. A later competing edit produces HTTP 409 and leaves the file unsaved. The dialog retains the local selection and disables Upload. Close Files, review the current record, reopen Files and select the file again if it still belongs there.

Upgrade the generated service first, then distribute the matching client. Older services can ignore the version header. Older clients can omit it. The browser’s initial version check alone cannot prevent a change during transfer.

The client compares the SHA-256 digest and byte count against the service receipt. **Download** checks the returned bytes before handing them to the browser. A known rejection retains the selection. After an unknown outcome, verify the file list with the service owner before enabling new writes. Closing the file dialog discards unsent selections after confirmation. The client has no delete or replacement command.

After upload, the refreshed list shows the record version, file type, byte count and upload time. Closing the dialog returns focus to **Files** for that record when it remains in the results.

## Design and reuse a form

Open **Design form** to rename fields, reorder them with **Up** and **Down**, choose register columns and assign reusable components. **Standard** follows the data type. **Full width** gives the field a complete row. **Paragraph** provides a full-row text area for strings or text. The editor, creation form and live preview use the same renderer.

For a claim with a boolean `verified` field and an optional string `evidence`, change the evidence label to **Review notes**, choose **Paragraph**, and choose **verified is true** in **Show input**. Try both values in the preview. A hidden answer stays in the open editor and is omitted from writes while hidden. Hiding an existing answer does not erase it from the service. Only optional fields can depend on a boolean or enum. Controllers remain visible. Column visibility affects the table only. Access control belongs to the service.

Choose **Start new step** beside a field after the first. Place the controlling field on the same or an earlier step. The preview keeps sample answers as you move fields. **Continue** validates each visible step. Empty steps are skipped. Use **Back** to change earlier answers and review every visible label and value before **Save**. Saving validates the whole visible form again.

Choose **Counted paragraph** to show a live character count. To add another reusable scalar control, use the [component registry](../templates/admin/components.mjs) in the generated app. Register a distinct name, the supported scalar types and a `render(label, initial, field)` function. Return a wrapper and its labelled HTML input or textarea as `{ wrapper, control }`. Set the initial value and use ordinary input events. The shared renderer supplies required, disabled and limit properties. Keep custom code under the same review as the client. It runs with application privileges. A layout can select only registered components and contains no executable code.

Choose **Apply layout** to change this session and clear the current page query. To distribute a layout, copy **Reusable layout for layout.json** into the bundle's `layout.json` and review it with the source. This output contains presentation settings for configured registers. It excludes sample input, tokens and records. Keep labels free of personal or private information. Test before publication. Unknown fields, duplicate labels, missing inputs, unsupported components and invalid conditions stop the layout from loading. Use `{}` to restore the generated defaults.

## Choose language, currency and time zone

Choose **English** or **Kiswahili** before connecting. Sign out to switch languages. The [catalogue](../templates/admin/messages.json) uses English phrases as keys and includes Kiswahili translations for administration, form design and query controls. To override a phrase, add its translation under the language key in the generated `messages.json`. Keep the placeholders in braces. The client rejects missing or renamed placeholders.

In **Design form**, enter a Kiswahili label beside each default field label. An empty translation falls back to the default. In `regional.json`, each language profile can also override register titles and enum display values. For example, a claims register with an enum called `kind` can use the following Kiswahili profile. Use the names and values in the generated `admin.json`. The service, page filters and grouping still use the original codes. Record text stays unchanged.

```json
{
  "locale": "sw-TZ",
  "timeZone": "Africa/Dar_es_Salaam",
  "titles": { "claims": "Madai" },
  "options": { "claims.kind": { "cash": "Taslimu", "card": "Kadi" } }
}
```

Edit the generated [regional settings](../templates/admin/regional.json) to set the default language, regional conventions and time zone. The English profiles are `en-US`, `en-GB` and `en-TZ`. The Kiswahili profile is `sw-TZ`. The defaults are US English in UTC and Kiswahili in Africa/Dar_es_Salaam. Date-only values keep their calendar day. Timestamp display includes a UTC offset. Enter timestamps with their offset, for example `2026-05-02T22:30:00Z`.

For a claim price recorded in Tanzanian shillings, set `"currencies": {"claims.price":"TZS"}` in `regional.json`. Use the register name and public integer, number or decimal field from `admin.json`. The three-letter code declares the existing unit. The client performs no currency conversion. Decimal strings retain every supplied fractional digit. The editor uses the original service format. Grouping and visual queries use the original values.

## Architecture, limits and rollback

The [generator](../commands/adminApp.js) reuses the design reader, service plan, public-column rules and route naming. It emits a limited manifest and [static client](../templates/admin/). Integrating through the service API preserves the existing record, tenant, permission and concurrency checks. A schema-enabled action can still return a denial for a particular principal. This client has no privileged account and cannot grant access.

Supported inputs are ordinary public strings, text, email, phone, URL, integers, numbers, decimal strings, percentages, date-only strings, timestamps, booleans and enums. Unsupported required inputs block creation. Nested and IAM modules, protected fields, complex inputs, domain-defined field conditions, clearing previously saved values, deletion, bulk decisions and assignment administration are outside this client. Design one service at a time. The client requires manual token entry and trusted same-origin hosting.

For an upgrade, build a second bundle, review the new `admin.json`, and copy compatible authored layout, component registrations, catalogue, regional settings and theme changes into the new bundle. The command refuses an existing output directory. Keep the last verified service and static bundle paired for rollback. Switching the static bundle back cannot undo a record change. Existing portals and the project builder remain separate entry points.

## Local acceptance

Run against synthetic projects with the [GUI dependencies](GUI.md) in `NODE_PATH` and a freshly built Go CLI in `KIMEPOP_GUI_TEST_GO`. Set `KP_EVIDENCE` to an existing directory for screenshots.

```sh
node --test tests/admin-app.cjs tests/browser/admin-app.cjs tests/browser/admin-advanced.cjs tests/browser/query-builder.cjs tests/browser/query-scope.cjs
```

### Original scalar editor and localization

The original run includes the generated clients and their shared visual query controls. The initial Go and Node.js [generator checks](../tests/admin-app.cjs) failed because the admin command was absent. The layout-only test also exposed an unconditional browser listener during server-side imports. The listener now checks for a document. The first localization check failed with the missing translation module. The rerun covered both catalogues, placeholders and exact decimal formatting. [Browser tests](../tests/browser/admin-app.cjs) serve the actual generated static files through Playwright interception. API requests reach new authenticated SQLite services on loopback. The response substitution and interruption are explicit simulations. Chromium used light and dark themes, pointer and keyboard at 1,320, 1,230 and 790 CSS px and 320 CSS px with 200% root text. These runs use the same modified checkout as the [service rehearsal](SERVICE-QUALIFICATION.md).

| Check | Result | Observed evidence |
| --- | --- | --- |
| Generated application | Met | Both CLI bundles opened. New records and edits survived re-read, a peer saw zero rows, the read-only token received a denial, and a second bundle reopened the authored layout and record. |
| Visual form designer | Met | On both runtimes, the designer changed order, labels, components, visibility and columns. The exported settings excluded the entered record and sensitive field. |
| Internationalization | Met | Both Go and Node.js switched to Kiswahili. The register displayed TZS 1,280.05 and 03/05/2026 at 01:30 for an instant at 22:30 UTC the previous day. The authored note and raw price reopened unchanged. |
| B1 | Met | Go register and Node.js designer show uniform perimeters and full-width shared dividers. |
| B2 | Met | At 320 px and 200%, keyboard open, arrow and Escape restored focus. Pointer choices hid and restored notes on both services. |
| B3 | Met | At 1,230 px, the joined All and Any controls changed two conflicting conditions from zero rows to one. Any exposed its pressed state. |
| B4 | Met | Browser assertions checked page and dialog width at every size. Stacked editor and designer kept the controls reachable. |
| B5 | Met | Register and designer align header actions, row dividers and corresponding values. |
| W1 | Met | At 1,230 px Skip moved to the active content. The filtered, sorted register kept its state and restored the initiating button after close. No separate record URL is generated. |
| W2 | Met | Cancelling Escape kept typed edits. A substituted wrong ID failed closed. A second owner read an empty list on each real service. |
| W3 | Met | Blank entry and prefilled edit ran separately. The note survived a visibility change at 320 px and 200%. Version 2 reopened with the note. |
| W4 | Not applicable | The generated client has no file input or document operation. |
| W5 | Met | A competing write advanced to version 3. Stale and unauthorized edits retained their input and left the confirmed version intact. Reset restored the confirmed title. |
| W6 | Met | A simulated lost PATCH response followed a real version 4 commit. Reload blocked writes until manual reconciliation. Exactly one PATCH was observed. Automatic status lookup remains unavailable. |
| W7 | Not applicable | No batch decision or selection. |
| W8 | Not applicable | The settings text represents the form definition only. There is no record export job. |

### Conditional forms, batch editing and attachments

The [extended browser tests](../tests/browser/admin-advanced.cjs) used the same Chromium and synthetic SQLite setup on a modified development checkout based on `768c9690a8487a82fa3ae4458f508e50da8c8d47`. The rerun covers the generator, both browser journeys and the visual query. The first run failed on missing file declarations, reusable controls and translated labels. Follow-up checks caught lost preview values after a move and an outdated step count after a conditional answer. A simulated HTTP 422 exercised upload retry. The peer writes, uploaded bytes and access checks ran against live generated services.

| Check | Result | Observed evidence |
| --- | --- | --- |
| Administration | Met | A second record appeared on reload. A per-ID edit preserved a concurrent update. The explicit bulk opt-out disabled batch support in the generated manifest. |
| Form designer | Met | Desktop layout and counted paragraph show a condition, a step boundary and a reusable component. Sample data survived a move and stayed out of the copied definition. |
| Localization | Met | Both clients reloaded a saved layout and rendered Madai, Kichwa and a translated Files action. Unit checks kept the enum code intact and rejected undeclared names or duplicate labels. |
| B1 | Met | The batch preview at 785 px and the 1,440 px designer have full-width dividers and uniform outlines. |
| B2 | Met | At 1,440 px the pointer selected components and conditions. Keyboard picker cancellation and focus return at 320 px and 200% text passed in the repeated original journey. |
| B3 | Met | The existing joined All and Any control retained its pressed state and filtered the page at 1,230 px. |
| B4 | Met | Page and dialog widths stayed within 1,440, 785 and 320 CSS px, including 200% text at 320. The file controls remained reachable. |
| B5 | Met | The first register wrapped the selection heading. The rerun kept it on one line and aligned numeric values. |
| W1 | Met | A filtered and sorted queue retained its state and focus after an edit closed. The row controls use the current record ID. There is no standalone record URL. |
| W2 | Met | The original wrong-ID simulation and Escape cancellation passed again. The file operation used the selected record and another creator received 403. |
| W3 | Met | At 1,440 px Continue focused the empty required field. Enter advanced after correction. After a Back, hide, show and narrow review, the service returned the original notes. |
| W4 | Met | At 320 px and 200% text an unsupported extension disabled upload. Remove cleared the selection. The simulated rejection retained it with no stored file. Retry produced one verified receipt, advanced the parent to version 3 and downloaded byte-identical content. |
| W5 | Met | A real concurrent change between review and commit survived unchanged in both services. The confirmed replacement appeared on the other record. The original Reset and denial cases also passed. |
| W6 | Met | The interrupted single-record write test passed again. Reload blocked further writes until acknowledgement. Lookup remains manual. See the separate interrupted batch and upload tests below. |
| W7 | Met | At 1,440 px filtering cleared hidden selections with feedback. Sorting both ways retained the targets. Cancelling Escape kept the new value. At 785 px both IDs were reviewed before one was skipped and one saved. No approval or reason is collected for these scalar edits. |
| W8 | Not applicable | Download retrieves one previously stored attachment. The administration register has no export job. |

### Register profiles

The profile rerun repeats the checks above and builds four additional clients through the CLI per runtime. Before implementation both generators retained the excluded invoices register and the browser still showed disabled actions. A follow-up check found a plural label for a single file. The corrected client passed the following checks with the original synthetic principal and live SQLite services.

| Check | Result | Observed evidence |
| --- | --- | --- |
| Register selection | Met | Generator checks reduced three registers to two and preserved the chosen order and fields. Invalid selections were rejected before writing the bundle. |
| Action selection | Met | The inspector at 1,250 px made only GET requests. Dispatching hidden actions and submitting the read-only form opened no write path. Enter opened the selected ID and Escape closed the dialog. |
| Files | Met | At 785 px the download profile omitted file selection. A metadata-only profile showed the name with no download or upload controls. |
| Field selection | Met | The queue profile had one field in the designer and query controls and issued only a list request. The update profile exposed one field to batch editing. The 320 px editor with 200% text sent a single PATCH containing only quantity and version. A subsequent read confirmed that the title and evidence were intact. Both clients rejected a broader copied layout before sign-in. |

### Concurrent uploads

The upload race checks used fresh authenticated SQLite services. Playwright paused the outgoing multipart POST after preflight while a second client with the same authorized owner committed a PATCH. Both HTTP responses came from the generated service. The baseline accepted the stale upload, produced a file and advanced the parent from version 3 to 4. The old Go service also accepted the new client's header without enforcing it.

| Check | Result | Evidence |
| --- | --- | --- |
| W4 | Met | The successful upload sent version 2 and returned a byte-identical download. After a conflict the Go and Node.js dialogs retained the selection at 785 px with the Upload action disabled. The user could remove it and close the dialog. |
| W5 | Met | Both services rejected the stale version 2 POST with HTTP 409. A read confirmed the peer's quantity of 44 at version 3 with zero files. A second change before preflight stopped the upload without sending a POST. |
| W6 | Met | The known rejection left no pending marker. The client did not automatically retry the upload. The separate interruption test below covers lost responses. |

Additional languages, independent translation review, other browsers, touch, assistive technology, authenticated hosting and production deployment are **Not verified**.

### Recovery after a lost batch or upload response

[Browser checks](../tests/browser/admin-advanced.cjs) on 27 December 2026 used live generated Go and Node.js SQLite services in Chromium. Playwright delivered the request and suppressed the response after the service returned success. The interrupted network response is simulated. The committed state is real. The first test attempted selection before the refreshed register was ready. The rerun waited for the save confirmation, then repeated at 1,250 CSS px and at 320 CSS px with 200% text before reload. See the results.

| Check | Result | Outcome |
| --- | --- | --- |
| W4 | Met | The file committed once. The saved list contained one matching SHA-256 digest. The earlier download check independently compared bytes. |
| W5 | Met | [Direct service checks](../tests/attachment-preconditions.cjs) on both SQLite and PostgreSQL 16.16 rejected a stale header, bad versions, repeated values and another creator. A valid upload advanced the parent once. Legacy clients could still omit the header. |
| W6 | Met | Lost acknowledgements blocked further writes after reloading and signing in. The tester checked the actual records and files before manual confirmation. The client never resubmitted either action. There is no universal server lookup for an attempt. |
| W7 | Met | The first update reported an unknown result and the other ID was explicitly skipped. One record reached version five and the other retained version four. |
