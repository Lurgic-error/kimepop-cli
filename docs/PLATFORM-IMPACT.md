# Review a service change before applying it

The **Architecture** and **Impact** screens share a project's service and contract definitions. Begin with the [four-view walkthrough](DESIGNER.md#try-the-four-views) and its [synthetic, 13-service design](../examples/designer/collaboration.json). For an existing checkout, open its workspace folder first. Select **Architecture** in the workspace to keep the source service boundaries available.

## Follow one dependency

1. Enter an operation name in **Filter relationships**. In the sample, choose **place** between **alpha** and **beta**, then **Contract impact**.
2. Check the heading. A field such as **beta / entry.rating** includes consumers of every explicitly mapped operation on that property. The parallel **place** and **reserve** calls count as one direct consumer, **alpha**, with two possible paths. If the selected contract has no field mapping, the first hop follows just that declaration. An unverified declaration cannot inherit the consumers of a verified one.
3. Expand a consumer to see which services and contracts form the path. Select a step to inspect its endpoints and use **Fit both**. **Back** restores the prior selection. **Impact only** shows hidden links in the trace. **Map filters** restores the previous search and visible scope.
4. To compare a field without a mapping, select **beta** in Impact. Choose **Trace module entry**, search for **label** and select **Trace entry.label**. An empty result means the model contains no proven mapping for this field. Check for missing mappings and unverified links before drawing a conclusion.
5. For a nested property, follow its dotted name, including each object or array property. The editor shows the owning service, module and full property path. An explicit rename preserves its identity. Removing and recreating a field with the same spelling creates a separate identity.

## Read the result

- A dependency goes from the caller to the provider, from a publisher to a subscriber, or from an identifier holder to its declared owner. **Impact** follows incoming dependencies. In particular, a publisher can depend on the subscriber's accepted contract. The **Events** view shows the direction of publication. A declared line by itself gives no evidence that a message was delivered.
- **Direct** lists services one hop from the selected provider. **Transitive** lists services reached through those consumers. After the scoped first hop, these are possible downstream effects at service level. Inspect each contract before classifying a change as breaking.
- The inspector counts distinct services. It keeps parallel operations on shortest paths and stops cycles. Each consumer shows up to 12 shortest paths on demand. A notice indicates additional paths. Long lists reveal entries in groups of 20.
- **Unverified links** includes proposed, disabled and unresolved operations. These stop traversal. **Missing mappings** identifies relationships that cannot establish the selected module or field. Neither list grants permissions, changes a database or enables delivery. **Source definition** identifies an enabled integration in source. Check **Activity** separately for runtime evidence.
- **Local indexes** shows eligible declarations and ordered fields. A change to an index alone does not establish an API change. Restricted or ambiguous declarations can be absent. Inspect the database's own index state separately.

## Review the proposed edit in a generated service

In a disposable generated workspace select a mapped provider field, then **Open** next to its qualified field name. Verify the owner before editing. Two services can have modules named `entry`.

1. Edit the field, choose **Advanced settings** and toggle **Indexed**. Use **Apply settings** and **Done**.
2. Search the schema for the field and choose **Inspect selection**. Inspect **Changes**, **Generated code** and **Migration plan**. A declaration can be withheld when a generated source is protected or ambiguous. Investigate the indicated source before editing it.
3. Compare saved and draft indexes. A document operation present in both reports is **Unchanged**, even if its original name begins with “Add”. A source-only plan has no live row counts, locks or installed-index evidence.
4. Close the inspector. Choose **Review changes** and expand the file comparison. For a preview, close the review without applying it. **Undo** removes the pending edit. Browser Back returns to the previous Impact selection and then the relationship filter.

Removing a dependency lists the named direct and transitive consumers and any parallel declarations retained. Cancel keeps the draft. **Remove from draft** changes the design only. Use **Undo** before generating or applying a reviewed source change. A reviewed source write and database migration each have their own recovery procedure. See [source inspection](PLATFORM-SOURCE-INSPECTOR.md) and [database comparison](PLATFORM-DATABASE-COMPARISON.md).

## Local checks

The browser suite generates a disposable Go workspace and a Node.js workspace, opens each extracted project, follows a provider mapping into a repeated module name, and checks an unchanged project manifest and both source revisions after review. It also tests unknown nested paths, filter and focus restoration, no-match search and narrowed trace views. The PostgreSQL setting in this scenario is for offline generation. No database is opened by the preview.

```sh
node --test --test-concurrency=1 tests/architecture-impact.cjs tests/designer-graph.test.js tests/source-impact-fields.cjs
for engine in chromium firefox webkit; do
  KIMEPOP_GUI_ENGINE="$engine" node --test --test-concurrency=1 \
    tests/browser/architecture-impact.cjs tests/browser/workspace-impact.cjs \
    tests/browser/architecture-layout.cjs tests/browser/architecture-views.cjs \
    tests/browser/designer-journey.cjs
done
```

Use the checkout's browser dependencies and an up-to-date local `KIMEPOP_GO` executable. `KP_EVIDENCE` optionally names an existing private directory for synthetic screenshots. The [map measurements](PLATFORM-PERFORMANCE.md#service-map-interactions-with-the-same-project-files) describe the 100-service local stress test.
