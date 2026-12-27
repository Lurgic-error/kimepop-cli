# Query a register across pages

Open a generated Go or Node.js administration bundle with the **query** action enabled. **This page** starts with up to 25 rows. Choose **All pages** to search, order, group or sum up to 500 permitted records in this register. The service authorizes each page. You can go back to **This page** to edit a batch. Changing scope clears the batch selection. Opening a record still fetches its current ID and version from the service.

**All** requires every condition to match. **Any** accepts a match on one or more conditions. Each nested group has its own setting. The scope and matching controls turn into dropdowns at 480 CSS px or when space is tight. Use the arrow keys and Enter to select, or Escape to cancel. Resizing keeps the same value. Changing scope reapplies the last submitted conditions and preserves unsent edits. Choose **Apply query** when ready.

The client reads pages in sequence. It rejects unexpected counts, duplicate or invalid IDs, denied reads and totals over 500. It clears the results if the read fails. Choose **Reload** to retry, or return to **This page**. An earlier request cannot replace a newer choice. Concurrent updates can change the results between reads even when IDs and counts agree. For a consistent database snapshot, run a [scoped SQL report](ADVANCED-QUERIES.md) inside an appropriate transaction in the owning service.

## Local checks on 27 December 2026

Development base `768c9690a8487a82fa3ae4458f508e50da8c8d47` with working-tree changes. [Browser tests](../tests/browser/query-scope.cjs) generated both clients and exercised real authenticated requests to disposable Go and Node.js SQLite services. They created 27 records for the reader and one for a peer. The [nested condition test](../tests/browser/query-builder.cjs) used a static three-row fixture. The initial runs lacked an all-pages control and then failed the inset and narrow-picker assertions. A syntax error during the refactor interrupted one rerun. The corrected scripts passed in Chromium.

| Evidence | Go | Node.js |
| --- | --- | --- |
| Original page | 1440 | 1440 |
| Flush active choice | 1440 | 768 |
| Revised light | 1440 | 1440 |
| Revised dark | 768 | 768 |
| Last wide choice | 481 | 481 |
| First compact choice | 480 | 480 |
| Open options | 320 | 320 |
| Dropdown | 390 | 390 |
| Dropdown at 200% text | 320 | 320 |

| Check | Result | Observation |
| --- | --- | --- |
| B1 | Met | At 1440 and 768 the scope and query rows share the card edges and full dividers. The selected item has space inside the outline. |
| B2 | Met | At 320 with 200% text a pointer opened the scope dropdown. The list matched its trigger width and fit the viewport. Home then Escape preserved All pages and restored focus. Enter committed This page. |
| B3 | Met | Chromium measured at least 3 px around active choices at 1440 and 768. The controls remained inset at 481. At 480, 390 and 320 only dropdowns remained. On returning to 1280 the pressed state and records matched. The nested Any dropdown changed zero matches to one. |
| B4 | Met | Width checks passed at 1440, 768, 390 and 320, including 200% text. No horizontal page overflow. |
| B5 | Met | Actions aligned opposite the title at 1440 and moved together below it at 768. Controls stack at 390. |
| W1 | Met | At 1440 the filter found one record beyond page one. Opening it with Enter and closing returned focus to its ID, with the same filter and draft. This client has no record URLs. |
| W2 | Met | After returning to This page at 1280 a delayed second-page reply could not replace the displayed 25 IDs. The adjacent [admin tests](../tests/browser/admin-app.cjs) reject a crossed record response. |
| W3 | Met | At 1440 the draft 99 survived the scope change and record inspection. Applying it returned no matches. The peer's 99 was excluded. [Nested conditions](../tests/browser/query-builder.cjs) retained draft values after reflow and refresh. |
| W4 | Not applicable | No file selection or transfer in either choice. |
| W5 | Not applicable | Scope and match changes perform no writes. |
| W6 | Not applicable | No submission. Simulated duplicates, denial and 501 rows displayed no partial results. Reload recovered all 27 after the duplicate. |
| W7 | Met | A scope change cleared a page selection with feedback, including on failure. No batch controls were available across pages. [Batch tests](../tests/browser/admin-advanced.cjs) exercised the adjacent page-only write path. |
| W8 | Not applicable | No export. The total over precisely the reader's 27 IDs was 378. |

Register control checks cover the priority, category, sort and criteria choices separately. Other browser engines and physical touch devices were not verified.
