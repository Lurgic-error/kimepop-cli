import { publicName } from "./public-field-name.mjs";
import { el, icon, button, picker, panel, label, input, modal, workflowState } from "./ui.js";
import { operation } from "./project-model.mjs";
import { databases, types } from "./design.mjs";
import { formulaSource } from "./domain.mjs";

const when = (value) => value && new Date(value).toLocaleString();
const labels = {
  unconfigured: "Unconfigured", untested: "Untested", testing: "Testing…", reachable: "Reachable",
  failed: "Failed", authentication: "Sign-in failed", missing: "Database not found", restricted: "Insufficient permission",
  unreachable: "Unreachable", stale: "Check expired", unchecked: "Not checked", compared: "Compared",
  incompatible: "Incompatible history or drift", "requires-review": "Review required",
  applied: "Applied", "rolled-back": "Rolled back",
};
export function profileFacts(name, evidence = {}) {
  const known = evidence.state === "reachable";
  const fact = (label, value, note = "") => el("div", { class: "db-fact" },
    el("dt", {}, label), el("dd", {}, el("strong", {}, value), note ? el("span", {}, note) : null));
  const permission = evidence.read === "restricted" ? "Read permission denied"
    : evidence.read === "uninitialized" ? "No managed schema" : "";
  const tested = evidence.testedAt ? "Last successful test · " + when(evidence.testedAt) : "";
  return el("dl", { class: "db-facts" },
    fact("Selected profile", name, evidence.database || ""),
    fact("Connection test", labels[evidence.reason || evidence.state] || "Untested", [permission, tested].filter(Boolean).join(" · ")),
    fact("Schema comparison", evidence.comparison === "failed" ? "Check incomplete" :
      labels[evidence.comparison] || "Not checked", when(evidence.comparedAt)),
    fact("Apply permission", labels[evidence.apply] || "Not checked", known && evidence.apply === "requires-review"
      ? "Each migration needs a separate review." : ""),
  );
}

function summaryFields(fields) {
  return fields.map(({ name, direction }) =>
    name + (direction === "DESC" ? " ↓" : direction === "ASC" ? " ↑" : ""));
}

// Project public declarations once for the dictionary. Never copy a spec,
// default, expression value, grant, physical identifier or relationship to a
// different owner into these rows. Ambiguous names have no safe destination.
export function dictionaryFields(design) {
  const unique = (values) => {
    const found = new Map();
    for (const value of values) found.set(value.name, found.has(value.name) ? null : value);
    return [...found.values()].filter(Boolean);
  };
  const modules = unique(design.modules.filter((m) => (m.service || design.name) === design.name))
    .filter((m) => m.domain !== "iam" && !m.iam && !m.behavior?.contextPolicy && !m.accessRules?.length &&
      m.name.split("/").every(publicName) &&
      !(m.lockedViews?.includes("indexes") && m.lockedViews.includes("permissions")));
  const incoming = new Map(modules.map((m) => [m.name, []]));
  const rows = new Map();
  function connect(input, result, role, use) {
    if (!input || !result) return;
    result.uses.push({ name: input.name, detail: role });
    input.usedBy.push({ name: result.name, detail: use });
  }
  for (const m of modules) {
    const local = (name) => rows.get(m.name + "." + name);
    function visit(fields, parent, depth = 0) {
      if (!Array.isArray(fields) || depth > 8) return;
      for (const f of unique(fields)) {
        if (!publicName(f.name) || !types.includes(f.type) || ["secret", "encrypted"].includes(f.type) ||
          f.sensitive || f.options?.sensitive || f.inList === false || f.options?.inList === false ||
          m.lockedColumns?.includes(f.name) ||
          !formulaSource(f, m)) continue;
        const name = (parent?.name || m.name) + "." + f.name;
        const targets = ["ref", "polymorphicRef", "objectId"].includes(f.type) && typeof f.arg === "string"
          ? [...new Set(f.arg.split(",").map((s) => s.trim()).filter((s) => incoming.has(s)))] : [];
        const detail = [
          f.type, f.array && "Array", f.required ? "Required" : "Optional",
          targets.length && "→ " + targets.join(", "),
          f.options?.unique ? "Unique" : f.options?.index && "Indexed",
        ].filter(Boolean).join(" · ");
        const row = {
          name, module: m.name, detail, targets, incoming: incoming.get(m.name),
          nested: [], uses: [], usedBy: [], indexes: [],
        };
        rows.set(name, row);
        for (const target of targets) incoming.get(target).push({ name, detail: f.array ? "Reference list" : "Reference" });
        if (parent) {
          row.uses.push({ name: parent.name, detail: "Parent object" });
          parent.nested.push({ name, detail });
        }
        if (f.type === "object") visit(f.properties, row, depth + 1);
      }
    }
    visit(m.fields);
    for (const f of m.fields) {
      const row = local(f.name);
      if (!row) continue;
      if (f.options?.scope) connect(local(f.options.scope), row, "Numbering scope", "Numbered by this field");
      if (f.options?.within) connect(local(f.options.within), row, "Matching field", "Reference match");
    }
    if (!m.lockedViews?.includes("formulas")) {
      for (const [name, formula] of Object.entries(m.behavior?.computed || {})) {
        if (!Array.isArray(formula?.args)) continue;
        const inputs = [...new Set(formula.args)].map(local);
        if (inputs.every(Boolean))
          for (const input of inputs) connect(input, local(name), "Formula input", "Calculated field");
      }
    }
    if (!m.lockedViews?.includes("indexes")) {
      for (const index of m.behavior?.indexes || []) {
        const columns = Object.entries(index.fields || {});
        if (!columns.every(([name, direction]) => local(name) && [1, -1].includes(direction))) continue;
        const detail = columns.map(([name, direction]) => name + (direction === 1 ? " ascending" : " descending")).join(" → ");
        for (const [name] of columns) local(name).indexes.push({
          name: index.options?.unique ? "Unique index" : "Composite index", detail,
        });
      }
    }
  }
  return [...rows.values()];
}

// Only metadata alongside the exact same compiler operation can label a row.
// Older CLIs retain their full statement, with best-effort descriptive labels.
export function describeOperation(service, sql, data) {
  const row = operation(service, sql);
  if (data?.sql !== sql) return { ...row, origin: "Unclassified" };
  const fields = summaryFields(data.fields || []);
  const verb = data.unique ? "Create unique index" : data.operation;
  const module = data.module || "Shared";
  const detail = fields.join(", ") || data.object || data.table;
  const qualified = /field/i.test(verb) && detail && !detail.startsWith(module+".")
    ? module+"."+detail : detail;
  const label = [service, module, verb, qualified].filter(Boolean).join(" · ");
  return { ...row, ...data, label, module, verb, fields, origin: data.origin === "declared" ? "Declared" : "Generated" };
}

export function expandedOperation(row, open) {
  const unique = row.verb === "Create unique index";
  const indexed = row.verb === "Create index" || unique;
  const leading = indexed && row.fields.length > 1 && / [↑↓]$/.test(row.fields[0])
    ? row.fields[0].slice(0, -2) + " is the leading column. Check queries that filter or sort by it first. "
    : "";
  const reason = unique ? "Resolve duplicate values for the indexed columns before creating this unique index."
    : indexed ? "Review table size and expected write traffic before building this index."
    : row.verb === "Update constraint" ? "Verify required values, references and dependent records before applying."
    : "Review dependent definitions and any required backfill before applying.";
  const fact = (label, value) => value ? el("div", { class: "db-fact" }, el("dt", {}, label), el("dd", {}, value)) : null;
  const source = row.origin === "Declared" ? "Declared in the saved schema"
    : row.origin === "Generated" ? "Generated from the saved schema" : "Saved revision or earlier compiler";
  // Keep the compact visual representation, but give native disclosure
  // controls a name that does not depend on how symbols are pronounced.
  const spoken = row.label.replaceAll(" ↑", " ascending").replaceAll(" ↓", " descending");
  const heading = el("summary", { "aria-label": spoken === row.label ? undefined : spoken },
    el("span", {}, row.label), icon("down"));
  return el("li", {}, el("details", {}, heading,
    el("dl", { class: "db-facts" },
      fact("Origin", source),
      fact("Storage", row.table || "Logical schema"),
      fact("Object", row.object),
      fact("Expression", row.expression),
      fact("Predicate", row.predicate),
      fact("Uniqueness", indexed ? (unique ? "Unique" : "Non-unique") : null),
      fact("Depends on", row.dependsOn?.join(", ")),
    ),
    el("p", {}, row.risk + " · " + leading + reason),
    el("p", {}, "Lock duration is unknown. Verify a restorable backup, preserve revision order and pause writes. Restore to a separate copy if rollback is unsafe."),
    el("pre", { class: "schema-diff", tabindex: 0, "aria-label": "Compiler operation" }, row.sql),
    open ? el("p", {}, button("Open " + row.module, "arrow", open)) : null,
  ));
}

// Describe the same scope reviewed by /fields/revision. A newly created
// revision is a filesystem change, even if the database transaction aborts.
export function revisionSafety(design, plan) {
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  const storage = design.runtime === "go" && (driver === "sqlite" || driver === "postgres");
  const offline = plan.kind === "source";
  const rollback = plan.kind === "rollback";
  const restricted = plan.applyPermission === "restricted";
  const file = offline ? "Create one revision file. No database transaction runs."
    : restricted ? "This account can inspect the plan. It cannot apply it or write a file from this review."
    : rollback ? "The revision file stays in the project. Restore the matching source after rollback."
    : plan.name ? "The new file is saved first, outside the database transaction. It stays if the database write fails."
    : "Apply the pending revision files in order. Each file stays in the project.";
  const transaction = storage
    ? "Kimepop groups schema changes and revision history in one database transaction."
    : "Kimepop groups record checks and revision history in one database transaction. Manage physical indexes separately.";
  const locks = storage && driver === "postgres"
    ? "The transaction takes a share lock on kp_records. Writes can wait until it finishes."
    : driver === "mongodb"
    ? "Use a replica set or a sharded cluster with transaction support."
    : "Other writes may have to wait. Pause writers before making changes.";
  const failure = offline ? "Review the saved file against each target database before applying it."
    : restricted ? "Ask the database owner to review permissions before proceeding."
    : "An aborted transaction leaves its database changes unapplied. If the response is lost, use Check status and verify revision history before retrying.";
  const fact = (name, value) => el("div", { class: "db-fact" }, el("dt", {}, name), el("dd", {}, value));
  return el("details", { class: "revision-safety" },
    el("summary", {}, el("span", {}, "Transaction and recovery"), icon("down")),
    el("dl", { class: "db-facts" },
      fact("Revision file", file),
      fact((databases[driver] || "Database") + (offline ? " during a later apply" : ""), transaction),
      fact(driver === "mongodb" ? "Requirement" : "Locks", locks),
      fact(offline ? "Next step" : "Recovery", failure),
    ),
  );
}

const note = (text) => el("p", { class: "data-note" }, text);
const actions = (...children) => el("div", { class: "data-actions" }, ...children);

const comparisons = {
  matched: ["success", "Saved revisions match", "The saved revision files match the applied history. Stored records passed the saved checks."],
  changes: ["empty", "Source changes to review", "The saved source has changes beyond the last revision file. Review the changes and verify a backup before applying them."],
  pending: ["empty", "Pending revisions", "Review unapplied files in order using their matching source. Verify a backup first."],
  "pending-changes": ["error", "Pending revisions need matching source", "Restore the source for the next pending revision. Review it before creating another file."],
  history: ["error", "Migration history conflict", "Check the selected database and restore the original revision files. Avoid rewriting applied history."],
  drift: ["error", "Catalog check failed", "The migration checker reported drift. Verify catalog access and compare managed objects with the last applied revision before repairing them."],
  "index-drift": ["error", "Physical indexes differ", "A required index is missing or its definition changed. Check the saved declarations and database profile before planning a repair."],
  "indexes-pending": ["empty", "Indexes awaiting installation", "Saved declarations have no installation record or matching physical index. Review the index changes before installing them."],
  incomplete: ["unknown", "Index check incomplete", "Saved revisions match. Some physical definitions could not be verified. Review the generated model and the database catalog."],
  source: ["error", "Incompatible source changes", "Compare field types and removals with the previous source. Plan a separate reviewed data migration and a verified backup."],
  backfill: ["error", "Stored values need a backfill", "Review the affected fields and preview corrections before applying a new revision."],
  numbering: ["error", "Numbering needs a backfill", "Check the number register and preview existing numbers before migration."],
  duplicates: ["error", "Duplicate values block uniqueness", "Review the index fields and resolve duplicate values before trying again."],
  restricted: ["error", "Read permission required", "Check access to the saved project's managed tables with the database administrator."],
  uninitialized: ["empty", "Managed schema unavailable", "Check the selected profile and the initial schema. A missing table does not prove the database is empty."],
  connection: ["error", "Connection not verified", "Check the selected database, account and network before comparing again."],
  unknown: ["unknown", "Comparison incomplete", "The check could not verify compatibility. Check the connection, CLI and project dependencies."],
};

// The draft stays in the browser. The host always derives the saved source,
// profile and history from their own revision-bound context.
export function versionComparison(ctx, state) {
  const { workspace, design, signal, persisted, go, request } = ctx;
  const trigger = button("Compare versions", "db", open);
  trigger.dataset.returnKey = "compare-versions";
  return trigger;

  function open() {
    if (signal.aborted) return;
    trigger.focus({ preventScroll:true });
    const content = el("div", { class:"dictionary-stack" });
    const dialog = modal("Schema comparison", el("div", { class:"dictionary-detail" }, content));
    dialog.classList.add("domain-form", "domain-drawer", "dictionary-drawer", "version-comparison");
    const close = () => dialog.close();
    signal.addEventListener("abort", close, { once:true });
    dialog.addEventListener("close", () => signal.removeEventListener("abort", close), { once:true });
    const route = (title, glyph, visit) => button(title, glyph, () => {
      if (signal.aborted || !dialog.open) return;
      close();
      trigger.focus({ preventScroll:true });
      visit();
    });
    const selected = state.profiles.find((p) => p.id === state.active)?.name || "Project environment";
    const target = [design.name, selected, state.connection?.database].filter(Boolean).join(" · ");
    function draftSummary() {
      if (persisted) return { label:"No pending edits" };
      const paths = (snapshot) => new Map(dictionaryFields(snapshot).map((f) => [f.name, f]));
      const original = paths(workspace.design), current = paths(design);
      const modules = new Set();
      let added = 0, removed = 0, edited = 0;
      for (const [name, row] of current) {
        if (!original.has(name)) added++;
        else if (original.get(name).detail !== row.detail) edited++;
        else continue;
        modules.add(row.module);
      }
      for (const [name, row] of original) if (!current.has(name)) {
        removed++;
        modules.add(row.module);
      }
      const owners = modules.size === 1 ? design.modules.filter((m) =>
        modules.has(m.name) && (m.service || design.name) === design.name) : [];
      return {
        owner: owners.length === 1 ? owners[0] : null,
        label: added || removed || edited
          ? "Draft excluded · Public fields · " + added + " added · " + removed + " removed · " + edited + " edited"
          : "Draft excluded · No visible field path or type changes",
      };
    }
    const row = (key, value) => el("div", {class:"db-fact"}, el("dt", {}, key), el("dd", {}, value));
    const retry = button("Compare again", "refresh", compare);
    async function compare() {
      content.replaceChildren(workflowState("loading", "Comparing saved versions…", target));
      const current = () => !signal.aborted && dialog.open && trigger.isConnected;
      let result;
      try {
        result = await request("/fields/revision", {
          revision:workspace.revision, settings:state.revision, wholeProject:true, compareOnly:true,
        });
        if (result.kind !== "comparison" || result.id || !Object.hasOwn(comparisons, result.finding))
          throw Error();
      } catch (e) {
        if (current()) content.replaceChildren(
          workflowState("error", "Comparison unavailable",
            e.httpStatus ? e.message : "Check the local host and reload the saved project before comparing again."),
          actions(route("Check connection", "db", () => go("connections")), retry),
        );
        return;
      }
      if (!current()) return;
      const count = (amount, noun) => amount + " " + noun + (amount === 1 ? "" : "s");
      const draft = draftSummary();
      const source = result.sourceRevisions == null ? "Not verified" :
        !result.sourceRevisions ? "No revision files · " + count(result.sourceChanges, "baseline change") :
        count(result.sourceRevisions, "revision file") + " · " + count(result.sourceChanges, "later change");
      const versions = result.applied == null ? "Not verified" :
        result.applied + " applied · " + result.pending + " pending";
      const observed = result.records == null ? "Not verified" : count(result.records, "record") + " checked";
      const physical = result.physical;
      const owner = physical?.module && persisted && design.modules.find((m) =>
        m.name === physical.module && (m.service || design.name) === design.name);
      const links = [];
      if (owner && ctx.allowedView("indexes")) links.push(route("Review indexes", "table", () =>
        go("indexes", owner.name, ctx.moduleParams(owner))));
      if (ctx.allowedView("schema")) links.push(route("Open schema", "workflow", () =>
        draft.owner ? go("schema", draft.owner.name, ctx.moduleParams(draft.owner)) : go("schema")));
      if (["history", "restricted", "unknown", "connection", "drift", "uninitialized", "index-drift", "incomplete"].includes(result.finding))
        links.push(route("Check connection", "db", () => go("connections")));
      if (persisted && result.finding === "backfill")
        links.push(route("Review fields", "table", () => ctx.schemaMigration()));
      if (persisted && result.finding === "numbering")
        links.push(route("Backfill numbers", "sequence", ctx.backfill));
      if (persisted && ["changes", "pending"].includes(result.finding))
        links.push(route("Review schema", "workflow", () => ctx.schemaMigration(false, "revision")));
      content.replaceChildren(
        workflowState(...comparisons[result.finding]),
        el("div", {class:"dictionary-context"}, el("h3", {}, target), note("Read-only · " + when(result.reviewedAt))),
        el("dl", {class:"db-facts"},
          row("Intended draft", draft.label), row("Saved source", source), row("Revision history", versions),
          row("Observed database", observed),
          physical && row("Storage layout", physical.layout === "matched" ? "Matched" :
            physical.layout === "different" ? "Different" : "Not verified"),
          owner ? row("Affected module", owner.name) : null,
          physical?.matched != null ? row("Physical indexes",
            physical.matched + " matched · " + physical.missing + " missing · " +
            physical.different + " changed · " + physical.pending + " pending installation" +
            (physical.partial ? " · Partial coverage" : "")) : null,
          row("Apply permission", labels[result.applyPermission] || "Not verified")),
        note("No approval issued. Check references separately. " + (physical?.matched != null
          ? "Only supported public indexes are checked. " : design.runtime === "node"
            ? "Review physical indexes separately. " : "") + "Lock duration for a future migration is unknown."),
        actions(...links, retry),
      );
    }
    compare();
  }
}
const indexState = { verified: "Definition matched", missing: "Not found", invalid: "Invalid", different: "Definition differs" };
const indexColumns = (index) => index.columns.map(({field, direction}) =>
  field + (direction === 1 ? " ascending" : " descending")).join(", ");
const observation = (result) => note("Observed " + when(result.stats.observed) + " · Database statistics reset " +
  (when(result.stats.reset) || "unknown") + ". Individual counters can reset separately. Low scans do not establish redundancy.");

function planSteps(result) {
  return result.nodes.map((node) => note(
    ["Level " + (node.depth + 1), node.kind, node.index, (node.rows ?? "—") + " estimated rows", "Cost " + (node.cost ?? "—")]
      .filter(Boolean).join(" · ")));
}

function savedIndexes(data, result, filter, inspect) {
  if (!result.indexes.length) {
    data.append(workflowState("empty", "No saved public indexes",
      "No eligible declarations were found in this module. Save a public index in the module designer to inspect it here."));
    return;
  }
  const query = input(filter.text, { type:"search", "aria-label":"Search saved indexes", placeholder:"Search", title:"Field or index", maxlength:128 });
  const list = el("div", { class:"data-list saved-indexes inspection-items" });
  const show = () => {
    filter.text = query.value;
    const term = filter.text.toLowerCase().trim();
    const rows = result.indexes.filter(i => (indexColumns(i) + " " + i.name).toLowerCase().includes(term));
    list.replaceChildren(...rows.map((i) => {
      const columns = indexColumns(i);
      const check = button("Check", "search", () => {
        filter.name = i.name;
        filter.offset = check.getBoundingClientRect().top;
        inspect("index-check", 0, i.name);
      });
      check.setAttribute("aria-label", "Check " + columns + " · " + i.name);
      if (i.name === filter.name) filter.returnTo = check;
      return el("div", {class:"data-row"}, el("div", {}, el("strong", {}, columns),
        note([i.unique ? "Unique" : "Non-unique", indexState[i.state], (i.scans ?? "—") + " scans"].join(" · ")),
        el("code", {}, i.name)), check);
    }));
    if (!rows.length) list.append(workflowState("empty","No matching indexes","Try a different field or clear the search."));
  };
  query.oninput = show;
  show();
  data.append(note((result.limited ? "First 128" : result.indexes.length) + " saved public " +
    (result.indexes.length === 1 ? "index" : "indexes") +
    ". Check for duplicate keys and estimate a lookup. Usage requires a matching database definition."), observation(result), query, list);
  if (filter.name) {
    const target = filter.returnTo || query;
    if (!filter.returnTo) data.append(note("The selected index is no longer in this list."));
    target.focus({ preventScroll:true });
    const main = target.closest("main");
    if (main) main.scrollTop += target.getBoundingClientRect().top - filter.offset;
    target.scrollIntoView({ block:"nearest" });
    delete filter.name;
    delete filter.returnTo;
    return true;
  }
}

function savedCheck(result, runtime, inspect) {
  const item = result.candidate;
  const fact = (label, value) => el("div", {class:"db-fact"}, el("dt", {}, label), el("dd", {}, value ?? "—"));
  const risk = result.duplicates ? "Duplicate keys would block uniqueness. Resolve conflicts before migration."
    : "No duplicates observed in the checked rows. A full migration review is still required.";
  return [
    el("strong", {}, indexColumns(item)),
    note([item.unique ? "Unique" : "Non-unique", indexState[item.state], item.name].join(" · ")),
    actions(button("Back to saved indexes", null, () => inspect("indexes")),
      button("Check again", "refresh", () => inspect("index-check", 0, item.name))),
    note((result.complete ? "All rows at the time of this check. " : "Only the first 10,000 rows by ID were checked. ") + risk),
    el("dl", {class:"db-facts"}, fact("Rows checked", result.checked), fact("Missing or null keys", result.missing),
      fact("Duplicate groups", result.duplicateGroups), fact("Rows in duplicate groups", result.duplicates)),
    note(runtime === "go" ? "PostgreSQL skips incomplete keys when checking this index for uniqueness."
      : "The document index treats missing and null values as the same key."),
    el("strong", {}, "Lookup estimate"),
    note("Query not executed. EXPLAIN estimates a lookup using synthetic values for all indexed columns. Costs are relative, not elapsed time."),
    ...planSteps(result),
  ];
}

function savedReferences(data, result, filter, inspect) {
  const native = result.kind === "foreign-key";
  if (!result.references.length) {
    data.append(workflowState("empty", "No eligible references",
      native ? "Choose a public, single-value link with a saved foreign key. Links allowing target deletion use application checks."
        : "Choose a module with a saved, public, single-value reference to another record in this service."));
    return;
  }
  const query = input(filter.text, {type:"search", "aria-label":"Search references", placeholder:"Field or module", maxlength:128});
  const list = el("div", {class:"data-list inspection-items"});
  function show() {
    filter.text = query.value;
    const term = query.value.trim().toLowerCase();
    const refs = result.references.filter(f => (f.field + " " + f.target).toLowerCase().includes(term));
    list.replaceChildren(...refs.map(f => {
      const check = button("Check", "search", () => {
        filter.field = f.field;
        filter.offset = check.getBoundingClientRect().top;
        inspect("reference-check", 0, f.field);
      });
      check.setAttribute("aria-label", "Check " + f.field + " against " + f.target);
      if (filter.field === f.field) filter.returnTo = check;
      return el("div", {class:"data-row"}, el("div", {}, el("strong", {}, f.field + " → " + f.target),
        note(f.required ? "Required" : "Optional")), check);
    }));
    if (!refs.length) list.append(workflowState("empty", "No matching references", "Try a different field or module."));
  }
  query.oninput = show;
  show();
  data.append(note(native ? "Compare a saved foreign key with its installed PostgreSQL constraint. This check reads schema metadata only."
    : (result.limited ? "First 128 public references. " : "") +
    "Check one saved relationship for missing targets. Both modules must have 5,000 records or fewer. IDs and values stay in PostgreSQL."),
    query, list);
  if (!filter.field) return;
  const target = filter.returnTo || query;
  if (!filter.returnTo) data.append(note("The selected reference is no longer in this list."));
  target.focus({preventScroll:true});
  const main = target.closest("main");
  if (main) main.scrollTop += target.getBoundingClientRect().top - filter.offset;
  target.scrollIntoView({block:"nearest"});
  delete filter.field;
  delete filter.returnTo;
  return true;
}

function referenceResult(result, inspect) {
  const label = el("strong", {}, result.field + " → " + result.target + (result.required ? " · Required" : " · Optional"));
  const controls = actions(button("Back to references", null, () => inspect("references")),
    button("Check again", "refresh", () => inspect("reference-check", 0, result.field)));
  if (result.kind === "foreign-key") {
    const outcomes = {
      matched: ["success", "Foreign key verified", "The columns, target and rules for updates and deletions match the saved definition. PostgreSQL has validated the active constraint."],
      missing: ["error", "Foreign key missing", "The column exists without a foreign key. Check pending migrations and review a repair with the database owner."],
      different: ["error", "Foreign key differs", "The installed column or key differs from the saved definition. Compare the source and migration history before making changes."],
      unvalidated: ["error", "Foreign key not validated", "Existing rows may contain missing targets. Ask the database owner to review the data and validate the constraint."],
      inactive: ["error", "Foreign key inactive", "The declaration matches, but its enforcement is incomplete. Ask the database owner to review the constraint and triggers."],
    };
    const state = outcomes[result.state] || ["unknown", "Foreign key not verified",
      "Check table access and the current migration. The available metadata does not establish a single foreign key."];
    return [label, controls, workflowState(...state), note("Observed " + when(result.observedAt) + ". Schema only. No records changed.")];
  }
  if (!result.complete) return [label, controls, workflowState("unknown", "Reference status unknown",
    result.reason === "limit" ? "A module exceeds the 5,000-record limit. Request a complete check from your database administrator."
      : "Some target IDs are missing, invalid or duplicated. Review the target module before checking again.")];
  const risk = result.orphans || result.invalid || (result.required && result.missing);
  const title = !result.checked ? "No records to check" : result.orphans ? "Missing targets"
    : result.invalid ? "Invalid reference values" : risk ? "Missing required references" : "No missing targets";
  const status = workflowState(!result.checked ? "empty" : risk ? "error" : "success", title,
    risk ? "Review the affected relationship with an authorized record administrator, then check again."
      : "Checks stored links for existence only. Archived targets may still exist.");
  const fact = (name,value) => el("div",{class:"db-fact"},el("dt",{},name),el("dd",{},value));
  return [label, controls, status,
    el("dl",{class:"db-facts"},fact("Rows checked",result.checked),fact("Matched",result.matched),
      fact("Target not found",result.orphans),fact("Not set",result.missing),fact("Invalid value",result.invalid)),
    note("Observed " + when(result.observedAt) + ". No records changed.")];
}

// These controls request fixed projections. The server derives the target,
// claims, field allowlist, SQL and role checks on each request independently.
export function databaseInspector({ design, signal, workspace, state, call, go }) {
  const connection = state.connection;
  const ready = connection?.state === "reachable" && connection.read === "available" && !!connection.proof;
  const test = button("Check connection", "db", () => go("connections"));
  if (!ready) return panel("PostgreSQL inspection", "db", test, el("div", { class: "body" },
    note(connection?.read === "restricted" ? "This profile lacks read permission for the managed schema."
      : connection?.read === "uninitialized" ? "This target has no managed schema to inspect."
      : "Test the selected profile before inspecting the saved schema or masked rows.")));
  let moduleName = "", sequence = 0, indexFilter = {text:""}, referenceFilter = {text:""};
  const choices = Object.fromEntries(design.modules
    .filter((m) => m.domain !== "iam" && !m.name.includes("/")).map((m) => [m.name, m.name]));
  const data = el("div", { class: "inspection-result" });
  const select = picker("Inspect module", choices, "", (value) => {
    sequence++;
    moduleName = value;
    data.replaceChildren();
    indexFilter = {text:""};
    referenceFilter = {text:""};
    browse.disabled = explain.disabled = review.disabled = references.disabled = !value;
  });
  const inspect = async (operation, page = 0, index = "") => {
    const current = ++sequence;
    const rows = operation === "rows";
    const plan = operation === "plan";
    const saved = operation === "indexes" || operation === "index-check";
    const links = operation === "references" || operation === "reference-check";
    if (!saved) indexFilter = {text:""};
    if (!links) referenceFilter = {text:""};
    const currentView = () => !signal.aborted && current === sequence && data.isConnected;
    data.replaceChildren(workflowState("loading",
      rows ? "Reading masked rows…" : plan ? "Preparing estimates…" : saved ? "Checking indexes…"
        : links ? "Checking references…" : "Reading schema…", connection.database));
    const access = { source: workspace.revision, proof: connection.proof };
    try {
      const result = rows ? await call("inspect", { ...access, moduleName, page })
        : await call("catalog", { ...access, operation, ...((plan || saved || links) && {module: moduleName}),
          ...(index && (links ? {field:index} : {index})) });
      if (!currentView()) return;
      const title = el("h3", { tabindex:-1 }, [result.database, result.table, rows || plan || saved || links ? moduleName : "Schema and usage"]
        .filter(Boolean).join(" · "));
      data.replaceChildren(title);
      if (rows) {
        const prev = button("Previous page", null, () => inspect(operation, page - 1));
        const next = button("Next page", null, () => inspect(operation, page + 1));
        prev.disabled = !page;
        next.disabled = !result.more || page >= 399;
        data.append(note("Page " + (page+1) + " · Values masked. Only public field names" +
          (state.runtime === "go" ? " and row versions" : "") + " are shown. The first 10,000 rows are available."),
          actions(prev, next));
        if (!result.rows.length) data.append(workflowState("empty", "No records on this page", "No rows were returned for this module."));
        for (const [i, row] of result.rows.entries())
          data.append(note((page*25+i+1) + ". " + (row.version == null ? "" : "v" + row.version + " · ") +
            (row.present.join(", ") || "No public fields present")));
      } else if (plan) {
        data.append(note("Query not executed. EXPLAIN estimates the standard ordered read of up to " +
          result.limit + " rows. Planner costs are relative, not elapsed time."));
        data.append(...planSteps(result));
      } else if (operation === "indexes") {
        if (savedIndexes(data, result, indexFilter, inspect)) return;
      } else if (operation === "index-check") {
        data.append(...savedCheck(result, state.runtime, inspect));
      } else if (operation === "references") {
        if (savedReferences(data, result, referenceFilter, inspect)) return;
      } else if (operation === "reference-check") {
        data.append(...referenceResult(result, inspect));
      } else {
        const query = input("", {type:"search", "aria-label":"Search indexes", placeholder:"Search", title:"Table or index", maxlength:128});
        const list = el("div", { class:"inspection-indexes" });
        const show = () => {
          const text = query.value.toLowerCase().trim();
          const indexes = result.indexes.filter((i) => (i.relation + " " + i.name).toLowerCase().includes(text));
          list.replaceChildren(...indexes.map((i) => note([i.relation, i.name, i.primary ? "Primary" : i.unique ? "Unique" : "",
            !i.valid ? "Invalid" : "", (i.scans ?? "—") + " scans"].filter(Boolean).join(" · "))));
          if (!indexes.length) list.append(note(text ? "No matching indexes." : "No managed indexes found."));
        };
        query.oninput = show;
        show();
        for (const mapping of result.mappings || []) {
          data.append(
            el("h4", {}, mapping.module + " · " + mapping.source),
            note("Source constraints · read only" + (mapping.join ? " · many-to-many join" : "")),
          );
          if (mapping.missing.length)
            data.append(workflowState("error", "Missing or inaccessible columns", mapping.missing.join(", ")));
          for (const c of mapping.columns)
            data.append(
              note(
                [c.name, c.type, c.required ? "Required" : "Nullable", c.hasDefault ? "Database default" : ""]
                  .filter(Boolean)
                  .join(" · "),
              ),
            );
          for (const k of mapping.keys)
            data.append(
              note(
                [
                  k.kind,
                  k.columns.join(", "),
                  k.partial ? "Partial" : "",
                  k.target,
                  k.relation,
                  k.onDelete && "Delete " + k.onDelete,
                  k.onUpdate && "Update " + k.onUpdate,
                  k.valid === false ? "Not validated" : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
            );
        }
        data.append(note("Managed tables · " + result.tables.map((t) => t.name).join(", ")),
          observation(result),
          note(result.limited ? "First 500 managed indexes" : result.indexes.length + " managed indexes"), query, list);
      }
      title.focus({ preventScroll:true });
      title.scrollIntoView({ block:"center" });
    } catch (e) {
      if (!currentView()) return;
      data.replaceChildren(workflowState("error", links ? "Reference status unknown" : "Inspection unavailable",
        e.httpStatus ? e.message : "Check the local connection.",
        [button("Retry inspection","refresh",()=>inspect(operation,page,index)), test]));
    }
  };
  const browse = button("Inspect masked rows", "table", () => inspect("rows"));
  const explain = button("Explain read query", "document", () => inspect("plan"));
  const review = button("Review saved indexes", "table", () => inspect("indexes"));
  const references = button("Review references", "workflow", () => inspect("references"));
  browse.disabled = explain.disabled = review.disabled = references.disabled = true;
  return panel("PostgreSQL inspection", "db", button("Inspect schema", "db", () => inspect("overview")),
    el("div", { class:"body" },
      note(connection.database + " · Read-only. Uses the saved service. The private console logs inspections without record values."),
      label("Inspect module", select), actions(browse, explain, review, state.canCheckReferences ? references : null), data));
}

// The compiler sees only an ordered candidate, never a connection string.
// A late answer must not describe a different column order or module.
export function indexPreview(ctx, database, describe) {
  const m = ctx.selected;
  const mongo = database === "mongodb";
  const output = el("div", { "aria-live":"polite" });
  const label = mongo ? "Preview index" : "Preview SQL";
  const run = button(label, "document", async () => {
    const selected = ++sequence;
    const { pairs, unique } = describe();
    const revision = ctx.workspace?.revision;
    const current = () => selected === sequence && !ctx.signal.aborted &&
      output.isConnected && m === ctx.selected && revision === ctx.workspace?.revision;
    run.disabled = true;
    output.replaceChildren(note("Preparing preview…"));
    try {
      const result = mongo ? { sourceOnly:true, sql:JSON.stringify({
        fields:Object.fromEntries(pairs), options:{unique},
      },null,2) } : await ctx.request("/index-preview", {
        runtime:ctx.profile.runtime, database, name:m.service || ctx.design.name, module:m.name,
        columns:pairs.map(([field,direction]) => ({field,direction})), unique,
        ...(ctx.workspace?.design.modules.some((item) => item.name === m.name) && { revision }),
      });
      if (!current()) return;
      if (!result.sourceOnly || !result.sql) throw Error();
      const preview = el("pre", {class:"index-sql",tabindex:0,"aria-label":mongo?"MongoDB declaration":"Index SQL"},result.sql);
      output.replaceChildren(note("Draft only · " + m.name + " · " + database +
        ". Existing indexes and duplicates are checked separately."), preview);
      preview.focus({preventScroll:true});
      preview.scrollIntoView({block:"center"});
    } catch (e) {
      if (current()) output.replaceChildren(workflowState("error", "Preview unavailable",
        e.httpStatus ? e.message : "Check the local console and request a new preview."));
    } finally { if (current()) run.disabled = false; }
  });
  let sequence = 0;
  return {
    element:el("div", {class:"index-candidate"},run,output),
    invalidate(duplicate) {
      sequence++;
      run.disabled = duplicate;
      output.replaceChildren();
    },
  };
}
