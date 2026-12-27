# Privacy inventory and local file review

## Generate synthetic test data

Open a saved Go or Node.js service in the local console. Go to **Console → Privacy inventory → Generate test data**. Choose the module, enter the number of rows and select **Download JSON**. For example, a module named `claim` produces `claim-samples.json`. A nested module such as `claim/line` produces `claim-line-samples.json`.

The inventory uses the last saved declarations. Save and apply any pending source changes first if you want the download to reflect them. The local console checks the opened service, session and source revision. It does not start the application, connect to the database or use a record administrator's credentials.

## Choose a count

The default is five rows, or fewer if the selected module has a lower limit. The **Rows** hint changes with the module. A request must satisfy both CLI limits.

- Choose a whole number from 1 to 10,000.
- Multiply the number of rows by the total number of top-level fields in the saved module. The result must be at most 100,000. Fields excluded from the file still count. A nested object counts as one field.

| Top-level fields | Maximum rows |
|---:|---:|
| 10 | 10,000 |
| 11 | 9,090 |
| 16 | 6,250 |

A separate 16 MiB result limit applies. Reduce the number of rows if the result is too large. The console never returns a partial set of rows.

## Check the file

The JSON array covers the chosen module. Filters, pages and selected paths in the inventory only affect review and copying. No stored record, authored example, default, mask or permission is used as a sample value. The console keeps eligible public scalar values and omits protected fields, references, arrays, complex fields and values that fail field validation. Required fields and unique combinations may still need manual input before importing the samples. If a row would be empty, choose a different module or reduce the count.

**Cancel**, **Escape** or closing the dialog stops the download before the browser receives the file. This is a read-only request. No background job or database write remains to reconcile. If the connection fails, check the count and request the file again. If the source changed, refresh and check the module before retrying. Once the browser starts a download, manage it in the browser's downloads list.

## Compare with the CLI

Run the matching command in the generated service directory. The CLIs write JSON to standard output. The console applies its public-field policy to that output, so keys can differ.

```sh
kimepop-go privacy fixtures claim --count 3
kimepop privacy fixtures claim --count 3
```

See [Go privacy tools](GO.md) and [Node.js inventory and sample rules](NODE-PRIVACY.md).

## Review an approved file in Go

Open **Console → Privacy inventory → Review a file** on a saved Go service. Choose one module and operation. Expand **File requirements** to see the public fields for that module. The current Node.js CLI supports inventory and synthetic data only.

Choose one UTF-8 JSON file up to 8 MiB. Use an array of 1 to 10,000 records, except when checking a register. Include only approved public fields, including nested values. Inventory filters and selections do not filter the file. Confirm that the file is approved for the tenant and purpose, then select **Run report**. Every change to scope clears the confirmation.

| Operation | What the download contains |
|---|---|
| Find sensitive data | Field names, classifications and possible email, phone or credential matches. Review the data even if the result is empty. |
| Check processing register | Activities and classifications. Supply 1 to 1,000 activities covering all fields of a fully public module. Use non-personal codes for `owner`, `purpose`, `basis`, `subjects` and `recipients`. The last two and `fields` are lists. Set `retentionDays` to 1 through 36,500. |
| Count groups | Counts of distinct subjects by one public category. |
| Release categories | One row of categories per distinct subject in each qualifying group. Choose one through four categories. |
| Pseudonymize values | Opaque values in the same record order. Each run creates a fresh key, so equal values of one field can only be linked within that output. Treat it as sensitive. |

For groups, choose a string, reference or object ID as the subject. Use unclassified booleans or enumerations as categories. Set a minimum from 5 through 10,000 people. Duplicate subjects count once. Conflicting categories for one subject reject the entire file. A group below the minimum is omitted.

The console sends the file to its local host only when you run a report. It processes a temporary copy with the saved declarations and removes that copy when the command exits. The file, report and pseudonym key are excluded from project drafts. No database records change. **Stop** leaves your inputs in the drawer for review. **Download JSON** requests the result explicitly. **Remove file** clears the pending download. If the source has changed, refresh the project and repeat the review.

## Verify locally

With a local Go CLI, Playwright and Chromium installed, run the following from the source checkout. The tests use temporary services and synthetic declarations.

```sh
export KIMEPOP_GUI_TEST_GO="$(command -v kimepop-go)"
export KIMEPOP_GO="$KIMEPOP_GUI_TEST_GO"
node --test --test-concurrency=1 tests/privacy-inventory.cjs tests/browser/privacy-inventory.cjs
```
