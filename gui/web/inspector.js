import { button, el, icon, modal, notify, picker, closePicker } from "./ui.js";
import { specificationComparison } from "./module-compare.js";
import { baselineModule, declarations, fieldSettings, moduleNaming, referenceDetails, serviceDesign } from "./design.mjs";

const labels = {
  definition: "Definition",
  changes: "Changes",
  code: "Generated code",
  references: "References",
  indexes: "Indexes and API",
  cli: "CLI declaration",
  sql: "Migration plan",
};
const label = (name) =>
  ({
    index: "Indexed",
    unique: "Unique",
    required: "Required",
    array: "Array",
    arg: "Type settings",
    min: "Minimum",
    max: "Maximum",
    onDelete: "On delete",
    onArchive: "On archive",
  })[name] || name.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());
const heading = (title) => el("h3", {}, title);
const note = (message) => el("p", {}, message);
const display = (value) =>
  value == null || value === ""
    ? "—"
    : typeof value === "boolean"
      ? value
        ? "Yes"
        : "No"
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
const facts = (entries) =>
  el(
    "dl",
    { class: "si-facts" },
    ...entries.map(([key, value]) => el("div", {}, el("dt", {}, key), el("dd", {}, display(value)))),
  );
function excerpt(title, content) {
  const code = el("pre", { tabindex: 0, "aria-label": title }, content);
  const copy = button(
    "Copy " + title.toLowerCase().replace(/\b(cli|sql)\b/g, (abbr) => abbr.toUpperCase()).replace(/\bmongodb\b/, "MongoDB"),
    "copy",
    async () => {
      try {
        await navigator.clipboard.writeText(content);
        notify("Copied to clipboard.");
      } catch {
        code.focus();
        notify("Select the text to copy it.");
      }
    },
    "plain",
  );
  return el(
    "section",
    { class: "si-excerpt" },
    el("div", { class: "si-excerpt-title" }, heading(title), copy),
    code,
  );
}

function compareSources({ saved, proposed }) {
  return JSON.stringify(saved) === JSON.stringify(proposed)
    ? [["Saved and draft", saved]]
    : [["Saved", saved], ["Draft", proposed]];
}

function indexSources(pane, plan) {
  const statements = new Set();
  if (!plan?.sourceOnly || (!plan.saved.length && !plan.proposed.length)) return statements;
  const mongo = plan.driver === "mongodb";
  pane.append(
    heading("Index sources"),
    note(mongo
      ? "These declarations describe index keys. Check the database separately for installed indexes."
      : "Statements describe source definitions. Review a database plan before changing installed indexes."),
  );
  for (const [label, rows] of compareSources(plan)) {
    if (!rows.length) {
      pane.append(note(label + " · No explicit index on this selection."));
      continue;
    }
    const sql = rows.filter((row) => row.sql).map((row) => row.sql);
    if (sql.length && !mongo) {
      pane.append(excerpt(label + " index SQL", sql.map((line) => line.replace(/;?$/, ";")).join("\n")));
      for (const statement of sql) statements.add(statement);
    }
    const declarations = rows.filter((row) => !row.sql);
    if (declarations.length) {
      if (!mongo) pane.append(note("The compiler returned no exact statement for these declarations."));
      pane.append(excerpt(
        label + (mongo ? " MongoDB declarations" : " index declarations"),
        JSON.stringify(declarations, null, 2),
      ));
    }
  }
  return statements;
}

function documentChanges(pane, logical, driver) {
  pane.append(heading("Document changes"));
  // The CLI describes each source from an empty baseline. An "Add field"
  // present in both reports isn't a new operation caused by this edit.
  const describe = row => row.operation + " · " + row.module + (row.field ? "." + row.field : "") +
    (row.dependsOn?.length ? " → " + row.dependsOn.join(", ") : "");
  const saved = new Set(logical.saved.map(describe));
  const draft = new Set(logical.proposed.map(describe));
  const added = [...draft].filter(item => !saved.has(item));
  const removed = [...saved].filter(item => !draft.has(item));
  const same = [...saved].filter(item => draft.has(item));
  if (!added.length && !removed.length) pane.append(note("No document operations changed for this selection."));
  const rows = [];
  if (added.length) rows.push(["Draft only", added.join("\n")]);
  if (removed.length) rows.push(["Saved plan only", removed.join("\n")]);
  if (same.length === 1) rows.push(["Unchanged", same[0]]);
  if (rows.length) pane.append(facts(rows));
  if (same.length > 1) {
    pane.append(
      el("details", { class: "si-unchanged" },
        el("summary", {}, "Unchanged operations · " + same.length, icon("down")),
        el("ul", {}, ...same.map(item => el("li", {}, item))),
      ),
    );
  }
  if (driver !== "mongodb")
    pane.append(note("SQL preview unavailable for logical field changes. Physical indexes are managed separately."));
}

function compare(saved, proposed) {
  const changes = [];
  for (const key of new Set([...Object.keys(saved || {}), ...Object.keys(proposed || {})])) {
    if (JSON.stringify(saved?.[key]) === JSON.stringify(proposed?.[key])) continue;
    changes.push([label(key), saved?.[key], proposed?.[key]]);
  }
  return changes;
}

function changeList(changes) {
  return el(
    "div",
    { class: "si-list" },
    ...changes.map(([key, old, value]) =>
      el(
        "div",
        {},
        heading(key),
        facts([
          ["Saved source", old],
          ["Draft", value],
        ]),
      ),
    ),
  );
}

function actionGroup(actions, cls = "si-actions") {
  return el("div", { class: cls }, ...actions.filter(Boolean));
}

// The local console accepts a single task at a time. An automatic route
// lookup must finish before a developer can request the staged SQL, and a
// late result must never reopen a closed or replaced inspection.
let pendingRead = Promise.resolve();
function inspectRead(current, run) {
  const next = pendingRead.then(() => {
    if (!current()) throw Error("The inspection changed. Open the selection again.");
    return run();
  });
  pendingRead = next.catch(() => {});
  return next;
}

// This list is about the saved module. Do not infer an endpoint, prefix
// or grant from proposed field settings. Keep the session in the host.
function savedRoutes({ ctx, m, selected, pane, dialog, stillCurrent, endpoint }) {
  const api = ctx.inspectAPI;
  const section = el("div", { class: "si-endpoints", role: "region", "aria-label": "Saved endpoints" });
  pane.append(section);
  const stale = "The saved source changed. Reopen this project before inspecting its endpoints.";
  const active = () => dialog.open && section.isConnected;
  let pending = false;
  async function read(scope) {
    const info = await inspectRead(() => active() && stillCurrent(), () => api.read(scope));
    if (info.revision !== ctx.sourceRevision || !stillCurrent()) throw Error(stale);
    const modules = info.modules.filter((module) => module.name === m.name);
    if (modules.length !== 1 || modules[0].domain === "iam")
      throw Error("This module is unavailable for API testing. Reopen the saved service.");
    const routes = info.routes
      .filter((r) => !r.synthetic && r.module === m.name)
      .map((r) => ({
        id: r.id,
        grants: [...new Set([r.permission, r.contract?.read].filter(Boolean))],
      }));
    return { scope: info.archiveScope, routes };
  }
  function failed(error) {
    if (!active()) return;
    const retry = button("Reload endpoints", "refresh", () => show(true));
    const problem = el(
      "p",
      { role: "alert", tabindex: -1 },
      error instanceof TypeError
        ? "Could not read the saved service. Check the builder connection."
        : error.message,
    );
    section.replaceChildren(problem, retry);
    problem.focus();
  }
  async function open(route, scope) {
    if (pending) return;
    pending = true;
    section.setAttribute("aria-busy", "true");
    const checking = el("p", { role: "status" }, "Checking the saved endpoint…");
    section.prepend(checking);
    try {
      const { routes } = await read(scope);
      if (!active()) return;
      const found = routes.find((r) => r.id === route.id);
      if (!found || JSON.stringify(route.grants) !== JSON.stringify(found.grants))
        throw Error("This endpoint or its permissions changed. Reload the list before continuing.");
      dialog.close();
      api.open({
        ...selected,
        scope: ctx.scope,
        revision: ctx.sourceRevision,
        service: m.service || ctx.design.name,
        endpoint: route.id,
      });
    } catch (error) {
      failed(error);
    } finally {
      checking.remove();
      section.removeAttribute("aria-busy");
      pending = false;
    }
  }
  async function show(retry = false) {
    section.replaceChildren(el("p", { role: "status" }, "Reading saved endpoints…"));
    try {
      const { routes, scope } = await read();
      if (!active()) return;
      const title = heading("Saved endpoints · " + routes.length);
      title.tabIndex = -1;
      section.replaceChildren(title);
      if (!routes.length) {
        section.append(note("No generated endpoints for this module. Review its API settings."));
        if (retry || endpoint) title.focus();
        return;
      }
      const list = el("ul", { role: "list" });
      let restore;
      for (const route of routes) {
        const launch = button("Open in API testing", "arrow", () => open(route, scope));
        launch.setAttribute("aria-label", "Open in API testing · " + route.id);
        if (route.id === endpoint) restore = launch;
        list.append(
          el(
            "li",
            {},
            el(
              "div",
              {},
              el(
                "strong",
                {},
                ...route.id.split("/").flatMap((part, i) => (i ? [el("wbr"), "/" + part] : [part])),
              ),
              el(
                "small",
                {},
                route.grants.length ? "Requires " + route.grants.join(" and ") : "No grant documented",
              ),
            ),
            launch,
          ),
        );
      }
      section.append(
        note(
          m.name +
            " · " +
            ctx.sourceRevision.slice(0, 12) +
            ". Pending edits are excluded. The service checks access when you send a request.",
        ),
        list,
      );
      if (endpoint && !restore)
        title.after(el("p", { role: "status" }, "The previous endpoint is no longer available."));
      if (restore || retry || endpoint) (restore || title).focus();
    } catch (error) {
      failed(error);
    }
  }
  show();
}

// Keep late reads attached to the module and revision which started them.
// Inspection creates no receipt and cannot supersede a staged source write.
export function inspectSource({
  ctx,
  m,
  f,
  links,
  trigger,
  configure,
  open,
  managedIAM,
  recent,
  editing,
  endpoint,
}) {
  const { design, baseline } = ctx;
  const id = m.name + (f ? "." + f.name : "");
  const selected = { module: m.name, ...(f ? { field: f.name } : {}) };
  const savedModule = baselineModule(baseline, m);
  const saved = f ? savedModule?.fields.find((v) => v.name === f.name) : savedModule;
  const current = f ? fieldSettings(f) : m;
  const changes = compare(saved && f ? fieldSettings(saved) : saved, current);
  const identity = baseline ? (changes.length ? "Pending edit" : "Saved source") : "Browser draft";
  const pane = el("div", { class: "si-pane" });
  const body = el("div", { class: "body" });
  const dialog = modal("Inspect selection", body);
  dialog.classList.add("source-inspector");
  const path = el(
    "div",
    { class: "si-identity" },
    el(
      "div",
      {},
      el("small", {}, [design.name, m.service].filter(Boolean).join(" / ")),
      el("strong", {}, m.name, f ? "." : null, f ? el("wbr") : null, f?.name),
    ),
    el("span", { class: "si-badge" }, identity),
  );
  let compact = picker("Inspect", labels, "definition", show);
  const tabs = new Map();
  function views(keys, cls) {
    const group = el("div", {
      class: cls + " choice-group",
      role: "group",
      "aria-label": cls === "si-tabs" ? "Inspect selection" : "Related views",
    });
    for (const k of keys) {
      const btn = button(labels[k], null, () => show(k));
      tabs.set(k, btn);
      group.append(btn);
    }
    group.addEventListener("keydown", (e) => {
      const index = keys.findIndex((k) => tabs.get(k) === document.activeElement);
      if (index < 0) return;
      const target = {
        ArrowLeft: (index + keys.length - 1) % keys.length,
        ArrowRight: (index + 1) % keys.length,
        Home: 0,
        End: keys.length - 1,
      }[e.key];
      if (target === undefined) return;
      e.preventDefault();
      tabs.get(keys[target]).focus();
      show(keys[target]);
    });
    return group;
  }
  const primary = views(["definition", "changes", "code"], "si-tabs");
  const secondary = views(["references", "indexes", "cli", "sql"], "si-links");
  body.append(path, primary, secondary, compact, pane);
  const closeThen = (fn) => () => {
    dialog.close();
    fn();
  };
  const actions = actionGroup([
    f &&
      !managedIAM(m) &&
      button(
        "Edit settings",
        "sliders",
        closeThen(() => configure(m, f, m.fields.indexOf(f))),
      ),
    button(
      managedIAM(m) ? "Manage " + m.name : "Open fields",
      "table",
      closeThen(() => open(m)),
    ),
    baseline && ctx.review && button("Review files and SQL", "document", closeThen(ctx.review), "primary"),
  ]);
  body.append(actions);
  let active, preview, flight, disposeComparison;
  const draftIdentity = JSON.stringify(design);
  const stillCurrent = () => dialog.open && draftIdentity === JSON.stringify(design);
  async function load() {
    if (!flight)
      flight = inspectRead(stillCurrent, () => ctx.inspectSource(selected))
        .then((result) => {
          if (
            result.revision !== ctx.sourceRevision ||
            result.inspect?.module !== selected.module ||
            result.inspect?.field !== selected.field ||
            result.scope !== design.name
          )
            throw Error("The source selection changed. Close this view and inspect the field again.");
          preview = result;
        })
        .finally(() => {
          flight = null;
        });
    try {
      await flight;
      if (!dialog.open || !["sql", "code"].includes(active)) return;
      if (!stillCurrent()) throw Error("The draft changed. Close this view and inspect the field again.");
      show(active);
    } catch (error) {
      if (dialog.open && ["sql", "code"].includes(active)) {
        pane.replaceChildren(
          el("p", { role: "alert" }, error.message || "Preview unavailable."),
          button("Retry preview", "refresh", () => show(active)),
        );
      }
    }
  }
  function artifact(sql) {
    if (!baseline || !ctx.inspectSource) {
      pane.append(
        note(
          "Open a generated project to compare saved source with the draft. The CLI declaration remains available offline.",
        ),
      );
      return;
    }
    if (!preview) {
      pane.append(
        el(
          "p",
          { role: "status" },
          "Generating a private preview. Source files and database records stay unchanged.",
        ),
      );
      load();
      return;
    }
    if (sql) {
      const delta = preview.delta;
      pane.append(
        heading("Source only"),
        note("No database was inspected. Row counts, lock duration and actual indexes are unknown."),
      );
      if (preview.logical) documentChanges(pane, preview.logical, preview.indexPlan?.driver);
      if (!delta && !preview.logical) {
        const documentModel = preview.indexPlan && (serviceDesign(design, m).runtime === "node" ||
          ["mysql", "mongodb"].includes(preview.indexPlan.driver));
        pane.append(note(documentModel
          ? "Document comparison unavailable. Check the project CLI, generated models and builder dependencies."
          : "SQL preview unavailable for this source. Review generated declarations and the database plan separately."));
      }
      const shown = indexSources(pane, preview.indexPlan);
      if (delta) {
        const matches = (line) => {
          const names = line.split(/[^a-zA-Z0-9_/]+/);
          return names.includes(m.name) && (!f || names.includes(f.name));
        };
        const added = delta.added.filter(matches),
          removed = delta.removed.filter(matches);
        pane.append(
          facts([
            ["Saved plan", delta.baseline],
            ["Draft plan", delta.staged],
            ["Matching additions", added.length],
            ["Matching removals", removed.length],
          ]),
        );
        const otherAdded = added.filter((line) => !shown.has(line));
        const otherRemoved = removed.filter((line) => !shown.has(line));
        if (otherAdded.length) pane.append(excerpt("Added operations", otherAdded.join("\n")));
        if (otherRemoved.length) pane.append(excerpt("Removed operations", otherRemoved.join("\n")));
        if (!added.length && !removed.length)
          pane.append(note("No matching operations changed in this draft."));
      }
      pane.append(
        actionGroup([
          ctx.offline && button("Prepare offline revision", null, closeThen(ctx.offline)),
          ctx.connection && button("Configure connection", "db", closeThen(ctx.connection)),
        ]),
      );
    } else {
      const out = preview.generated;
      pane.append(
        facts([
          ["Definition", preview.definition],
          ["Generated file", out.path],
          ...(preview.runtime === "go" ? [
            ["Module tests", out.tests?.length ? out.tests.join("\n") : "No generated test paths available"],
          ] : []),
        ]),
      );
      if (out.proposed) pane.append(excerpt("Proposed declaration", out.proposed));
      else
        pane.append(
          note("This declaration is protected, too large or unavailable. Review it in the project folder."),
        );
      if (out.saved) pane.append(excerpt("Saved declaration", out.saved));
      const diff = preview.files.find((file) => file.path === out.path)?.diff;
      if (diff) pane.append(excerpt("Generated changes", diff));
      else if (out.saved && out.saved === out.proposed)
        pane.append(note("The displayed declaration is unchanged."));
      pane.append(
        note("Only supported public declarations are shown. Review all affected files before saving."),
      );
    }
  }
  function show(key) {
    disposeComparison?.();
    disposeComparison = undefined;
    active = key;
    for (const [k, btn] of tabs) btn.setAttribute("aria-pressed", String(k === key));
    if (compact.getAttribute("aria-label") !== "Inspect · " + labels[key]) {
      // Recreate the shared picker when switching between desktop and narrow views.
      const next = picker("Inspect", labels, key, show);
      next.hidden = compact.hidden;
      compact.replaceWith(next);
      compact = next;
    }
    pane.replaceChildren();
    if (key === "definition") {
      pane.append(
        heading("Draft definition"),
        facts(
          f
            ? Object.entries(current).map(([k, v]) => [label(k), v])
            : [
                ["Module", m.name],
                ["Runtime", serviceDesign(design, m).runtime === "go" ? "Go" : "Node.js"],
                ["Fields", m.fields.length],
                ["Statuses", m.statuses.join(", ")],
              ],
        ),
      );
      if (!f) pane.append(excerpt("Module definition", JSON.stringify(m, null, 2)));
    } else if (key === "changes") {
      if (!baseline) pane.append(note("This browser draft has no saved source to compare."));
      else {
        pane.append(
          facts([
            ["Service", design.name],
            ["Source revision", ctx.sourceRevision?.slice(0, 12)],
            ["Selection", id],
          ]),
        );
        if (changes.length) pane.append(changeList(changes));
        else pane.append(note("This definition matches the saved source."));
        pane.append(
          note("Source review stages all pending edits. Saving source does not change database records."),
        );
        if (savedModule && ctx.compareSaved && !managedIAM(m) && !editing &&
            (!m.service || m.service === baseline.name)) {
          const compare = button("Compare specification", "document", () => {
            disposeComparison = specificationComparison({
              ctx, saved: savedModule, dialog, pane, stillCurrent,
              back() {
                show("changes");
                pane.querySelector(".si-compare")?.focus();
              },
            });
          }, "si-compare");
          pane.append(compare);
        }
      }
      if (recent && !managedIAM(m)) {
        pane.append(heading("Recent edits"));
        if (editing) pane.append(note("Finish or cancel the inline edit to see its history."));
        else {
          const entries = recent();
          if (!entries.length) pane.append(note("No recent edits to " + id + "."));
          else
            pane.append(
              note("Local edit history, newest first. Undo and Redo change this list."),
              facts(
                entries.map(({ added, changed }, i) => [
                  "Edit " + (entries.length - i),
                  added ? "Added " + id : "Changed " + id + " · " + changed.map(label).join(", "),
                ]),
              ),
            );
        }
      }
    } else if (key === "references") {
      const refs = links.filter(
        (link) => (link.source === m.name && (!f || link.field === f)) || (!f && link.target === m.name),
      );
      if (!refs.length) pane.append(note("No matching local references."));
      for (const link of refs) {
        const field = link.field;
        pane.append(heading(link.source + "." + link.name + " → " + link.target));
        if (!field) {
          pane.append(note("Generated parent · the submodule references one parent record."));
          continue;
        }
        const { type, enforcement } = referenceDetails(design, field);
        pane.append(
          facts([
            ["API value", type],
            ["Enforcement", enforcement],
            ["Cardinality", field.array ? "List of references" : "Single reference"],
            ["Required", !!field.required],
            ["On delete", field.options?.onDelete || "restrict"],
            ["On archive", field.options?.onArchive || "allow"],
            ["Reverse uniqueness", !!field.options?.unique],
          ]),
          note(field.array ? "The source stores the IDs in a list without a junction table."
            : field.options?.unique ? "Each target can be used once." : "Several records can share a target."),
        );
      }
    } else if (key === "indexes") {
      const all = m.behavior?.indexes || [];
      const matching = all.filter((item) => !f || Object.hasOwn(item.fields, f.name));
      const single = m.fields.filter((x) => (!f || x === f) && (x.options?.index || x.options?.unique));
      pane.append(heading("Declared indexes"));
      if (matching.length || single.length)
        pane.append(
          facts([
            ...single.map((x) => [x.name, x.options.unique ? "Unique" : "Indexed"]),
            ...matching.map((i) => [
              i.options?.unique ? "Unique combination" : "Composite index",
              Object.entries(i.fields)
                .map(([name, dir]) => name + (dir === -1 ? " ↓" : " ↑"))
                .join(", "),
            ]),
          ]),
        );
      else pane.append(note("No explicit index on this selection."));
      if (managedIAM(m)) {
        pane.append(
          heading("Managed by IAM"),
          note("Use the identity and access tools to review this module."),
        );
        return;
      }
      if (baseline && ctx.inspectSource && !editing && !m.lockedViews?.includes("indexes") &&
        (!f || !m.lockedIndexes?.includes(f.name))) {
        pane.append(button("Compare index sources", "document", () => {
          show("sql");
          const target = tabs.get("sql");
          (target.offsetWidth ? target : compact).focus();
        }));
      }
      pane.append(
        heading("Draft API settings"),
        facts([
          ["Path segment", m.behavior?.basePath || moduleNaming(m).path],
          ...Object.entries(m.behavior?.permissions || {}),
          ...Object.entries(m.behavior?.customActions || {}).map(([name, a]) => [
            name,
            [a.method, a.path, a.permission].filter(Boolean).join(" · "),
          ]),
        ]),
      );
      if (!ctx.inspectAPI || !baseline)
        pane.append(note("Open a generated project to inspect saved endpoints and required permissions."));
      else if (!saved || (m.service && m.service !== baseline.name))
        pane.append(note("This selection has no saved source. Review its changes before testing endpoints."));
      else if (editing) pane.append(note("Finish or cancel the inline edit before testing endpoints."));
      else {
        savedRoutes({ ctx, m, selected, pane, dialog, stillCurrent, endpoint });
        endpoint = undefined;
      }
    } else if (key === "cli") {
      const commands = [...document.querySelectorAll("#preview code")]
        .map((line) => line.textContent)
        .join("\n");
      // Regeneration commands omit modules already present on disk.
      if (commands && !managedIAM(m) && (f || m.fields.length)) {
        pane.append(excerpt(f ? "Field declaration" : "Module fields", declarations(f ? [f] : m.fields)));
      }
      pane.append(
        commands
          ? excerpt("CLI preview", commands)
          : note("No CLI declaration is currently available. Check the project settings."),
      );
    } else artifact(key === "sql");
  }
  // The two rows navigate one pane. Preserve the single combined picker and
  // transfer focus before the old controls disappear, without reloading a view.
  function fitChoices() {
    const em = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const narrow = innerWidth <= 480 || dialog.clientWidth <= 41 * em;
    const activeControl = document.activeElement;
    const transfer = narrow
      ? primary.contains(activeControl) || secondary.contains(activeControl)
      : closePicker(compact) || activeControl === compact;
    primary.hidden = secondary.hidden = narrow;
    compact.hidden = !narrow;
    if (transfer) (narrow ? compact : tabs.get(active)).focus({ preventScroll: true });
  }
  show(endpoint ? "indexes" : "definition");
  fitChoices();
  const resize = new ResizeObserver(fitChoices);
  resize.observe(dialog);
  resize.observe(path);
  dialog.addEventListener("close", () => resize.disconnect(), { once: true });
  return dialog;
}
