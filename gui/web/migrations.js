import { databaseCare, maintenance } from "./database-care.js";
import { describeOperation, expandedOperation, revisionSafety } from "./db-review.js";
import { el, button, input, picker, checkbox, label, modal, icon } from "./ui.js";

// Only the originating tab can restore an offline list. Keep free text out
// of history and storage. Never retain an approval or a database result.
let lastOfflineVisit;

export function migrationDialog({
  workspace,
  selected,
  persisted,
  request,
  loadProject,
  session,
  recover = false,
  mode = "fields",
  go,
  originView,
}) {
  const storage = "kimepop.fields." + session;
  const operations = new Map([
    ["revision", "Schema revision"],
    ["rollback", "Rollback"],
    ["source", "Revision file"],
    ["fields", "Field migration"],
    ["receipts", "Retry cleanup"],
    ...maintenance,
  ]);
  let attempt, expected;
  try {
    // Older sessions stored only a receipt ID. Never persist operator input,
    // a CSV, record values or the approval token when adding the identity.
    attempt = sessionStorage.getItem(storage);
    if (attempt?.startsWith("{")) {
      const saved = JSON.parse(attempt);
      if (typeof saved.id === "string" && saved.id &&
          operations.has(saved.kind) && typeof saved.target === "string") {
        attempt = saved.id;
        expected = saved;
      }
    }
  } catch {}
  if (recover && !attempt) return;
  const { design, revision } = workspace;
  let returning;
  if (mode === "resume") {
    const { offlineReview, ...state } = history.state || {};
    if (!offlineReview || lastOfflineVisit?.id !== offlineReview) return;
    history.replaceState(state, "");
    returning = lastOfflineVisit;
    lastOfflineVisit = undefined;
    if (!persisted || attempt || document.querySelector("dialog[open]") ||
        returning.session !== session || returning.revision !== revision ||
        returning.origin !== location.href) return;
    mode = returning.offlineRollback ? "offline-rollback" : "source";
  }
  const body = el("div", { class: "body" }),
    footer = el("footer");
  const dialog = modal("Schema migration", body, footer);
  const cleanup = mode?.kind === "receipts" || expected?.kind === "receipts";
  const caring = mode?.kind === "maintenance" || maintenance.has(expected?.kind);
  dialog.className = caring ? "backfill receipt-cleanup care-review" : cleanup ? "backfill receipt-cleanup" : "backfill field-flow";
  if (cleanup || caring) {
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", caring ? "Database maintenance details" : "Receipt details");
    body.tabIndex = 0;
  }
  let focusReceipt;
  if (typeof mode?.refresh === "function")
    dialog.addEventListener("close", () => mode.refresh(focusReceipt), { once: true });
  const close = dialog.querySelector("header button");
  const names = design.modules
    .filter((m) => m.domain !== "iam")
    .map((m) => m.name)
    .filter((name) => !name.includes("/"));
  let target = names.includes(selected?.name) ? selected.name : names[0];
  const done = () => dialog.close();
  const cancel = button("Done", null, done);
  let actor = "",
    dirty = false;
  const warn = (e) => {
    if (dirty && !attempt) {
      e.preventDefault();
      e.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", warn);
  dialog.addEventListener("close", () => window.removeEventListener("beforeunload", warn));
  const drafts = new Map();
  const scope = (database) =>
    el("p", { class: "db-target" }, icon("db"), [design.name, target, database].filter(Boolean).join(" / "));
  const message = (text, role = "status") => el("p", { role }, text);
  function show(title, contents, actions = []) {
    const heading = dialog.querySelector("h2");
    heading.textContent = title;
    dialog.setAttribute("aria-label", title);
    body.replaceChildren(...contents);
    footer.replaceChildren(...actions);
    footer.hidden = !actions.length;
    dialog.scrollTop = 0;
    body.scrollTop = 0;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  function guard(discard = done) {
    if (typeof discard !== "function") discard = done;
    if (!dirty) return discard();
    const prompt = modal(
      caring ? "Discard review?" : "Discard corrections?",
      el("div", { class: "body" }, message(caring ? "Your operator ID and confirmation will be cleared." : "Unsaved corrections for " + target + " will be lost.")),
    );
    prompt.append(
      el(
        "footer",
        {},
        button("Keep editing", null, () => prompt.close()),
        button(caring ? "Discard review" : "Discard corrections", null, () => {
          prompt.close();
          discard();
        }),
      ),
    );
  }
  close.onclick = undefined;
  close.addEventListener(
    "click",
    (e) => {
      e.stopImmediatePropagation();
      guard();
    },
    true,
  );
  dialog.oncancel = (e) => {
    e.preventDefault();
    if (!close.disabled) guard();
  };
  const bulk = new Map();
  function fillRule() {
    const fields = design.modules
      .find((m) => m.name === target)
      .fields.filter(
        (f) => !f.array && ["string", "text", "integer", "number", "enum", "boolean"].includes(f.type),
      );
    if (!fields.length) return fail(Error("Choose a module with public scalar fields."));
    const draft = bulk.get(target) || { field: fields[0].name, from: "", constant: "" };
    bulk.set(target, draft);
    const controls = el("div", { class: "stack" });
    const error = message("", "alert");
    function display() {
      const f = fields.find((f) => f.name === draft.field);
      const candidates = fields.filter(
        (s) =>
          s !== f &&
          (s.type === f.type || (["text", "string"].includes(s.type) && ["text", "string"].includes(f.type))),
      );
      if (!candidates.some((c) => c.name === draft.from)) draft.from = "";
      controls.replaceChildren(
        label(
          "Destination field",
          picker(
            "Destination field",
            Object.fromEntries(fields.map((s) => [s.name, s.name + " · " + s.type])),
            draft.field,
            (name) => {
              draft.field = name;
              draft.constant = "";
              dirty = true;
              display();
            },
          ),
        ),
        label(
          "Fill from",
          picker(
            "Fill from",
            { "": "One value", ...Object.fromEntries(candidates.map((s) => [s.name, s.name])) },
            draft.from,
            (name) => {
              draft.from = name;
              dirty = true;
              display();
            },
          ),
        ),
      );
      if (!draft.from) {
        const choices =
          f.type === "enum" ? f.arg.split(",") : f.type === "boolean" ? ["true", "false"] : null;
        const set = (value) => {
          draft.constant = value;
          dirty = true;
        };
        controls.append(
          label(
            "Value",
            choices
              ? picker(
                  "Value",
                  { "": "Choose a value", ...Object.fromEntries(choices.map((s) => [s, s])) },
                  draft.constant,
                  set,
                )
              : input(draft.constant, {
                  maxlength: 4096,
                  oninput: (e) => set(e.target.value),
                  placeholder: f.type,
                }),
          ),
        );
      }
    }
    display();
    show(
      "Fill missing values",
      [
        scope(),
        message(
          "Only absent fields are filled. Existing values and explicit nulls stay unchanged. Protected and dependent fields are checked by the CLI.",
        ),
        controls,
        error,
      ],
      [
        button("Back", null, choose),
        button(
          "Preview fill",
          "arrow",
          () => {
            const f = fields.find((f) => f.name === draft.field);
            const rule = { field: f.name };
            if (draft.from) rule.from = draft.from;
            else {
              if (!draft.constant.trim()) {
                error.textContent = "Choose or enter a value.";
                return;
              }
              rule.value = ["integer", "number"].includes(f.type)
                ? Number(draft.constant)
                : f.type === "boolean"
                  ? draft.constant === "true"
                  : draft.constant;
              if (typeof rule.value === "number" && !Number.isFinite(rule.value)) {
                error.textContent = "Enter a number.";
                return;
              }
            }
            preview([rule], fillRule);
          },
          "primary",
        ),
      ],
    );
  }
  const edits = new Map();
  function transformRule() {
    const module = design.modules.find((m) => m.name === target);
    const fields = module.fields.filter(
      (f) =>
        ["string", "text", "enum", "integer", "number", "boolean"].includes(f.type) &&
        !f.array &&
        f.options?.updatable !== false &&
        !module.lockedAssignments?.includes(f.name),
    );
    if (!fields.length) return fail(Error("No editable public scalar fields in this module."));
    const draft = edits.get(target) || { field: fields[0].name, changes: new Map() };
    edits.set(target, draft);
    const controls = el("div", { class: "stack" });
    const error = message("", "alert");
    const current = () => fields.find((f) => f.name === draft.field);
    function display(focus) {
      error.textContent = "";
      const f = current();
      const item = draft.changes.get(f.name) || { op: "replace", match: "", value: "" };
      draft.changes.set(f.name, item);
      const operation = { replace: "Replace exact matches" };
      if (["string", "text"].includes(f.type)) operation.trim = "Trim spaces and line breaks";
      const set = (key, v) => {
        item[key] = v;
        dirty = true;
        error.textContent = "";
      };
      const typed = (key, title) => {
        const options =
          f.type === "boolean"
            ? ["true", "false"]
            : f.type === "enum" && key === "value"
              ? f.arg.split(",")
              : null;
        return label(
          title,
          options
            ? picker(
                title,
                { "": "Select a value", ...Object.fromEntries(options.map((v) => [v, v])) },
                item[key],
                (v) => set(key, v),
              )
            : input(item[key], {
                autocomplete: "off",
                placeholder: f.type,
                maxlength: 4096,
                oninput: (e) => set(key, e.target.value),
              }),
        );
      };
      const fieldPicker = picker(
        "Change field",
        Object.fromEntries(fields.map((v) => [v.name, v.name + " · " + v.type])),
        draft.field,
        (name) => {
          draft.field = name;
          display("field");
        },
      );
      const opPicker = picker("Operation", operation, item.op, (op) => {
        set("op", op);
        display("op");
      });
      controls.replaceChildren(label("Change field", fieldPicker));
      if (operation.trim) controls.append(label("Operation", opPicker));
      if (item.op === "replace")
        controls.append(typed("match", "Match exactly"), typed("value", "Replace with"));
      else
        controls.append(
          message(
            "Remove leading and trailing spaces, tabs and line breaks. The preview hides the original text.",
          ),
        );
      if (focus) (focus === "field" ? fieldPicker : opPicker).focus();
    }
    function submit() {
      const f = current(),
        item = draft.changes.get(f.name);
      if (item.op === "trim") return preview([{ field: f.name, transform: "trim" }], transformRule);
      const parse = (raw) => {
        if (raw === "") throw Error("Enter both values.");
        if (f.type === "boolean") return raw === "true";
        if (["integer", "number"].includes(f.type)) {
          const num = Number(raw);
          if (!raw.trim() || !Number.isFinite(num) || (f.type === "integer" && !Number.isSafeInteger(num)))
            throw Error("Enter valid " + f.type + " values.");
          return num;
        }
        return raw;
      };
      try {
        const match = parse(item.match),
          value = parse(item.value);
        if (match === value) throw Error("Choose a different replacement.");
        preview([{ field: f.name, match, value }], transformRule);
      } catch (e) {
        error.textContent = e.message;
      }
    }
    display();
    show(
      "Transform values",
      [
        scope(),
        message(
          "Change stored values in this module. Missing fields and nulls stay unchanged. Review all affected IDs before applying.",
        ),
        controls,
        error,
      ],
      [button("Back", null, choose), button("Preview changes", "arrow", submit, "primary")],
    );
  }
  function editingExisting() {
    return filling.some((v) => v.transform || Object.hasOwn(v, "match"));
  }
  function editRules() {
    if (editingExisting()) return transformRule();
    if (filling.length) return fillRule();
    choose();
  }
  let filling = [];
  function choose() {
    filling = [];
    if (!persisted || !names.length)
      return show(
        "Schema migration",
        [message("Apply your source changes to a top-level module before reviewing records.")],
        [cancel],
      );
    const module = design.modules.find((m) => m.name === target);
    const modulePicker = label(
      "Module",
      picker("Module", Object.fromEntries(names.map((n) => [n, n])), target, (n) => {
        target = n;
        choose();
      }),
    );
    if (module.lockedViews?.includes("formulas"))
      return show("Schema migration", [modulePicker, message("Protected formulas require a custom migration. No records were read.")], [cancel]);
    if (Object.keys(module.behavior?.computed || {}).length)
      return show(
        "Schema migration",
        [
          modulePicker,
          message("This module has stored formulas. Preview the saved results and formula versions before updating existing records."),
          message("Only computed fields and their calculation history can change. Defaults and source values stay as they are."),
        ],
        [button("Cancel", null, guard), button("Recalculate formulas", "arrow", previewFormulas, "primary")],
      );
    show(
      "Schema migration",
      [
        message(
          "Check existing records against the saved field rules. Missing values can use their configured defaults. Invalid values need your review.",
        ),
        modulePicker,
        message(
          "This preview reads the project database without changing records. It covers standard text, numeric, boolean and enum fields.",
        ),
        el(
          "div",
          { class: "migration-actions" },
          button("Fill missing values", "plus", fillRule),
          button("Transform values", "sliders", transformRule),
          button("CSV corrections", "table", csvEntry),
        ),
      ],
      [button("Cancel", null, guard), button("Preview migration", "arrow", () => preview([]), "primary")],
    );
  }
  function fail(error, back = choose) {
    show("Review required", [scope(), message(error.message, "alert")], [button("Back", null, back)]);
  }
  async function csvEntry() {
    const previousDirty = dirty;
    let file, text;
    show("CSV corrections", [scope(), message("Finding missing and invalid values…")]);
    let template;
    try {
      template = await request("/fields/preview", { revision, target, format: "csv-template" });
    } catch (e) {
      if (dialog.open) fail(e);
      return;
    }
    if (!dialog.open) return;
    const description = scope(template.database);
    if (!template.cells)
      return show("CSV corrections", [
        description,
        message("No missing or invalid public fields are eligible for CSV corrections."),
      ], [button("Back", null, choose)]);
    function download() {
      const url = URL.createObjectURL(new Blob([template.template], { type: "text/csv;charset=utf-8" }));
      const link = el("a", { href: url, download: target + ".corrections.csv" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    const fileInput = el("input", {
      type: "file", hidden: "", accept: ".csv,text/csv", "aria-label": "Corrections CSV",
      onchange: readFile,
    });
    const chooseFile = button("Choose CSV", "folder", () => fileInput.click());
    const review = button("Review CSV", "arrow", submit, "primary");
    const status = message("", "alert");
    const selection = el("div", { class: "migration-actions" });
    function clearFile() {
      file = text = undefined;
      fileInput.value = "";
      dirty = previousDirty;
      display();
      chooseFile.focus();
    }
    async function readFile() {
      const selected = fileInput.files[0];
      if (!selected) return;
      chooseFile.disabled = true;
      status.textContent = "Reading CSV…";
      try {
        if (!/\.csv$/i.test(selected.name) || !selected.size || selected.size > 256 * 1024) throw Error();
        const value = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
        if (!dialog.open || !body.contains(fileInput) || selected !== fileInput.files[0]) return;
        if (!value || value.includes("\0")) throw Error();
        file = selected;
        text = value;
        dirty = true;
        display();
        review.focus();
      } catch {
        fileInput.value = "";
        status.textContent = "Choose one UTF-8 .csv file from 1 byte to 256 KiB.";
      } finally {
        chooseFile.disabled = false;
      }
    }
    function display(error = "") {
      status.textContent = error;
      review.disabled = !text;
      selection.replaceChildren(...(file ? [
        el("div", { class: "repair-list csv-file" },
          el("div", {},
            el("span", {}, el("strong", {}, file.name),
              el("small", {}, (file.type || "CSV") + " · " + file.size + " bytes")),
            button("Remove CSV", "trash", clearFile),
          ),
        ),
      ] : [chooseFile]));
      show("CSV corrections", [
        description,
        message(template.cells + (template.cells === 1 ? " eligible cell" : " eligible cells") +
          " in active records. The template lists public IDs and fields without stored values."),
        el("div", { class: "migration-actions" }, button("Download CSV template", "download", download)),
        message("Fill only the value column. Leave cells blank to skip them. Use true or false for booleans and plain decimals for numbers."),
        message("Choose one UTF-8 CSV up to 256 KiB and 1,000 rows. Review each change before applying it."),
        fileInput, selection, status,
      ], [
        button("Back", null, () => file ? guard(() => { dirty = previousDirty; choose(); }) : choose()),
        review,
      ]);
    }
    async function submit() {
      if (!text) return;
      show("Review CSV", [description, message("Checking IDs, versions and field rules…")]);
      try {
        const plan = await request("/fields/preview", { revision, target, format: "csv", csv: text });
        if (!dialog.open) return;
        if (!plan.id || plan.issues.length) return display(plan.issues.join(" · ") || "No changes found.");
        confirmBackfill(plan, { name: file.name, display });
      } catch (e) {
        if (dialog.open) display(e.message);
      }
    }
    display();
  }
  async function previewFormulas() {
    show("Checking formulas", [scope(), message("Checking stored results against the saved formulas…")]);
    try {
      const plan = await request("/fields/preview", { revision, target, format: "formulas" });
      if (!dialog.open) return;
      if (plan.issues.length) {
        const issues = el("ul", { class: "revision-list", "aria-label": "Blocked records" });
        for (const problem of plan.issues) issues.append(el("li", {}, problem));
        show("Recalculation blocked", [
          scope(plan.database),
          message("Resolve the listed issues before recalculating. No records changed.", "alert"),
          issues,
        ], [button("Back", null, choose), button("Check again", null, previewFormulas)]);
      } else if (plan.id) confirmBackfill(plan);
      else result({ ...plan, kind: "fields" });
    } catch (e) {
      if (dialog.open) fail(e);
    }
  }
  async function preview(values, back = choose) {
    filling = values.filter((v) => !v.id);
    show("Checking records", [scope(), message("Reading the saved field rules and records…")]);
    try {
      const plan = await request("/fields/preview", { revision, target, values });
      if (plan.issues.length) correct(plan);
      else if (plan.id) confirmBackfill(plan);
      else result({ ...plan, kind: "fields" });
    } catch (e) {
      fail(e, back);
    }
  }
  function rows(plan, editable) {
    const list = el("div", { class: "repair-list" });
    const inputs = [];
    for (const row of plan.rows) {
      const key = [target, row.id, row.field].join("\n");
      const title = row.id + " · " + row.field;
      const description = el(
        "span",
        { class: "repair-target" },
        el("strong", { class: "record-id", dir: "ltr" }, row.id),
        el("small", {}, el("bdi", {}, row.field), " · " + row.type + " · " + row.reason),
      );
      let value = el(
        "code",
        {},
        row.action + (Object.hasOwn(row, "value") ? " → " + JSON.stringify(row.value) : ""),
      );
      if (editable && row.action === "Correct") {
        value = input(drafts.get(key) ?? String(row.value ?? ""), {
          "aria-label": title,
          maxlength: 4096,
          placeholder: row.type === "boolean" ? "true / false" : "New value",
          oninput: () => {
            drafts.set(key, value.value);
            dirty = true;
          },
        });
        inputs.push({ row, control: value });
      }
      list.append(el("div", {}, description, value));
    }
    return { list, inputs };
  }
  function correct(plan) {
    const { list, inputs } = rows(plan, true);
    const status = message(plan.issues.join(" · "), "alert");
    const actions = [button("Back", null, editRules)];
    if (inputs.length)
      actions.push(
        button(
          "Review corrections",
          "arrow",
          () => {
            const values = [];
            for (const {
              row: { id, field, type },
              control,
            } of inputs) {
              let value = control.value;
              if (["integer", "number"].includes(type) && value.trim() !== "") value = Number(value);
              if (type === "boolean" && ["true", "false"].includes(value)) value = value === "true";
              if (value === "" || (typeof value === "number" && !Number.isFinite(value))) {
                status.textContent = "Enter a valid " + type + " for " + id + " · " + field;
                control.focus();
                return;
              }
              values.push({ id, field, value });
            }
            preview([...filling, ...values], () => correct(plan));
          },
          "primary",
        ),
      );
    show(
      "Resolve field issues",
      [
        scope(plan.database),
        message("Enter replacements for invalid fields. Existing values stay private."),
        list,
        status,
      ],
      actions,
    );
  }
  function confirmBackfill(plan, csv) {
    const operator = input(actor, {
      maxlength: 128,
      required: "",
      pattern: "[a-zA-Z0-9_.@\\-]{1,128}",
      oninput: update,
    });
    const check = checkbox("I have a backup and paused writes", false, update, true);
    const formulas = plan.format === "formulas";
    const apply = button(formulas ? "Apply recalculation" : "Apply backfill", "check", () => write(plan.id, "fields", csv?.display), "primary");
    function update() {
      actor = operator.value;
      apply.disabled = !check.querySelector("input").checked || !operator.validity.valid;
    }
    update();
    const contents = [scope(plan.database)];
    contents.push(
      message(formulas
        ? plan.rows.length + (plan.rows.length === 1 ? " formula result" : " formula results") +
          " across " + plan.changes + (plan.changes === 1 ? " record" : " records") + " · " + plan.skipped + " unchanged"
        : csv
        ? csv.name + " · " + plan.rows.length + (plan.rows.length === 1 ? " correction" : " corrections") +
          " across " + plan.changes + (plan.changes === 1 ? " record" : " records")
        : plan.changes + " to update · " + plan.skipped + " unchanged"),
      ...(editingExisting()
        ? [
            message(
              filling[0].transform
                ? "Trim " + filling[0].field
                : "Replace " +
                    JSON.stringify(filling[0].match) +
                    " with " +
                    JSON.stringify(filling[0].value) +
                    " in " +
                    filling[0].field,
            ),
          ]
        : []),
      rows(plan, false).list,
      message("Each updated record gets a new version and one audit entry."),
      label("Operator ID", operator),
    );
    contents.push(check);
    show(formulas ? "Review recalculation" : "Review backfill", contents, [
      button("Back", null, () =>
        formulas ? choose() : csv ? csv.display() : plan.rows.some((r) => r.action === "Correct") ? correct({ ...plan, issues: [] }) : editRules(),
      ),
      apply,
    ]);
  }
  const checked = (n) => n + " record" + (n === 1 ? "" : "s") + " checked";
  const revisionScope = (database) =>
    el("p", { class: "db-target" }, icon("db"), [design.name, database].filter(Boolean).join(" / "));
  function recoveryScope() {
    if (!expected) return revisionScope();
    return revisionScope(expected.kind === "fields" ? expected.target : operations.get(expected.kind));
  }
  function showChanges(changes, metadata, sourcePlan) {
    const namesForNavigation = new Set(design.modules.filter((m) => m.domain !== "iam").map((m) => m.name));
    const names = new Map();
    const rows = changes.map((sql, index) => {
      const row = describeOperation(design.name, sql, metadata?.[index]);
      const seen = names.get(row.label) || 0;
      names.set(row.label, seen + 1);
      if (seen) row.label += " · Operation " + (index + 1);
      row.columns = row.fields.map((f) => f.replace(/ [↑↓]$/, ""));
      row.field = row.columns[0] || "Shared";
      return row;
    });
    const list=el("ul",{class:"revision-list","aria-label":"Affected items"});
    const query=input("",{type:"search","aria-label":"Search operations",placeholder:"Module, column, risk or SQL",maxlength:256});
    const count=el("p",{role:"status"});
    const filters = el("div", { class: "operation-filters" });
    const options = el("details", { class:"operation-options" },
      el("summary", {}, "Filter and sort", icon("down")), filters);
    // Keep small offline reversals in view before the six filter controls.
    if (!sourcePlan?.offlineRollback || rows.length > 6) {
      const wide = matchMedia("(min-width:768px)");
      const adapt = () => { options.open = wide.matches; };
      adapt();
      wide.addEventListener("change", adapt);
      dialog.addEventListener("close", () => wide.removeEventListener("change", adapt), {once:true});
    }
    const items = new Map();
    const size = 100;
    let page = 0;
    const pageNav = el("div", { class: "operation-pages" });
    const empty = el("li", {}, "No matching operations. Change the search or clear the filters.");
    const restore = sourcePlan && returning;
    returning = undefined;
    if (restore && (rows.length !== restore.count || rows[restore.index]?.label !== restore.label))
      throw new Error("The reviewed operations changed. Reopen the plan to inspect the current source.");
    const selected=restore?.selected || {};
    let sort=restore?.sort || "order", groupBy=restore?.groupBy || "";
    const expanded=restore?.expanded || new Set();
    const single = sourcePlan && rows.length === 1;
    if (single && !restore) expanded.add(0);
    if (restore) {
      query.value = restore.query;
      options.open = restore.showFilters;
    }
    const groups = {
      service:"service", module:"module", field:"leading field", verb:"operation", risk:"risk", origin:"origin",
    };
    let rememberedTop=0;
    function render(restore, requestedPage = 0) {
      const text=query.value.trim().toLowerCase();
      const visible=rows.map((r,i)=>i).filter(i=>{
        const r=rows[i];
        return Object.entries(selected).every(([key,v])=>!v||(key === "field" ? r.columns.includes(v) : r[key]===v))&&
          [r.label, r.sql, r.risk, r.origin].join(" ").toLowerCase().includes(text);
      });
      if (groupBy || sort !== "order") visible.sort((a,b) => {
        const compare = (key) => rows[a][key].localeCompare(rows[b][key]);
        return (groupBy && compare(groupBy)) || (sort === "order" ? a-b : compare(sort));
      });
      const position = restore ? visible.indexOf(Number(restore.dataset.index)) : -1;
      page = position >= 0 ? Math.floor(position / size) : requestedPage;
      const batch = visible.slice(page * size, (page + 1) * size);
      const totals = new Map();
      if (groupBy) for (const i of visible) {
        const key = rows[i][groupBy];
        totals.set(key, (totals.get(key) || 0) + 1);
      }
      let group;
      const visibleItems = [];
      for (const index of batch) {
        if (groupBy && group !== rows[index][groupBy]) {
          group = rows[index][groupBy];
          visibleItems.push(el("li", { class:"operation-group" },
            el("h3", {}, group + " · " + totals.get(group) + " matching " +
              (totals.get(group) === 1 ? "operation" : "operations"))));
        }
        if (!items.has(index)) {
          const module = rows[index].module;
          const open = go && namesForNavigation.has(module) ? () => guard(() => {
            if (sourcePlan) {
              for (const [key, node] of items) {
                if (node.querySelector("details").open) expanded.add(key);
                else expanded.delete(key);
              }
              const id = crypto.randomUUID();
              lastOfflineVisit = {
                id, session, revision, origin: location.href, name: sourcePlan.name,
                offlineRollback: sourcePlan.offlineRollback,
                count: rows.length, index, label: rows[index].label,
                query: query.value, selected, groupBy, sort, page, expanded, showFilters: options.open,
                showSafety: sourcePlan.safety.open,
                listTop: list.scrollTop, bodyTop: body.scrollTop, dialogTop: dialog.scrollTop,
              };
              history.replaceState({ ...history.state, offlineReview: id }, "");
            }
            done();
            go("fields", module);
          }) : null;
          const element = expandedOperation(rows[index], open);
          if (expanded.has(index)) element.querySelector("details").open = true;
          element.dataset.index = String(index);
          items.set(index, element);
        }
        visibleItems.push(items.get(index));
      }
      list.replaceChildren(...(visible.length ? visibleItems : [empty]));
      pageNav.replaceChildren();
      if (visible.length > size) {
        const change = (offset) => () => {
          render(null, page + offset);
          list.querySelector("summary")?.focus();
        };
        const previous = button("Previous operations", null, change(-1));
        const next = button("Next operations", null, change(1));
        previous.disabled = page === 0;
        next.disabled = (page + 1) * size >= visible.length;
        pageNav.append(previous, el("span", {}, "Page " + (page + 1) + " of " + Math.ceil(visible.length / size)), next);
      }
      count.textContent = visible.length + " of " + rows.length +
        (rows.length === 1 ? " operation" : " operations") + " · filters affect review only";
      if (position >= 0) {
        const summary = restore.querySelector("summary");
        summary.focus({ preventScroll: true });
        summary.scrollIntoView({ block: "center" });
      } else if (!text && !Object.values(selected).some(Boolean)) list.scrollTop = rememberedTop;
    }
    function controls(){
      filters.replaceChildren();
      for(const [key,title] of [["service","Service"],["module","Module"],["field","Field"],["verb","Operation"],["risk","Risk"],["origin","Origin"]]){
        const values = new Set(key === "field" ? rows.flatMap((r) => r.columns) : rows.map((r) => r[key]));
        if (values.size < (key === "field" ? 1 : 2)) continue;
        const choices = Object.fromEntries([...values].sort().map((v) => [v,v]));
        filters.append(picker(title,{"":"All "+title.toLowerCase()+"s",...choices},selected[key] || "",v=>{selected[key]=v;render()}));
      }
      const labels = (verb) => Object.fromEntries(Object.entries(groups).map(([key,name]) => [key,verb + " " + name]));
      filters.append(
        picker("Group operations",{"":"No grouping",...labels("Group by")},groupBy,v=>{groupBy=v;render()}),
        picker("Sort operations",{order:"Revision order",...labels("By")},sort,v=>{sort=v;render()}),
      );
    }
    const clear = button("Clear filters", null, () => {
      const restore = list.querySelector("details[open]")?.closest("li");
      query.value = "";
      for (const key of Object.keys(selected)) delete selected[key];
      sort = "order";
      groupBy = "";
      controls();
      render(restore);
      if (!restore) query.focus();
    });
    list.onscroll=()=>{if(!query.value&&!Object.values(selected).some(Boolean))rememberedTop=list.scrollTop};
    query.oninput = () => render();
    if (!single) controls();
    render(null, restore?.page);
    if (restore) queueMicrotask(() => {
      if (!dialog.open || !list.isConnected) return;
      list.scrollTop = restore.listTop;
      body.scrollTop = restore.bodyTop;
      dialog.scrollTop = restore.dialogTop;
      const target = items.get(restore.index)?.querySelector("button") || query;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
    });
    if (single) return el("div", {class:"operation-review"}, list);
    return el("div",{class:"operation-review"},
      el("div",{class:"operation-search"},query,clear),options,count,pageNav,list);
  }
  function renameRevision(plan) {
    const error = message("", "alert");
    const field = input(plan.name, { maxlength: 64, "aria-describedby": "revision-help" });
    const body = el(
      "div",
      { class: "body" },
      label("Revision name", field),
      el(
        "p",
        { id: "revision-help" },
        "Start with a lowercase letter. Use lowercase letters, digits or hyphens.",
      ),
      error,
    );
    const nameDialog = modal("Rename revision", body);
    nameDialog.className = "revision-confirm";
    function discard(event) {
      if (field.value === plan.name) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const prompt = modal(
        "Discard revision name?",
        el(
          "div",
          { class: "body" },
          message("Keep the previous name, " + plan.name + ", and discard your edit."),
        ),
      );
      prompt.append(
        el(
          "footer",
          {},
          button("Keep editing", null, () => prompt.close()),
          button("Discard name", null, () => {
            prompt.close();
            nameDialog.close();
          }),
        ),
      );
    }
    nameDialog.querySelector("header button").addEventListener("click", discard, true);
    nameDialog.oncancel = discard;
    const retry = button("Cancel", null, () => nameDialog.requestClose());
    function submit() {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(field.value)) {
        error.textContent = "Enter a valid name of up to 64 characters.";
        field.setAttribute("aria-invalid", "true");
        field.focus();
        return;
      }
      nameDialog.close();
      revisionPreview(false, field.value, plan.kind==="source");
    }
    field.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    };
    field.oninput = () => {
      field.removeAttribute("aria-invalid");
      error.textContent = "";
    };
    nameDialog.append(el("footer", {}, retry, button("Update preview", "check", submit, "primary")));
    field.select();
  }
  function rollbackConfirmation(plan) {
    const changes = plan.changes;
    const confirmed = checkbox(
      "I have a backup and paused writes",
      false,
      (value) => (commit.disabled = !value),
      true,
    );
    const content = el(
      "div",
      { class: "body" },
      revisionScope(plan.database),
      message(
        "Roll back " +
          plan.file +
          " and retire " +
          changes.length +
          " unused " +
          (changes.length === 1 ? "item" : "items") +
          ".",
      ),
      showChanges(changes),
      message(
        "The revision file stays in the project. Switch to the previous source and verify the database before serving requests.",
      ),
      confirmed,
    );
    const prompt = modal("Roll back this revision?", content);
    prompt.className = "revision-confirm";
    const commit = button(
      "Roll back revision",
      null,
      () => {
        commit.disabled = true;
        prompt.close();
        write(plan.id, plan.kind);
      },
      "danger",
    );
    commit.disabled = true;
    prompt.append(
      el(
        "footer",
        {},
        button("Cancel", null, () => prompt.close()),
        commit,
      ),
    );
    prompt.querySelector("footer button").focus({ preventScroll: true });
  }
  function reviewRevision(plan) {
    const rollback = plan.kind === "rollback";
    const fileOnly = plan.kind === "source";
    const items = plan.changes.length;
    const safety = revisionSafety(design, plan);
    safety.open = Boolean(fileOnly && returning?.showSafety);
    const changes = showChanges(plan.changes, plan.operations, fileOnly ? { name: plan.name, safety } : null);
    // The file-only compiler output after a saved baseline is already a
    // delta. A live comparison can also contain unapplied revision files.
    const sinceBaseline = fileOnly && plan.baseline;
    const heading = el(
      "div",
      { class: "revision-heading" },
      el("strong", {}, plan.file),
      plan.name ? button("Rename revision", "pen", () => renameRevision(plan)) : null,
    );
    const contents = [
      revisionScope(plan.database),
      heading,
      el(
        "p",
        { class: "review-count" },
        (fileOnly?"Source only · ":checked(plan.count) + " · ") + items + " " + (items === 1 ? "change" : "changes"),
      ),
      ...(plan.reviewedAt ? [message(
        (fileOnly ? "Prepared" : "Compared") + " · " + new Date(plan.reviewedAt).toLocaleString() +
          (sinceBaseline ? "" : plan.baseline ? " · Changes since " + plan.baseline : plan.operations ? " · Initial baseline" : ""),
      )] : []),
      safety,
      sinceBaseline ? el("details", { class: "revision-delta", open: "" },
        el("summary", {}, el("span", {}, "Changes since baseline · " + plan.baseline), icon("down")),
        changes,
      ) : changes,
    ];
    const history = plan.versions;
    if (history.length) {
      const list = el("ul", { class: "revision-list" });
      for (const v of history.slice().reverse())
        list.append(
          el(
            "li",
            {},
            el(
              "span",
              { class: "number-state" + (v.phase === "applied" ? " issued" : "") },
              v.phase === "applied" ? "Applied" : "Pending",
            ),
            el("code", {}, v.file),
          ),
        );
      contents.push(
        el("details", {}, el("summary", {}, "Revision history (" + history.length + ")", icon("down")), list),
      );
    }
    const actions = [button("Cancel", null, guard)];
    if (plan.applyPermission === "restricted") {
      contents.splice(1, 0, message("Read-only review. This database account lacks migration permission. Choose a connection with the required rights.", "alert"));
      if (go) actions.push(button("Configure connection", "db", configure));
      return show("Review revision", contents, actions);
    }
    if (fileOnly) {
      contents.push(message("Create one file in "+design.name+". No database will be opened. Review the file against each deployment before applying it."));
      actions.push(button("Create revision file","check",()=>write(plan.id,plan.kind),"primary"));
      return show("Review revision file",contents,actions);
    }
    if (rollback) {
      contents.push(
        message(
          "Kimepop checks for new data again before rollback. Populated fields and irreversible changes require a separate restore.",
        ),
      );
      actions.push(button("Review rollback", "arrow", () => rollbackConfirmation(plan), "primary"));
    } else {
      const commit = button("Apply revision", "check", () => write(plan.id, plan.kind), "primary");
      commit.disabled = true;
      contents.push(
        message(
          "Apply this change across the project, then verify stored records. Keep the matching source and backup for recovery.",
        ),
        checkbox("I have a backup and paused writes", false, (value) => (commit.disabled = !value), true),
      );
      actions.push(commit);
    }
    show(rollback ? "Rollback plan" : "Review revision", contents, actions);
  }
  function configure() {
    done();
    if (originView === "connections")
      document.querySelector('.data-page button[aria-label="Add connection"]')?.focus();
    else go("connections", selected?.name);
  }
  async function needsRevisionReload(error) {
    if (!dialog.open) return true;
    if (error.httpStatus !== 422 || !persisted) return false;
    // A retry uses the revision that opened this dialog. Check the saved
    // project without adopting new files or issuing a second preview.
    const current = await request("/project").catch(() => null);
    if (!dialog.open) return true;
    if (!current?.revision || current.revision === revision) return false;
    show("Review required", [
      revisionScope(),
      message("The project changed. Reload the saved files, then review the plan again.", "alert"),
    ], [cancel, button("Reload project", "refresh", () => location.reload())]);
    return true;
  }
  async function offlineRollback() {
    if (!persisted || !design.modules.length || workspace.deployment)
      return show("Review required", [
        message("Open the main project and apply your changes before reviewing the saved revisions.", "alert"),
      ], [cancel]);
    show("Reading revisions", [revisionScope(), message("Checking saved files only…")]);
    try {
      const plan = await request("/fields/revision", { revision, wholeProject: true, offlineRollback: true });
      if (!dialog.open) return;
      if (plan.kind !== "offline-rollback" || plan.evidence !== "source" || plan.id ||
          !Array.isArray(plan.changes) || !Array.isArray(plan.operations) ||
          plan.changes.length !== plan.operations.length || plan.restoreRequired !== !plan.changes.length)
        throw new Error("Could not verify this offline rollback plan. Check the saved revision files.");
      const contents = [
        revisionScope(plan.file),
        message("No database was checked. This plan only reads saved files."),
      ];
      if (plan.restoreRequired) {
        contents.push(
          el("h3", {}, "Restore a snapshot"),
          message("This revision cannot be reversed directly. Pause writes and restore a verified backup in a separate database. Reconcile later writes before switching over."),
        );
      } else {
        const safety = el("details", { class: "revision-safety" },
          el("summary", {}, el("span", {}, "Before changing a database"), icon("down")),
          el("dl", { class: "db-facts" },
            el("div", { class: "db-fact" }, el("dt", {}, "Preparation"),
              el("dd", {}, "Pause writes and verify your backup. Choose Plan rollback to check the applied revisions and stored records.")),
            el("div", { class: "db-fact" }, el("dt", {}, "Recovery"),
              el("dd", {}, "Restore the source for " + (plan.previous || "the previous revision") +
                " and verify the database before resuming traffic.")),
          ),
        );
        safety.open = Boolean(returning?.showSafety);
        contents.push(
          message("These changes may be reversible. Populated additions block rollback."),
          safety,
          showChanges(plan.changes, plan.operations, { offlineRollback: true, safety }),
        );
      }
      show("Offline rollback plan", contents, [cancel]);
    } catch (error) {
      if (await needsRevisionReload(error)) return;
      show("Offline plan unavailable",
        [revisionScope(), message(error.message, "alert")], [cancel, button("Check again", null, offlineRollback)]);
    }
  }
  async function revisionPreview(rollback = false, name = "guided-fields", fileOnly = mode==="source") {
    if (!persisted || !design.modules.length)
      return show(
        "Review required",
        [message("Apply your project changes before reviewing the saved schema.", "alert")],
        [cancel],
      );
    show(rollback ? "Checking rollback" : "Checking revision", [
      revisionScope(),
      message(fileOnly?"Comparing saved fields and revision files…":"Checking saved fields, stored records and revision history…"),
    ]);
    try {
      const plan = await request("/fields/revision", { revision, wholeProject: true, rollback, name, fileOnly });
      if (!dialog.open) return;
      if (plan.verified) return result(plan);
      reviewRevision(plan);
    } catch (e) {
      if (await needsRevisionReload(e)) return;
      show(
        "Review required",
        [revisionScope(), message(e.message, "alert")],
        [
          cancel,
          ...(!fileOnly && go ? [button("Configure connection", "db", configure)] : []),
          ...(!fileOnly && !rollback && !workspace.deployment?.isolated
            ? [button("Prepare offline revision", "document", () => revisionPreview(false, name, true))] : []),
          ...(names.length && /backfill/i.test(e.message) ? [button("Review fields", "table", choose)] : []),
          button("Check again", null, () => revisionPreview(rollback, name, fileOnly)),
        ],
      );
    }
  }
  const reviewDatabase = databaseCare({
    persisted, mode, show, guard, cancel, request, revision, dialog, scope: revisionScope, message, write,
    actor: () => actor, edit(value,guarded) { actor=value; dirty=guarded; },
  });
  async function reviewReceipts() {
    if (!persisted || !mode?.settings)
      return show("Save changes first", [message("Apply project changes before reviewing the saved retry settings.")], [cancel]);
    show("Checking retry receipts", [revisionScope(), message("Reading the active and expired counts…")]);
    let plan;
    try {
      plan = await request("/fields/revision", {
        revision, wholeProject: true, receiptCleanup: true, settings: mode.settings,
      });
      if (!dialog.open) return;
      if (plan.kind !== "receipts" || typeof plan.database !== "string" ||
          ![plan.active, plan.count].every(n => Number.isSafeInteger(n) && n >= 0))
        throw Error("The server returned no verified receipt counts.");
    } catch (e) {
      if (dialog.open) show("Review unavailable", [revisionScope(), message(e.message, "alert")], [
        cancel, button("Check again", null, reviewReceipts),
      ]);
      return;
    }
    const identity = () => revisionScope([mode.connection, mode.driver, plan.database].join(" · "));
    const count = plan.count + (plan.count === 1 ? " receipt" : " receipts");
    const remove = () => show("Remove expired receipts?", [
      identity(),
      message("Permanently remove " + count + " with expired retry windows. This cannot be undone."),
      message("Active receipts, business records and audit history will stay in place."),
    ], [
      button("Cancel", null, done),
      button("Remove " + count, null, () => write(plan.id, "receipts", null, plan.count), "danger"),
    ]);
    const fact = (title, value) => el("div", {}, el("dt", {}, title), el("dd", {}, String(value)));
    show("Retry receipts", [
      identity(),
      el("dl", { class:"receipt-counts" }, fact("Active", plan.active), fact("Expired", plan.count)),
      message(!plan.count ? "No expired receipts to remove." : plan.restricted
        ? "This connection can only read receipts. Use a database owner connection to remove expired receipts."
        : "Only expired receipts can be removed. Requests sent after a retry window ends can create a new record."),
    ], [cancel, ...(plan.count && plan.id && !plan.restricted ? [button("Review removal", null, remove)] : [])]);
  }
  function result(data) {
    if (data.kind === "receipts" && data.status === "pending")
      return show("Removal in progress", [recoveryScope(), message("The original request is still running.")], [
        cancel, button("Check status", null, () => check(data.id), "primary"),
      ]);
    if (data.status === "pending") return unknown(data.id, "The operation is still running.");
    if (data.status !== "unconfirmed") {
      attempt = expected = null;
      try { sessionStorage.removeItem(storage); } catch {}
    }
    if (maintenance.has(data.kind)) {
      if (data.status === "rejected")
        return show("New review needed",[revisionScope(),message(data.message,"alert"),message("No changes were applied.")],
          [cancel,...(mode?.kind==="maintenance"?[button("Review again",null,reviewDatabase)]:[])]);
      if (data.status === "unconfirmed")
        return unknown(data.id,"Check the original attempt in Migration history and verify the database before continuing.",true);
      const stats=data.kind==="maintain", projection=data.kind==="repair"&&!data.target.includes(".");
      const title=stats?"Statistics refreshed":projection?"Projection rebuilt":data.kind==="repair"?"Links repaired":"Batch complete";
      const unit=stats?"object":projection?"projection row":"record";
      focusReceipt=data.id;
      return show(title,[revisionScope(),el("strong",{},data.target),message(data.applied+" "+unit+(data.applied===1?"":"s")+" processed."),
        message(stats || projection ? "Check the schema before resuming traffic." : "Review another batch until no records remain. Verify the schema before resuming traffic.")],
        [cancel,...(!stats && !projection && mode?.kind==="maintenance"?[button("Review next batch",null,reviewDatabase)]:[])]);
    }
    if (data.kind === "receipts") {
      if (data.status === "rejected")
        return show("New review needed", [revisionScope(), message(data.message, "alert"), message("No receipts were removed.")],
          [cancel, ...(mode?.settings ? [button("Review again", null, reviewReceipts)] : [])]);
      if (data.status === "unconfirmed")
        return unknown(data.id, "Removal was not confirmed. Reconcile the original attempt in Migration history before any further cleanup.", true);
      return show("Receipts removed", [revisionScope(), message("Removed " + data.applied +
        (data.applied === 1 ? " expired receipt." : " expired receipts.")),
        message("Active receipts, records and audit history are unchanged.")], [cancel]);
    }
    if (data.status === "rejected")
      return show(
        "Checks failed",
        [revisionScope(), message(data.message, "alert"), message("No changes were applied.")],
        [cancel, button("Review again", null, () => revisionPreview(data.kind === "rollback",undefined,data.kind==="source"))],
      );
    if (data.status === "unconfirmed")
      return show(
        "Outcome unknown",
        [recoveryScope(), message(data.message + " Check saved data before retrying.", "alert")],
        [
          button("Check status", null, () => check(data.id)),
          button("Check saved state", null, () => {
            try { sessionStorage.removeItem(storage); } catch {}
            location.reload();
          }),
          cancel,
        ],
      );
    dirty = false;
    if (data.project) loadProject(data.project);
    if(data.kind==="source"){
      return show(data.verified?"Revision files up to date":"Revision file created",[
        revisionScope(),
        ...(data.file?[el("code",{},data.file)]:[]),
        message(data.verified?"All saved changes are represented in the revision files.":"Review the new file in each deployment before applying it. No database was changed."),
      ],[cancel]);
    }
    const rollbackDone = data.kind === "rollback";
    const revisionDone = data.kind === "revision" || rollbackDone;
    const info = [
      revisionDone ? revisionScope(data.database) : scope(data.database),
      message(
        rollbackDone
          ? "Rollback verified. " +
              data.file +
              " is pending. Restore the previous source and verify the database before restarting."
          : revisionDone
            ? "Revision verified."
            : data.applied
              ? data.applied +
                (data.applied === 1 ? " record updated" : " records updated") +
                " · " +
                data.skipped +
                " unchanged"
              : data.format === "formulas" && data.skipped
                ? "Stored formula results and versions are current for all " + data.skipped + (data.skipped === 1 ? " record." : " records.")
              : data.skipped && editingExisting()
                ? "No matching values to change in " + data.skipped + " records."
                : data.skipped
                  ? "All " + data.skipped + " records pass the supported field checks."
                  : "No records in this module.",
      ),
    ];
    const actions = [cancel];
    if (revisionDone && data.completedAt) info.push(message(
      (rollbackDone ? "Rolled back" : "Applied") + " · " + new Date(data.completedAt).toLocaleString() +
        (data.file ? " · " + data.file : ""),
    ));
    if (revisionDone && data.reviewedAt) info.push(message("Compared · " + new Date(data.reviewedAt).toLocaleString()));
    if (!data.applied && !revisionDone && filling.length)
      actions.unshift(button("Edit rule", null, editRules));
    if (revisionDone && Number.isInteger(data.count)) info.push(message(checked(data.count)));
    if (!revisionDone && data.kind === "fields" && !data.issues?.length) {
      info.push(message("Review and verify the project revision before restarting writes."));
      actions.push(button("Review revision", "arrow", () => revisionPreview(), "primary"));
    }
    show(
      rollbackDone ? "Rollback complete" : revisionDone ? "Migration complete" : "Field check complete",
      info,
      actions,
    );
  }
  function unknown(id, text, inspectHistory = false) {
    const history = inspectHistory && (expected?.kind === "receipts" || maintenance.has(expected?.kind)) && id === expected.id;
    const openHistory = () => {
      // The durable receipt stays unknown. Clear only the matching lookup
      // shortcut, never retry the command or dismiss a different attempt.
      try {
        if (JSON.parse(sessionStorage.getItem(storage))?.id === id) sessionStorage.removeItem(storage);
      } catch {}
      focusReceipt = id;
      done();
      if (!mode?.refresh) go?.("migrations", selected?.name);
    };
    show(
      "Outcome unknown",
      [recoveryScope(), message(text, "alert"), ...(history ? [message("Attempt ID · " + id)] : [])],
      [...(history ? [button("Open migration history", null, openHistory)] : []),
        button("Check status", null, () => check(id), "primary")],
    );
  }
  let correctFile;
  function outcome(data) {
    if (!dialog.open) return;
    if (!data || data.id !== attempt || !["pending", "complete", "rejected", "unconfirmed"].includes(data.status) ||
        !operations.has(data.kind) ||
        (expected && (data.kind !== expected.kind || data.target !== expected.target)) ||
        (data.kind === "fields" && !names.includes(data.target)) ||
        (maintenance.has(data.kind) && (!expected || data.status === "complete" &&
          (!Number.isSafeInteger(data.applied) || data.applied < 0 || data.applied !== expected.count))) ||
        (data.kind === "receipts" && (data.target !== design.name || (data.status === "complete" &&
          (!Number.isSafeInteger(data.applied) || data.applied < 1 ||
           (expected?.count !== undefined && data.applied !== expected.count)))))) {
      return unknown(attempt, "No matching receipt was returned. Check the same attempt again.");
    }
    if (data.kind === "fields") target = data.target;
    if (data.kind === "fields" && data.status === "rejected") {
      attempt = expected = null;
      try { sessionStorage.removeItem(storage); } catch {}
      if (correctFile) return correctFile(data.message);
      return show("Checks failed", [scope(), message(data.message, "alert"), message("No records changed.")],
        [cancel, button("Review fields", "table", choose)]);
    }
    return result(data);
  }
  async function check(id) {
    show("Checking status", [recoveryScope(), message("Looking up the previous attempt…")]);
    try {
      const data = await request("/fields/status", { id });
      outcome(data);
    } catch (e) {
      if (e.httpStatus === 422)
        return unknown(id, "Receipt unavailable. Check the project history and database before continuing.", true);
      unknown(id, "Status unavailable. Check again before retrying.");
    }
  }
  async function write(id, kind, retry, count, care) {
    correctFile = retry;
    try {
      const identity = { id, kind, target: care ? care.target : kind === "fields" ? target : design.name, count };
      sessionStorage.setItem(storage, JSON.stringify(identity));
      expected = identity;
      attempt = id;
    } catch {
      const error = "Enable session storage so this attempt can be recovered before applying changes.";
      if (care) return show("Maintenance unavailable", [message(error,"alert")], [cancel]);
      if (kind === "receipts") return show("Removal unavailable", [message(error, "alert")], [cancel]);
      if (retry) return retry(error);
      return fail(Error(error), kind === "fields" ? editRules : () => revisionPreview(kind === "rollback"));
    }
    close.disabled = true;
    show(care ? "Running database maintenance" : kind==="receipts" ? "Removing expired receipts" : kind==="source"?"Writing revision file":kind === "rollback" ? "Rolling back revision" : "Applying migration", [
      kind === "fields" ? scope() : revisionScope(),
      message("Rechecking the approved changes…"),
    ]);
    try {
      outcome(await request("/fields/apply", { id, kind, ...(care ? {count,existing:care.existing,target:care.target,actor} : kind === "receipts" ? { count } : { actor }), confirmed: true }));
    } catch (e) {
      if (e.httpStatus === 422) {
        attempt = expected = null;
        try {
          sessionStorage.removeItem(storage);
        } catch {}
        if (care) return show("New review needed",[revisionScope(),message(e.message,"alert")],
          [cancel,button("Review again",null,reviewDatabase)]);
        if (kind === "receipts") return show("New review needed", [
          revisionScope(), message(e.message, "alert"), message("No receipts were removed."),
        ], [cancel, button("Review again", null, reviewReceipts)]);
        if (kind !== "fields")
          return show(
            "Review required",
            [revisionScope(), message(e.message, "alert")],
            [cancel, button("Review again", null, () => revisionPreview(kind === "rollback",undefined,kind==="source"))],
          );
        return retry ? retry(e.message) : fail(e);
      }
      unknown(id, "The response was lost. Check the result before retrying.");
    } finally {
      close.disabled = false;
    }
  }
  if (attempt) check(attempt);
  else if (mode === "offline-rollback") offlineRollback();
  else if (mode?.kind === "maintenance") reviewDatabase();
  else if (mode?.kind === "receipts") reviewReceipts();
  else if (persisted && mode === "formulas" && target === selected?.name && target) previewFormulas();
  else if (mode === "revision" || mode === "rollback" || mode === "source") revisionPreview(mode === "rollback", returning?.name);
  else choose();
}
