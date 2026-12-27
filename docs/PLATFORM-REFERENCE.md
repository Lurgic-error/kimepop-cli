# Reference workspace verification

On 24 December 2026 the local run checked the supplied PURA definitions in an isolated workspace. The application source stayed read-only. Two separate checks answered different questions.

## Can the builder represent the project?

The workspace layout retained the pilot and the ten service groups. A second layout split the groups into individually selectable domain services. The pilot stayed separate in that projection. The browser imported, saved, reloaded and exported both layouts. The two CLI entry points generated the same file paths and bytes as their respective GUI archives.

| Layout | Services | Modules | Requirements | Generated files | Build, test and vet |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original workspace | 11 | 122 | 360 | 3,567 | 33/33 |
| Separate domains | 37 | 111 | 343 | 8,698 | 111/111 |

The original comparison matched 121 specifications byte for byte. The remaining specification, `dataRequest`, was equivalent after normalizing an empty terminal transition list. The domain projection matched 111 of 111. All 143 reference inputs were unchanged at the end of the generation check.

The catalogue deliberately kept imported requirements **Not verified**. A matching route or module name does not establish call direction, authorization or business behavior. Separating domain definitions does not deploy 37 services or migrate existing data.

### Follow a module from a logical domain

Open **Architecture → Project catalogue**. Edit a service to declare the domains it owns, then inspect that service and choose **Set domain** beside a module. Use **Change domain → No assignment** to clear it before removing the declaration. A draft keeps assignments locally. Use the source review and save flow for an existing workspace.

On the map, choose a domain in **Relationships**. Each listed module belongs to a named service. Selecting a field reference opens its source field in **Schema**. Browser Back restores the same filter and row. The module catalogue in a project report includes a domain column when at least one module has an assignment.

In a separate browser run, each saved layout matched all 37 entries in the domain register. They led to 111 explicitly assigned modules and 74 stored references within a service. The pilot's 11 modules stayed separate. Selecting `crmSurvey.recordId` reached the owning schema in both layouts. Saving, reloading and generating each design preserved its project metadata. The newer archives contained 3,919 and 9,882 entries respectively. The build counts above apply to the earlier archives.

This grouping changes neither a module's code namespace nor its permission grants. The reference input declares no calls between services. The map displays those as unknown until the developer supplies a contract or runtime evidence.

## Do the application handlers behave as expected?

A separate local test ran the allowlisted application logic with synthetic identities, disposable PostgreSQL 16.16 databases and loopback HTTPS. The ten catalogue services exercised 343 operations. Each had an authorized success, an anonymous denial and a wrong-role denial. All 2,997 named scenarios matched expected outcomes across 6,052 responses. The database held 963 revisions on either side of restart. The final two follow-up writes brought that count to 965.

The pilot checked another 17 operations and 15 regression groups before and after an upgrade. The upgrade preserved 59 authored inputs, verified the 359-file backup and produced no changes on repeat generation. Restart preserved six cases, 27 command results, 28 outbox entries and 575 audit records. The pilot used a synthetic issuer and an in-memory object store. These checks cover the reviewed local code and fixtures. Production identity, storage, release, and the complete functionality of a freshly generated application require independent verification.

## What survived regeneration?

An isolated comparison paired the reviewed pilot runtime with the shared catalogue code. The generator preserved all 141 additional catalogue files and the pilot's 59 authored inputs through a reviewed upgrade and two subsequent generation passes. A restored backup matched all 500 original files including their modes.

| Live check on PostgreSQL 16.16 | Before | After |
| --- | ---: | ---: |
| Catalogue operations with success and two permission denials | 343 | 343 |
| Scenarios matching the expected outcome | 2,997 | 2,997 |
| HTTP responses in the catalogue matrix | 6,052 | 6,052 |
| Catalogue revisions before and after restart | 963 / 963 | 963 / 963 |
| Pilot operations with success and two permission denials | 17 | 17 |
| Pilot regression groups passed | 15 | 15 |

This check used the real shared catalogue handlers in a controlled source tree. The original standalone catalogue has no generator manifest. A separate test created ten managed service directories with the 111 reviewed definitions and explicit local rules. It verified 3,571 restored files and 20 unchanged generation passes. That exercise cannot establish the history of ten independently edited service directories. The evidence includes `platform/reference/catalogue-upgrade/catalogue-verification.md`, `live-verification.md` and `verification.md`.

### Generate a complete copy of the source project

Open the service workspace and choose **Operations → Generate source**. Select all 11 services, preview the changes and choose **Publish a separate copy**. Select an empty local destination. Confirm the source identity, service list and change count before publishing. Reopen the new workspace and preview generation again.

On the controlled workspace this action retained 3,363 inputs and generated all 742 missing outputs. They comprised 410 Go implementation files, 255 test files and 77 guides or protocol files. All 4,105 output paths matched the independent CLI run in content and permissions. The new console session recovered 11 services, 122 module IDs and 360 requirements. Its next preview found zero changes. The service builds and the separate post-generation checks exercised both the catalogue and the pilot.

The input includes the authored policies, handlers, runtime support and launchers. Keep these files in the source workspace. Design JSON alone cannot recover them. The local copy preserves original test literals. A shareable ZIP has independent safety checks.

The generation comparison and copy receipts are in `platform/reference/catalogue-generation/verification.md` and `platform/reference/catalogue-generation-copy/unchanged-browser.json`.

### Rebuild missing framework files

If the workspace also lacks framework files, use **Project tools → Upgrade framework** inside each service. Review the proposed files for that service and its backup destination before confirming. After all services have been upgraded, run **Generate source** on the whole workspace to check for differences.

In a separate disposable copy, the starting tree contained 1,306 authored and configuration inputs. The eleven reviewed upgrades restored 2,057 runtime files and 742 generated outputs. All 4,105 source paths, file hashes and permissions matched the CLI reconstruction. The final workspace preview was empty. The 11 service identities, 37 domains, 122 module IDs and 360 requirements survived each save.

The 55 native commands took 43.972 seconds combined. Browser previews, confirmations and the final review took 157.904 seconds. A separate check read all eleven backup receipts and reconstructed the starting tree in a fresh directory in 65.347 seconds. All 1,306 original paths, hashes and modes matched. This verifies separate recovery. In-place framework rollback remains untested here.

### Export and recover reviewed service source

Use the workspace source export when you need the authored handlers as well as the generated definitions. The original controlled copy failed its export check on two literal test values. No archive was issued. A private copy replaced those two values with test names, retained the negative assertions and included the reviewed project definition. The safety check remained enabled.

Both exports of that revision produced the same ZIP bytes. A new console session reopened all 11 services, 122 module IDs, 37 domains and 360 requirement declarations. The export scrubbed 55 examples in 22 guides. Regeneration restored 11 generated guides, then a second pass found zero changes. The local comparison ran 280 selected tests in the shared application and 124 in the largest separate service. A separate GUI save and recovery restored all 4,106 pre-save paths, contents and modes.

An explicit cancellation produced no download. After a separate interruption, a fresh console confirmed cancellation before starting a new review. The package carries reviewed source. It requires separate database, identity, storage and deployment setup. A design alone cannot recreate hand-written service logic.

The second export check started from the 4,105-file copy without the extra project definition. Only two approved test literals were replaced, using synthetic values in a separate working copy. Its ZIP contained exactly 4,105 paths. Of these, 4,083 matched byte for byte and 22 Markdown guides contained the expected 55 example substitutions. A fresh host reopened the extracted workspace. Its preview identified 11 guides to regenerate. Cancelling the preview left every extracted file unchanged. The original source continues to fail the same export check.

## Reading the evidence

The local handoff places the following files under `platform/reference/`. The repository contains no customer archive or service credentials.

| File | What to check |
| --- | --- |
| `service-results.csv` | Both layouts, service ownership and all 144 build, test and vet results |
| `module-map.csv` | All 233 module occurrences across the two layouts |
| `operation-results.csv` | 360 distinct operation IDs, routes, authorization outcomes and scenarios |
| `generation.json` | Source counts, generator fingerprint, reopen results and CLI comparisons |
| `catalogue-recheck.json` | Role isolation, response counts and database restart |
| `pilot-upgrade.json`, `pilot-after-upgrade.json` | Protected authored files, repeat generation and pilot restart |
| `catalogue-workspace/verification.md` | Original export refusal, screened copy, independent reopens, repeat export, recovery and cancellation |
| `catalogue-generation-copy/verification.md` | Separate-copy receipts and the 4,105-entry export comparison |
| `catalogue-generation-runtime/verification.md` | Reconstruction from 1,306 inputs, 11 backup receipts and recovery timings |
| `reproduce/README.md` | Private fixture prerequisites, input hash checks and replay commands |

For a design-only rerun, use the authorized read-only source with [reference-model.cjs](../scripts/gui-live/reference-model.cjs) and [reference-run.cjs](../scripts/gui-live/reference-run.cjs). Set `KIMEPOP_REFERENCE` and `KIMEPOP_GO` to absolute paths and set `TMPDIR` to a fresh private directory outside the input. Run `node scripts/gui-live/reference-run.cjs` with Chromium and project dependencies available. Keep the scratch directory private. It contains the generated archives. A changed input or generator requires a new comparison.
