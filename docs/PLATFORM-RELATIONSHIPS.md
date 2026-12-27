# Local relationships and bounded hierarchies

## Using the designer

Open **Schema → Add relationship** in a new design or an existing Go or Node.js service. Choose the source and target in that service. Select **Suggest field name** or enter a name. The review describes the stored ID or ID list and the archive and delete rules.

- Leave **Array** and **One to one** clear to let several records share a target. **Required** controls whether a record must have a target.
- Choose **One to one** to enforce one required unique reference per source record. Two source records cannot claim the same target. A target can still exist without an owner. This choice locks Required and prevents Array. Clearing it restores your previous choice. Mandatory scalar references avoid differences between databases in how unique constraints handle empty values.
- Choose **Array** to store links to several records. Two source records can share targets. This form stores an ID array on the source record. A join model with its own attributes requires a separate module.
- Choose **This module** for an optional same-module link. A category can reference a parent category, including when it is the service's only module. A parent link stays optional so the first record can be created. For an ID list the suggested name uses the related entity. The designer retains restrictions on cycles across different modules and on links between services.
- For a typed reference to different module kinds, choose **polymorphicRef** in Fields and select the eligible modules in the same service. The stored value contains the module and record ID. Use a versioned service contract for a remote target.

### Link two modules with a unique pair

Use **Schema → Add module → Link module** when the connection needs its own record, such as a membership connecting one member to one group. Choose the service and two different modules, then select **Create module**. The service needs two non-IAM modules with individual record lookup enabled and a database that supports composite indexes. The two pickers only show modules from the selected service.

The new module stores two required references. Creating a link requires access to both targets. You can add fields such as notes or a start date. The two references stay fixed, and a unique index prevents duplicate pairs. Linked targets are protected from deletion and archiving. In Node.js, use ordinary references for related-status rules. Link access is checked during the write.

In a new design, select **Generate project**. In an existing project, inspect **Review changes** before applying. Review the migration plan separately for the selected database. The console leaves source files unchanged until you confirm the review.

Use `kimepop-go m membership --junction member,group` or `kimepop m membership --junction member,group` to create the same kind of module in a generated service. The unique pair survives additional module options and independent indexes.

### Limiting depth

**Maximum parent links** accepts a whole number from 1 to 64 for an optional scalar self-reference. A depth of 2 allows a root, a child and a grandchild. The depth includes existing descendants when moving a branch. A blank value or a source value of zero keeps ordinary reference behavior. Existing unbounded self-links do not automatically become trees.

Use **Field settings** to change the limit. Removing it removes the hierarchy checks for future writes. Setting **On delete** to Allow conflicts with a bounded hierarchy. **On archive** defaults to Allow. Select Restrict to prevent archiving a referenced parent. Set an explicit lookup policy and grant read access to actors permitted to choose parents. Each ancestor must be available to that actor. A missing or hidden parent returns the same generic denial.

Both CLIs accept this option on a new module in a project.

```sh
kimepop-go add-module category --fields 'title:string!,parentCategoryId:ref(category)' --field-options '{"parentCategoryId":{"hierarchyDepth":2,"onArchive":"restrict"}}'
kimepop add-module category --fields 'title:string!,parentCategoryId:ref(category)' --field-options '{"parentCategoryId":{"hierarchyDepth":2,"onArchive":"restrict"}}'
```

Use one command for the chosen runtime. For existing projects, review the generated source before applying. Preserve a backup, stop the service, inspect existing values for cycles and over-depth paths and reconcile invalid rows before tightening rules. The designer changes declarations and regenerated code. It does not automatically repair existing records or apply database DDL. Use the migration and index review for database changes. To roll back, restore the reviewed source and database backup as a matching pair. Do not replace authored policy files with defaults.

## Enforcement and compatibility

- `gui/web/schema.js`, `gui/web/field-options.mjs` and `gui/web/design.mjs` validate relationship choices. `gui/project.js` preserves explicit settings, checks for runtime support and stages the proposed edit. `gui/web/app.js` excludes a module's own references from the list of external dependents in the module-removal confirmation.
- `internal/scaffold/field_options.go` exposes hierarchy depth through the Go CLI. `internal/scaffold/render.go` checks for the existing hierarchy-capable Go field type at compile time when enabled. `internal/application/hierarchy.go` enforces scoped ancestor traversal and the existing descendant depth check.
- `utils/project.js` resolves a Node module's own identity during first generation. `utils/spec.js` normalizes the depth. `generators/schema.js` binds the read grant and the authored record policy. `generators/references.js` excludes bounded parent links from ordinary preflight queries so they cannot disclose existence before authorization.
- `templates/core/builders/buildMakeRepository.js` calls `templates/core/db/hierarchy.js` inside the generated service's audited write transaction. SQL reuses the existing writer lock. MongoDB writers contend on one lock document per owning collection, so conflicting moves cannot both commit from a stale graph snapshot. MongoDB needs transaction support. Unbounded references do not install this guard.
- The generated Node hierarchy check requires a present actor, the owning module's read permission and an affirmative record policy for each ancestor. A custom policy should return true explicitly on permitted records. No ancestor contents or permission errors appear in denial messages. The Node hierarchy rejects joins, reference copies and status predicates on that same link. Use a separate field for those rules.
- A move evaluates at most 100,000 existing parent edges per relationship and refuses larger traversals. This limit bounds the graph traversal. Backing adapters can still scan records, and MongoDB contention serializes edits on a bounded collection. Large-tenant throughput is unverified.

## Evidence

Local macOS arm64 working tree based on `768c9690a848`, Go 1.26.12 and Node.js 25.9.0. All fixtures were synthetic and isolated. Evidence is under `completion/platform/ownership`. Test-generated passwords and tokens stayed in private processes. Approval for production deployment is outside this work.

| Driver | Go | Node.js | Evidence |
| --- | --- | --- | --- |
| SQLite | Met | Met | `hierarchy-category-red.log` was an initial extension of the passing fixture. |
| PostgreSQL 16.16 | Met | Met | `hierarchy-postgres-first.log` |
| MySQL 8.4.13 | Met | Met | `hierarchy-mysql-first.log` |
| MongoDB 8.0.10 replica set | Met | Met | `hierarchy-mongo-first.log` |

The live requests covered allowed and denied ancestor links, hidden and missing parents, self-cycles, descendant moves, over-depth paths, detaching a branch, archive and deletion restrictions, simultaneous opposing moves, simultaneous one-to-one creates, shared ID lists and two polymorphic targets. The unique race returned one 201 and one 409. For PostgreSQL, MySQL and MongoDB the fixture also queried the persisted journal, checking one move across the competing pair and one matching create for the winning unique claim.

`hierarchy-red.log` shows the missing CLI and GUI support. `hierarchy-upgrade-red.log` shows the old Go core initially accepting an unsupported declaration. `hierarchy-raw-zero-red.log` and `hierarchy-raw-zero-green.log` cover the explicit zero compatibility correction. Both runtimes refused stale support, restored missing runtime files through a reviewed upgrade, preserved application-owned policy bytes, and enabled and cleared a previously unbounded link. `hierarchy-scope.log` covers 74 adjacent tests including prefixed copies, service ownership, declarations and index metadata.

Run from the repository root with isolated GUI state, the generated application dependencies on `NODE_PATH` and writable scratch paths. Keep `KP_EVIDENCE` separate for each browser. Each live database test starts and stops its own local fixture. MySQL uses the locally cached `mysql:8.4` Docker image. The other two engines need the local binary paths shown below.

```sh
export GOMAXPROCS=2 KIMEPOP_NODE_CLI="$PWD/bin/cli.js"
go build -o "$T/go-hierarchy-checked" ./cmd/kimepop-go
export KIMEPOP_GO="$T/go-hierarchy-checked" KIMEPOP_GUI_TEST_GO="$T/go-hierarchy-checked"
node --test --test-concurrency=1 tests/module-transfer.cjs tests/gui-schema.test.js tests/refs.test.js tests/schemaIndexes.test.js tests/spec.test.js
node --test --test-concurrency=1 --test-name-pattern='source review preserve hierarchy' tests/self-reference.cjs
export KP_PRIVATE_PG_BIN="$D/pglocal/bin" KP_PRIVATE_MONGOD="/opt/homebrew/bin/mongod"
for db in sqlite postgres mysql mongodb
do
  KP_OPERATIONS_LIVE=1 KP_PRIVATE_RELATIONS_DB="$db" node --test --test-concurrency=1 --test-name-pattern='bounds hierarchy|filters failed reference' tests/self-reference.cjs
done
```

## Designer checks

The browser runs use disposable hosts, generated ZIPs and isolated project folders. Captures and logs live under `completion/platform/ownership/`. Both `hierarchy-ui-chromium-review/` and `hierarchy-ui-webkit-review/` passed all four checks. The neighboring schema, keyboard, drop and IAM checks passed 8/8 in `hierarchy-ui-adjacent/`. Initial source navigation used an absent Overview shortcut (`hierarchy-source-ui-probe/`), then exercised the supported direct schema URL with the existing local session (`hierarchy-source-ui-direct/`).

| Check | Verdict | Evidence and method |
| --- | --- | --- |
| B1 | Met | Inspected relationship forms, entity rows and field detail in light 1440, dark 768 and 320 CSS px at 200% text. The cards keep a full perimeter and rows meet. See the category and hierarchy-detail captures for each runtime. |
| B2 | Met | Clicked the target picker, selected the local module and tested keyboard cancellation and return to the trigger. One stroked SVG remains. |
| B3 | Met | The adjacent dual-view test saved a relationship and opened the field editor. The new independent relationship flags remain checkboxes. In forced colors at 768 the disabled required checkbox originally lost its mark (`hierarchy-checkmark-red/`). The corrected mark is visible in `hierarchy-checkmark-settled/`. The intervening probe checked too early, before the existing opacity transition settled. |
| B4 | Met | No document overflow across the three viewports. The full form and action rows are reachable under narrow enlargement. |
| B5 | Met | Checked the Add relationship and field-detail headers, labeled inputs, checkbox groups and field rows at the same widths. |
| W1 | Met | Reopened the generated project via its Schema URL, reopened the same field after reload, then used Escape to restore focus to the field. |
| W2 | Met | Same-service scopes and IAM locks remain enforced in the adjacent suite. Foreign drops and cancellation did not create links. |
| W3 | Met | Invalid depth values retained the edited field, focused the invalid control, associated the existing description and error, then cleared the error on correction. |
| W4 | Met | Checked the actual generated ZIP declaration, opened extracted files and compared the authored policy bytes before review, after Apply and after regeneration. |
| W5 | Met | Preview retained depth 3 on disk. Apply changed it to 4 and reopening verified 4. Concurrent live checks independently reconciled the winning writes against the persisted journal. |
| W6 | Not verified | Response loss during Apply was outside the hierarchy-specific exercise. |
| W7 | Not applicable | A single relationship is edited at a time. There is no bulk decision. |
| W8 | Not applicable | Generation writes a complete design archive. There is no filtered report export. |

The combined SQLite and decision-table gate passed 11/11, including generated module tests after regeneration (`hierarchy-and-decisions-core.log`). The five Go scaffold checks passed in `hierarchy-go-test.log`.

```sh
go build -o "$T/go-workflow-check" ./cmd/kimepop-go
export KIMEPOP_GO="$T/go-workflow-check" KIMEPOP_GUI_TEST_GO="$T/go-workflow-check"
go test ./internal/scaffold -v -run 'TestAuthorizedHierarchy|TestJunctionAndOneToOne|TestInvalidFieldOptions|TestScopeFieldOptions'
KP_OPERATIONS_LIVE=1 KP_RELATIONSHIP_GENERATED_TESTS=1 node --test --test-concurrency=1 --test-name-pattern='(bounded hierarchy|generated lookup tests|bounds hierarchy|source review preserve hierarchy|generated HTTP decisions|generated SQLite decision tables|typed decision tables)' tests/self-reference.cjs tests/gui-workflow-policy.test.js
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/self-reference.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/self-reference.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 --test-name-pattern='^(schema ownership|design relationships|keyboard users|drag a relationship|cross-service drops|tap a source|go schema protects|node schema protects)' tests/browser/schema-connect.cjs tests/browser/schema-iam.cjs tests/browser/schema.cjs tests/browser/services.cjs
```

## Visibility of rejected links

An assignment writer may be allowed to link a department without being allowed to read the department. Valid links continue to use the existing source write permission. Failed `status` or `within` checks return `422 BUSINESS_RULE_ERROR` naming the field. The message is `department reference is unavailable` for an inaccessible, missing or archived department. Bulk errors retain the failing item index. An authorized reader can still see a precise reason.

- The target must expose `find`. The current principal needs its configured read permission and explicit approval from the target record policy. A partner ID must be public. A policy exception, a stale lookup or a missing request context cannot supply authority.
- Go uses the transaction row and scoped target policy. Node.js first checks the authenticated grant, then reloads the normally projected record only on a failed condition. The target ID and rejected value must still match. This gives the policy the full lookup shape without expanding successful batch queries.
- The change does not alter ordinary existence checks, copied values, parent traversal or service ownership. Membership and status are checked on the attempted write. They do not rewrite historical links if a target changes later.
- Upgrade the existing project's generated framework and review its file changes before applying. Reopening the project should show no additional changes. Retain the pre-upgrade source snapshot for rollback and stop serving the old diagnostic responses if reverting.

### Evidence

Local, disposable HTTP services used SQLite, synthetic signed requests and authored record policies. The tools were Go 1.26.12 and Node.js 25.9.0 on the working tree based at `768c9690a848`. Paths below are in `completion/platform/ownership/`.

- `reference-before.log` records both expected pre-fix failures. `reference-go-first.log` exposed an ambiguous test that submitted both a missing region and a mismatched department. The corrected test sends an ordinary missing region independently. `reference-go-second.log` and `reference-node1.log` passed.
- `reference-upgrade1.log` passed 2/2 using an earlier Go generator and the earlier generated Node helper for the same synthetic module, fingerprinted in `reference-previous-fixtures.sha256`. The test compared the authored policy and both specifications, previewed the upgrade without writing, applied it, checked a second no-op review and ran migrated HTTP requests. It exercised wrong and correct custom grants, a denied record, hidden and visible validation details, missing and archived targets, a rejected PATCH with unchanged version, valid linking without target read and a failed bulk create with zero inserted rows.
- `reference-compat-before.log` initially reported 5 failed tests because earlier fixtures expected detailed hidden diagnostics even without an authenticated principal. `reference-compat1.log` passed 158/158 after specifying authorized tests explicitly and retaining generic responses for anonymous generated tests. `reference-neighbors.log` passed 175/175 including generated suites, hierarchy, fresh service creation and a missing-runtime-file upgrade in both languages.
- The focused commands used `GOMAXPROCS=2` and `KP_OPERATIONS_LIVE=1` with `KIMEPOP_GUI_TEST_GO` pointing to the current binary. To replay the genuine pre-fix upgrade, set `KP_REFERENCE_PREVIOUS_GO` and `KP_REFERENCE_PREVIOUS_NODE_HELPER` to the corresponding earlier fixtures. Without them the upgrade test repairs a missing generated file.

```sh
go test ./internal/application -run 'Reference|Hierarchy|Lookup' -count=1
go build -o "$KIMEPOP_GUI_TEST_GO" ./cmd/kimepop-go
node --test --test-concurrency=1 --test-name-pattern='filters failed reference.*upgrade' tests/self-reference.cjs
node --test --test-concurrency=1 tests/self-reference.cjs tests/generators.test.js tests/generatedReferencesRun.test.js
```

## Optional link requirements

Open **Schema → Add relationship → Link requirements**, or open a reference's **Field settings**. The drawer keeps the source module visible on a wide canvas. A target with no available requirements omits the section.

- **Allowed statuses** accepts several statuses from the selected local target. Leave the list empty to permit any status. Remove a selected status with its named button. Changing the target preserves selections so you can correct an incompatible choice or switch back.
- **Match field** offers single reference fields with the same name that point to the same module on both sides. For example, matching `region` on an assignment and its department requires both records to reference the same region. Choose **No match required** to remove the condition.
- The designer blocks removing a status or changing a matching field if another relationship uses it. Update the dependent link first. An implicit submodule parent is managed in the generated source. The GUI preserves its existing match when you edit allowed statuses and does not present it as an editable field.
- Parent hierarchy depth cannot be combined with these conditions in the designer. Review and upgrade older framework sources before adding the conditions. A generated Go module checks at compile time that the core supports restricted rejection details.

The Go and Node CLIs accept the same `--field-options` payload. Choose the command for your project. Both examples assume that `department` already has a single `region` link plus the statuses `active` and `review`.

```sh
kimepop-go add-module assignment --fields 'title:string!,region:ref(region)!,department:ref(department)!' --field-options '{"department":{"status":["active","review"],"within":"region"}}'

kimepop add-module assignment --fields 'title:string!,region:ref(region)!,department:ref(department)!' --field-options '{"department":{"status":["active","review"],"within":"region"}}'
```

### Verification

The new checks used isolated local projects. Evidence is under `completion/platform/ownership/`. The supported browser tests use the normal Kimepop GUI host, actual generated downloads, filesystem review and Apply. Both engine suites ran with reduced motion. They do not substitute for production database isolation tests.

- `reference-options-red.log` failed 5/5 at the unavailable controls, plan validator and CLI flags. `reference-options1.log` caught an import guard that excluded array options and a fixture expecting an explicitly serialized default. `reference-options2.log` passed 3/3 after the import guard was corrected and the fixture used a non-default archive policy. `reference-options-stale-red.log` caught a missing dependency guard, and `reference-options-stale1.log` passed the owner-scoped correction.
- `reference-options-ui1/` caught picker heights diverging at 320 CSS px with 200% text. `reference-options-ui2/` verified the shared tracks but the fixture tried to open an existing project before closing the generated-project receipt. `reference-options-ui3/` passed after closing that receipt. `reference-options-drawer-red/` records the prior centered placement. `reference-options-chromium/` and `reference-options-webkit/` each passed all 6 tests after switching long relationship forms to the shared drawer pattern.
- `reference-managed-red.log` caught a rejected no-op review involving an implicit submodule parent on both runtimes. `reference-managed1.log` passed 2/2. The pre-apply bytes were unchanged, the selected status changed on Apply, the matching rule remained intact, and a subsequent review was empty.
- `reference-host-final.log` passed 14/14 after the parent fix, including trusted project review, stale framework checks, signed SQLite HTTP tests and source preservation. This new condition-specific run covers SQLite only. Earlier external database results in this document cover the parent and hierarchy cases.
- `reference-static.log` records browser-module and CommonJS syntax checks, Go formatting and the drawer border audit. An initial `node --check gui/web/schema.js` invoked CommonJS mode. The corrected browser check uses `node --input-type=module --check < gui/web/schema.js`.
- `reference-go-current.log` passed all 17 selected top-level Go application and scaffold tests, including wiring drift, generated contract, hierarchy and lookup checks.
- `reference-final-chromium/` and `reference-final-webkit/` each passed both condition-specific browser journeys again after the implicit-parent preservation fix. `reference-source.sha256` fingerprints the working files at handoff.

| Check | Verdict | Observed result |
| --- | --- | --- |
| B1 | Met | Light 1440, dark 768 and dark 320 at 200% text captures show a uniform perimeter and a single full-width header divider. Chromium forced colors preserves those boundaries. |
| B2 | Met | Pointer and keyboard selections worked. Escape dismissed the picker and focused its single-chevron trigger, including at 320 px. |
| B3 | Not applicable | The two conditions are independent. The status list accepts multiple values and the optional field match is a picker. No segmented view choice changed. |
| B4 | Met | Both picker heights matched exactly at all three widths in both engines, checked from their rendered bounding boxes. The drawer body did not overflow horizontally. |
| B5 | Met | Checked stacked field labels, compact removable values and drawer actions. The disclosure uses the existing header line. |
| W1 | Met | Opened the existing service by its project-scoped Schema URL, closed the drawer back to the correct field and reopened the same field after reload. |
| W2 | Met | Stale target choices remained visible. Only a matching local owner can satisfy the condition. Dependency checks ignored a same-name module owned by another service. |
| W3 | Met | Changed target and restored it without losing selections. Replacing one selected status with another retained the dirty guard, even with the section collapsed. Cancelling discard preserved the edit. |
| W4 | Met | Parsed the downloaded ZIP's real Go and Node source declarations and reopened those generated projects. |
| W5 | Met | Verified undo and redo before generation, unmodified source during review, updated declarations after Apply, no-op review and stale framework refusal. |
| W6 | Not applicable | Local option editing adds no sending or receipt mechanism. The surrounding generation and review flows retain their existing recovery controls. |
| W7 | Met | The synthetic API bulk request marked item 1 as rejected without target details and left zero rows. No new bulk selection UI was introduced. |
| W8 | Not applicable | The change does not alter filtered exports or reporting scopes. |

```sh
node --test --test-concurrency=1 --test-name-pattern='advanced reference options' tests/self-reference.cjs
node --test --test-concurrency=1 --test-name-pattern='matching generator-managed parent' tests/self-reference.cjs
node --test --test-concurrency=1 --test-name-pattern='advanced reference options|matching generator-managed parent|filters failed reference|trusted|protected fields|field shorthand' tests/self-reference.cjs tests/gui-project.test.js
go test -p 1 ./internal/application ./internal/scaffold -run 'Reference|Hierarchy|Lookup|TestNodeWiringDrift' -count=1 -v
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/self-reference.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/self-reference.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 --test-name-pattern='designs status and same-parent' tests/browser/self-reference.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 --test-name-pattern='designs status and same-parent' tests/browser/self-reference.cjs
```

## Coordinated database verification

Use the database loop above with the current CLI in both `KIMEPOP_GUI_TEST_GO` and `KIMEPOP_GO`. Leave `KP_REFERENCE_PREVIOUS_GO` and `KP_REFERENCE_PREVIOUS_NODE_HELPER` unset for the standard missing-file upgrade exercise. The executable for the Go tests is optional for a Node-only run. The normal two-runtime result must contain **six tests per engine**.

| Selected case | Per runtime | External database check |
| --- | --- | --- |
| `bounds hierarchy` | One isolated generated project | Reconcile the concurrent hierarchy writes and unique relationship with their journal events. |
| `filters failed reference` | One fresh project and one reviewed upgrade | Test status and same-parent conditions through signed requests. Verify the rejected batch inserted no records. Verify a rejected change left version 1, its original region and just one `ASSIGNMENT_CREATED` event. |

Every selected case requests a new private database. The harness accepts no application database URL. SQLite remains the default when `KP_PRIVATE_RELATIONS_DB` is unset and uses HTTP assertions without querying an external journal. The full hierarchy and reference suite requires `KP_OPERATIONS_LIVE=1`. Use the combined pattern to include both groups, or `filters failed reference.*fresh` to isolate a fresh service.

The routing regression is separate from database evidence. `reference-routing-red.log` captured the status test starting a SQLite project when PostgreSQL was requested. `reference-routing-green.log` captured the selected CLI driver and fixture URL for all six registrations per engine, Node-only mode, the disabled gate and rejection of an unknown engine. The isolated script `reference-routing.cjs` substitutes fixture adapters and intercepts the generator launch before starting a process. Run that file from the checkout root. `reference-routing-neighbors.log` records four independent design and validation tests. `reference-routing.sha256` identifies the updated harness after the earlier `reference-source.sha256` snapshot. These static checks establish routing only. Retain actual database versions and results separately for each live run.

## Optional SQLite keys in Node.js services

A checked, single-value reference with restricted deletion can also use a physical SQLite foreign key. Save the service first. Open **Indexes** on the source module, then **Inspect foreign keys**. The comparison reads the selected service only. A reference to another service never enters this migration. Existing projects keep their current behavior until an operator chooses **Review foreign keys** and confirms the database change.

Pause writes and jobs. Back up and test recovery with the matching generated project first. On the CLI, set DATABASE_URL to the service SQLite file. Run `kimepop references plan MODULE` and inspect the target, field, counts, issues and approval digest. Set KIMEPOP_MIGRATION_ACTOR to the local operator identifier. Run `kimepop references apply MODULE --approve DIGEST` with that review. Run `kimepop references status MODULE` after the change. A changed source definition, table, database identity or relevant record requires another review. The GUI uses a separate single-use review and migration history receipt. After a lost response, use **Check status**.

The migration adds generated virtual columns for the two public identifiers on kp_documents, a unique target index and a restricted foreign key. The original JSON, private storage ID and versions stay intact. The transaction checks for orphans and duplicate target IDs and verifies the installed key before commit. The key also protects referenced targets with archived dependents. The application still enforces grants, status, attachment, visibility and business rules. Every external SQLite writer must enable foreign keys on its connection. Never share this database with another service.

Scope is public, top-level business modules on dedicated SQLite services. Arrays, private fields, custom identity or tenant storage, unchecked references, and references permitting target deletion remain outside this command. It never drops or redirects an installed key to match a changed declaration. Before removing or renaming a participating field, review a separate schema migration with the database owner. To roll back a rehearsal, restore the original backup to a new file, verify against the prior source and reconcile any later writes before switching.
