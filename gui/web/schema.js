// Open drafts in older local sessions even if their static asset allow-list
// predates the camera. Original lanes and source/target jumps still work.
const mapTools = await import("./architecture.js").then(m=>m.mapTools, error=>{
  if (error instanceof TypeError && /^https?:/.test(import.meta.url)) return null;
  throw error;
});
const inspectSource = await import("./inspector.js").then(m => m.inspectSource, error => {
  if (error instanceof TypeError && /^https?:/.test(import.meta.url)) return null;
  throw error;
});
import { responsiveChoices, el, icon, action, button, checkbox, label, input, item, picker, panel, modal, actionContext } from "./ui.js";
import {
  available,
  baselineModule,
  pendingField,
  canAddField,
  canLinkTarget,
  checkDraftField,
  revisedFieldMap,
  projectModel,
  checkFieldChange,
  checkModule,
  checkModuleGroup,
  checkPlacement,
  declarations,
  exact,
  field,
  managed,
  moduleNaming,
  moduleSpec,
  parentChoices,
  parentModule,
  relatedModules,
  serviceDesign,
  referenceDetails,
  referenceTitle,
  scalarOnly,
} from "./design.mjs";
import { indexSupport } from "./domain.mjs";
import { controls, validateOptions, patterns, generatedDefaults, defaultLabels, sharedParents, checkReferenceRequirements,
  conditionSources, conditionKinds, checkConditions, hasConditions } from "./field-options.mjs";

export function viewPicker(schema, change) {
  const group = el("div", { class: "views", role: "group", "aria-label": "Editor view" });
  for (const [name, glyph, active] of [
    ["Fields", "table", !schema],
    ["Schema", "workflow", schema],
  ]) {
    const b = button(name, glyph, () => change(name === "Schema"));
    b.setAttribute("aria-pressed", active);
    b.onkeydown = (e) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        change(e.key === "Home" ? false : e.key === "End" ? true : !schema);
      }
    };
    group.append(b);
  }
  return responsiveChoices(group);
}

const defaultExample = {
  country: "TZ",
  currency: "TZS",
  bigInteger: "9007199254740993",
  timeOnly: "09:30:00",
  duration: "1h30m",
  dateOnly: "2026-12-01",
  timestamp: "2026-12-01T09:30:00Z",
  uuid: "f34fc065-f147-4d38-b92f-308bdb020aaf",
  ulid: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  phone: "+255700000000",
  url: "https://example.org",
};
function defaultText(value) {
  if (value?.amount !== undefined) return value.amount + " " + value.currency;
  if (value?.value !== undefined) return value.value + " " + value.unit;
  return String(value);
}
export function settingsSummary(o) {
  if (!o) return "";
  return [
    o.unique ? "Unique" : o.index && "Indexed",
    o.updatable === false && "Create only",
    o.authorizeLink && "Read access required",
    o.requiredWhen && "Required condition",
    o.visibleWhen && "Visibility condition",
    o.mutableWhen && "Edit condition",
    o.minLength != null && "Min length " + o.minLength,
    o.maxLength != null && "Max length " + o.maxLength,
    o.min != null && "Min " + o.min,
    o.max != null && "Max " + o.max,
    o.minExact !== undefined && "Min " + o.minExact,
    o.maxExact !== undefined && "Max " + o.maxExact,
    o.default !== undefined && "Default " + defaultText(o.default),
    o.dynamicDefault && defaultLabels[o.dynamicDefault],
    o.pattern && patterns[o.pattern],
    o.format,
    o.scope && "Scope · " + o.scope,
    o.start && "Start " + o.start,
    o.width && o.width + " digits",
    o.fiscalMonth && "Fiscal start month " + o.fiscalMonth,
    o.onDelete && "Delete · " + o.onDelete,
    o.onArchive && "Archive · " + o.onArchive,
    o.status && "Allowed · " + o.status.join(", "),
    o.within && "Match · " + o.within,
    o.hierarchyDepth && "Parent depth · " + o.hierarchyDepth,
    o.description && "Description",
  ]
    .filter(Boolean)
    .join(" · ");
}

function numberValue(control) {
  const v = control.value.trim();
  if (!v) return undefined;
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v))
    throw Object.assign(Error("Enter a number or leave the field empty."), { invalidControl: control });
  return Number(v);
}

function relationPolicies(options) {
  const policies = el("div", { class: "rule-pair" });
  for (const [key, title, initial] of [
    ["onDelete", "On delete", "restrict"],
    ["onArchive", "On archive", "allow"],
  ]) {
    const choices = { "": "Default (" + initial + ")", restrict: "Restrict", allow: "Allow" };
    policies.append(
      label(
        title,
        picker(title, choices, options[key] || "", (value) => {
          if (value) options[key] = value;
          else delete options[key];
        }),
      ),
    );
  }
  return [
    policies,
    el(
      "p",
      {},
      "Restrict blocks the action while records refer to the target. Allow can leave references to unavailable records.",
    ),
  ];
}

// The picker adds one choice at a time. Keep selections visible and
// reversible even when the user switches to an incompatible target.
function linkRequirements(options) {
  const id = "link-rules-" + crypto.randomUUID();
  const content = el("div", { id, class: "link-options" });
  // The picker always returns to its prompt. Keep the full ordered selection
  // in the editor's change comparison, including when the section is closed.
  const selected = el("input", { type: "hidden" });
  const trigger = button("Link requirements", null, () => expand(!expanded), "link-trigger");
  trigger.setAttribute("aria-controls", id);
  trigger.append(icon("down"));
  const row = el("div", { class: "link-requirements" }, selected, trigger, content);
  let expanded, source, target, field, unavailable, match;
  function expand(value) {
    expanded = value;
    trigger.setAttribute("aria-expanded", String(value));
    content.style.display = value ? "" : "none";
  }
  expand(Boolean(options.status || options.within));
  function updateStatuses(values) {
    if (values.length) options.status = values;
    else delete options.status;
    render();
    const focus = content.querySelector("button:not(:disabled)") || trigger;
    focus.focus({ preventScroll: true });
    row.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function render() {
    const statuses = target?.statuses || [];
    const chosen = options.status || [];
    const parents = sharedParents(source, target, field);
    selected.value = JSON.stringify(chosen);
    row.hidden = !(chosen.length || statuses.length || options.within || parents.length);
    content.replaceChildren();
    unavailable = match = null;
    if (chosen.length || statuses.length) {
      const available = statuses.filter(name => !chosen.includes(name));
      const prompt = !chosen.length ? "Any status" : available.length ? "Add another status" : "No other statuses";
      const add = picker("Allowed statuses", {
        "": prompt,
        ...Object.fromEntries(available.map(name => [name, name])),
      }, "", value => { if (value) updateStatuses([...chosen, value]); });
      add.disabled = !available.length;
      content.append(label("Allowed statuses", add));
      if (chosen.length) {
        const tags = el("div", { class: "link-statuses", role: "group", "aria-label": "Selected statuses" });
        for (const name of chosen) {
          const remove = button(name, null, () => updateStatuses(chosen.filter(v => v !== name)));
          remove.setAttribute("aria-label", "Remove allowed status " + name);
          remove.append(icon("x"));
          if (!statuses.includes(name)) unavailable ||= remove;
          tags.append(remove);
        }
        content.append(tags);
      }
    }
    if (parents.length || options.within) {
      match = picker("Match field", {
        "": "No match required",
        ...Object.fromEntries(parents.map(name => [name, name])),
      }, options.within || "", name => {
        if (name) options.within = name;
        else delete options.within;
      });
      const help = el("p", { id:id + "-match" }, "Both records must link to the same parent in this field.");
      match.setAttribute("aria-describedby", help.id);
      content.append(label("Match field", match), help);
    }
  }
  function refresh(m, related, ref) {
    source = m;
    target = related;
    field = ref;
    render();
  }
  function check() {
    try {
      checkReferenceRequirements(source, target, { ...field, options });
    } catch (error) {
      expand(true);
      error.invalidControl = error.requirement === "within" ? match : unavailable;
      throw error;
    }
  }
  return { row, refresh, check };
}

// Keep an entered limit visible when the target changes. Never silently
// weaken the saved hierarchy or leave a hidden invalid control in the form.
function parentDepth(options) {
  const help = el("p", { id: "parent-help-" + crypto.randomUUID() });
  const limit = input(options.hierarchyDepth || "", {
    inputmode: "numeric", placeholder: "No limit", "aria-describedby": help.id,
  });
  const row = el("div", {}, el("div", { class: "number-scope" }, label("Maximum parent links", limit), help));
  const refresh = (local) => {
    row.hidden = !local && !limit.value.trim();
    help.textContent = local
      ? "Use 1–64 to block cycles and verify access to each parent. Leave blank for an ordinary link."
      : "Clear this limit or choose one optional parent in this module.";
  };
  function read(local) {
    const value = limit.value.trim();
    if (!value || value === "0") delete options.hierarchyDepth;
    else {
      if (!local) throw Error("Hierarchy depth only applies to a parent in this module. Clear the limit or change the related module.");
      if (!/^[1-9]\d?$/.test(value) || Number(value) > 64)
        throw Error("Use a whole hierarchy depth from 1 to 64 or leave it blank.");
      options.hierarchyDepth = Number(value);
    }
  }
  return { row, limit, refresh, read };
}

// Check related inputs together, before the generic editor handles Submit.
// Only retire feedback produced by this validator. Other failures need their
// own successful retry. Preserve existing help when associating an error.
function validateRules(dialog, check, affected, live = true) {
  const message = dialog.querySelector('form [role="alert"]');
  message.id = "rules-" + crypto.randomUUID();
  const marked = new Map();
  let previous = "";
  function validate(event) {
    if (!dialog.open || (!live && event?.type !== "submit")) return;
    let issue;
    try {
      check();
    } catch (e) {
      issue = e;
    }
    for (const [control, hint] of marked) {
      control.removeAttribute("aria-invalid");
      if (hint) control.setAttribute("aria-describedby", hint);
      else control.removeAttribute("aria-describedby");
    }
    marked.clear();
    if (issue && event?.type === "submit") {
      live = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (message.textContent && message.textContent !== previous) return;
    previous = issue?.message || "";
    if (message.textContent !== previous) message.textContent = previous;
    message.toggleAttribute("data-rule-error", Boolean(issue));
    if (!issue) return;
    const targets = issue.invalidControl ? [issue.invalidControl] : affected(issue);
    for (const control of targets) {
      const hint = control.getAttribute("aria-describedby");
      marked.set(control, hint);
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", (hint ? hint + " " : "") + message.id);
    }
    const body = message.closest(".body");
    const row = targets[0]?.closest(".body > *");
    if (body && row?.parentElement === body && row.nextElementSibling !== message) row.after(message);
    if (event?.type === "submit") {
      const details = targets[0]?.closest("details.field-conditions");
      if (details) details.open = true;
      targets[0]?.focus({ preventScroll: true });
      message.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }
  dialog.addEventListener("input", validate);
  dialog.addEventListener("change", validate);
  dialog.addEventListener("click", (event) => {
    if (event.target.closest('[role="option"], [aria-pressed]')) queueMicrotask(validate);
  });
  dialog.addEventListener("submit", validate, true);
}

// Hold edits locally until the complete set of rules validates.
function fieldConditions(m, f, draft, existing) {
  const sources = conditionSources(m, f);
  const kinds = {
    ...(!f.required ? { requiredWhen: "Required when", visibleWhen: "Visible when" } : {}),
    mutableWhen: "Editable when",
  };
  const labels = Object.fromEntries(sources.map((source) => [source.name, source.name]));
  const rows = conditionKinds.flatMap((kind) =>
    Object.entries(draft[kind] || {}).map(([name, value]) => ({ kind, name, value })),
  );
  const list = el("div", { class: "condition-rows" });
  const preview = el("div", { class: "condition-preview", "aria-live": "polite" });
  const help = el("p", {});
  const add = button("Add condition", "plus", () => {
    rows.push({ kind: Object.keys(kinds)[0], name: "" });
    draw();
    rows.at(-1).rule.focus();
    changed();
  });
  const disclosure = el(
    "details",
    { class: "field-conditions" },
    el("summary", {}, el("span", {}, "Field conditions"), icon("down")),
    el("div", { class: "condition-body" }, el("div", { class: "condition-heading" }, help, add), list, preview),
  );
  disclosure.open = !!rows.length;
  function summarize() {
    preview.replaceChildren();
    for (const kind of conditionKinds) {
      const tests = rows.filter((row) => row.kind === kind);
      if (
        !tests.length ||
        tests.some((row) => !row.name || row.value === undefined) ||
        new Set(tests.map((row) => row.name)).size !== tests.length ||
        tests.length > 4
      )
        continue;
      const when = tests
        .map(({ name, value }) => name + " is " + (value === true ? "True" : value === false ? "False" : value))
        .join(" and ");
      preview.append(
        el(
          "p",
          {},
          kind === "mutableWhen"
            ? "Edit " + f.name + " only when " + when + " before and after the change."
            : kind === "visibleWhen"
              ? "Include " + f.name + " in responses only when " + when + "."
              : "Require " + f.name + " when " + when + ".",
        ),
      );
    }
    preview.hidden = !preview.childElementCount;
  }
  const changed = () => {
    summarize();
    disclosure.dispatchEvent(new Event("input", { bubbles: true }));
  };
  function draw() {
    help.textContent = sources.length
      ? "All conditions for a rule must match."
      : "Add a public boolean or enum to use conditions.";
    add.hidden = !sources.length || rows.length >= 4 * Object.keys(kinds).length;
    list.hidden = !rows.length;
    list.replaceChildren();
    rows.forEach((row, i) => {
      const n = i + 1;
      row.rule = picker("Rule " + n, kinds, row.kind, (value) => {
        row.kind = value;
        changed();
      });
      const remove = action("Remove condition " + n, "x", () => {
        rows.splice(i, 1);
        draw();
        (rows[Math.min(i, rows.length - 1)]?.rule || add).focus();
        changed();
      });
      const valueBox = el("div", {});
      function choices() {
        const source = sources.find((s) => s.name === row.name);
        const choices =
          source?.type === "boolean"
            ? { true: "True", false: "False" }
            : Object.fromEntries(
                (source?.arg || "")
                  .split(",")
                  .filter(Boolean)
                  .map((v) => [v, v]),
              );
        row.trigger = picker("Value " + n, { "": "Choose value", ...choices }, String(row.value ?? ""), (v) => {
          row.value = v === "" ? undefined : source.type === "boolean" ? v === "true" : v;
          changed();
        });
        row.trigger.disabled = !source;
        valueBox.replaceChildren(label("Equals", row.trigger));
      }
      row.source = picker("Field " + n, { "": "Choose field", ...labels }, row.name, (v) => {
        if (row.name !== v) {
          row.name = v;
          row.value = undefined;
          choices();
          changed();
        }
      });
      choices();
      list.append(
        el(
          "div",
          { class: "condition-rule" },
          el("div", { class: "condition-title" }, label("Rule", row.rule), remove),
          el("div", { class: "condition-pair" }, label("Field", row.source), valueBox),
        ),
      );
    });
  }
  draw();
  summarize();
  function read() {
    const next = {};
    const reject = (message, invalidControl) => {
      throw Object.assign(Error(message), { invalidControl });
    };
    for (const row of rows) {
      const clause = (next[row.kind] ??= {});
      if (!row.name) reject("Choose a field for each condition.", row.source);
      if (row.value === undefined) reject("Choose a value for each condition.", row.trigger);
      if (Object.hasOwn(clause, row.name)) reject("Use each field once per rule.", row.source);
      if (Object.keys(clause).length >= 4) reject("Choose up to four conditions for each rule.", row.rule);
      clause[row.name] = row.value;
    }
    if (
      existing &&
      f.options?.visibleWhen &&
      Object.entries(f.options.visibleWhen).some(([key, value]) => next.visibleWhen?.[key] !== value)
    )
      reject("Review wider visibility in the source project before exposing existing records.", add);
    for (const kind of conditionKinds) draft[kind] = next[kind];
  }
  return { disclosure, read, invalid: (key) => rows.find((row) => row.kind === key)?.rule };
}

export function fieldDialog({ edit, design, m, f, parents, index, openField, restore, existing, stage }) {
  const parts = [m, ...parents, f].map((v) => v.name || "Field " + (index + 1));
  const path = parts.join(".");
  const identifier = el("span", {}, ...parts.flatMap((name, i) => i ? [".", el("wbr"), name] : [name]));
  const draft = { ...f.options };
  const allowed = controls(f, parents.length > 0);
  const description = el("textarea", {
    maxlength: 512,
    placeholder: "What does this field represent?",
    rows: 2,
  });
  description.value = draft.description || "";
  const body = [
    el(
      "div",
      { class: "rule-identity" },
      item(f.type, identifier, true),
      el("small", {}, f.type + (f.array ? "[]" : "")),
    ),
  ];
  const values = [];
  let target = f.arg;
  const hierarchy = allowed.hierarchyDepth && ((!f.required && !f.array) || draft.hierarchyDepth)
    ? parentDepth(draft) : null;
  const requirements = allowed.status ? linkRequirements(draft) : null;
  const related = f.type === "ref" ? relatedModules(design, m) : [];
  if (related.length) {
    body.push(
      label(
        "Related module",
        picker(
          "Related module",
          Object.fromEntries(related.map((v) => [v.name, referenceTitle(m, v)])),
          target,
          (v) => {
            target = v;
            hierarchy?.refresh(target === m.name);
            requirements?.refresh(m, related.find(candidate => candidate.name === target), f);
          },
        ),
      ),
    );
  }
  if (allowed.pattern)
    body.push(
      label(
        "Validator",
        picker("Validator", patterns, draft.pattern || "", (v) => (draft.pattern = v || undefined)),
      ),
    );
  if (allowed.onDelete) body.push(...relationPolicies(draft));
  if (requirements) {
    requirements.refresh(m, related.find(candidate => candidate.name === target), f);
    body.push(requirements.row);
    values.push(requirements.check);
  }
  if (hierarchy) {
    hierarchy.refresh(target === m.name);
    body.push(hierarchy.row);
    values.push(() => hierarchy.read(target === m.name));
  }
  if (allowed.min || allowed.minLength) {
    const pair = el("div", { class: "rule-pair" });
    for (const [k, title] of allowed.min
      ? [
          ["min", "Minimum"],
          ["max", "Maximum"],
        ]
      : [
          ["minLength", "Minimum length"],
          ["maxLength", "Maximum length"],
        ]) {
      const control = input(draft[k] ?? "", {
        inputmode: allowed.minLength ? "numeric" : "decimal",
        placeholder: "No limit",
      });
      values.push(() => (draft[k] = numberValue(control)));
      pair.append(label(title, control));
    }
    body.push(pair);
  }
  const scale = Number(f.arg?.split(",")[1]);
  const exactExample =
    allowed.minExact && Number.isInteger(scale) && scale >= 0 && scale < 38
      ? "1" + (scale ? "." + "0".repeat(scale) : "")
      : "";
  if (allowed.minExact) {
    const pair = el("div", { class: "rule-pair" });
    for (const [key, title] of [
      ["minExact", "Minimum"],
      ["maxExact", "Maximum"],
    ]) {
      const control = input(draft[key] ?? "", { inputmode: "decimal", placeholder: "No limit" });
      values.push(() => (draft[key] = control.value.trim() || undefined));
      pair.append(label(title, control));
    }
    body.push(
      pair,
      el(
        "p",
        {},
        exactExample
          ? "Enter exact amounts with " + scale + " decimal places, such as " + exactExample + "."
          : "Set precision and scale before entering exact amounts.",
      ),
    );
  }
  const computed = !parents.length && !!m.behavior?.computed?.[f.name];
  if (allowed.dynamicDefault && !computed) {
    const kind = generatedDefaults[f.type];
    let mode = draft.dynamicDefault || (draft.default !== undefined ? "fixed" : "");
    const fixed = input(draft.default ?? "", { maxlength: 512, placeholder: defaultExample[f.type] });
    const container = el("div", {});
    function showMode(value) {
      mode = value;
      container.replaceChildren(
        mode === "fixed"
          ? label("Fixed default", fixed)
          : el(
              "p",
              {},
              mode === kind
                ? "Generated once when a new record omits this field. Existing records stay unchanged."
                : "New records receive no automatic value for this field.",
            ),
      );
    }
    showMode(mode);
    values.push(() => {
      draft.dynamicDefault = mode === kind ? kind : undefined;
      draft.default = mode === "fixed" ? fixed.value : undefined;
    });
    body.push(
      label(
        "Default value",
        picker(
          "Default value",
          {
            "": "No default",
            ...(allowed.default ? { fixed: "Fixed value" } : {}),
            [kind]: defaultLabels[kind],
          },
          mode,
          showMode,
        ),
      ),
      container,
    );
  } else if (allowed.default && !computed && ["money", "quantity"].includes(f.type)) {
    const money = f.type === "money",
      amountKey = money ? "amount" : "value",
      unitKey = money ? "currency" : "unit";
    const amount = input(draft.default?.[amountKey] ?? "", {
      inputmode: "decimal",
      placeholder: exactExample,
    });
    const unit = input(draft.default?.[unitKey] ?? "", {
      maxlength: money ? 3 : 32,
      placeholder: money ? "TZS" : "kg",
    });
    body.push(
      el(
        "div",
        { class: "rule-pair" },
        label(money ? "Default amount" : "Default quantity", amount),
        label(money ? "Currency code" : "Unit", unit),
      ),
      el("p", {}, "Leave both fields empty for no default."),
    );
    values.push(
      () =>
        (draft.default =
          amount.value || unit.value
            ? {
                [amountKey]: amount.value.trim(),
                [unitKey]: unit.value.trim(),
              }
            : undefined),
    );
  } else if (allowed.default && !computed) {
    let control;
    if (["boolean", "enum"].includes(f.type)) {
      const choices = f.type === "enum" ? f.arg.split(",").filter(Boolean) : ["true", "false"];
      control = picker(
        "Default value",
        { "": "No default", ...Object.fromEntries(choices.map((v) => [v, v])) },
        String(draft.default ?? ""),
        (v) => (draft.default = v === "" ? undefined : f.type === "boolean" ? v === "true" : v),
      );
    } else {
      control = input(draft.default ?? "", {
        maxlength: 512,
        placeholder: defaultExample[f.type] || exactExample || "No default",
        ...(allowed.minExact ? { inputmode: "decimal" } : {}),
      });
      values.push(() => (draft.default = allowed.min ? numberValue(control) : control.value || undefined));
    }
    control.dataset.ruleDefault = "";
    body.push(label("Default value", control));
  }
  body.push(label("Description", description));
  const flags = el("div", { class: "rule-flags" });
  if (allowed.unique)
    flags.append(checkbox("Unique", !!draft.unique, (v) => (draft.unique = v || undefined), true));
  if (allowed.index)
    flags.append(checkbox("Indexed", !!draft.index, (v) => (draft.index = v || undefined), true));
  const scoped = !parents.length && m.fields.some((other) => other.options?.scope === f.name);
  if (allowed.updatable && (f.immutable || (scoped && draft.updatable === false)))
    body.push(
      el(
        "p",
        {},
        f.immutable
          ? "This field is immutable in the saved source."
          : "Create only is required while this field is used as a numbering scope.",
      ),
    );
  else if (allowed.updatable)
    flags.append(
      checkbox(
        "Create only",
        draft.updatable === false,
        (v) => (draft.updatable = v ? false : undefined),
        true,
      ),
    );
  if (flags.childElementCount) body.push(flags);
  const conditions = allowed.mutableWhen && !computed && (!m.lockedIndexes?.includes(f.name) || hasConditions(f))
    ? fieldConditions(m, f, draft, existing) : null;
  if (conditions) body.push(conditions.disclosure);
  if (design.runtime === "node" && design.nodeDatabase !== "mongodb" && allowed.index)
    body.push(
      el("p", {}, "After saving the source, inspect physical indexes under Migrations → Review indexes."),
    );
  if (existing)
    body.push(
      el(
        "p",
        {},
        "Review existing data before tightening rules. Applying changes updates source files only.",
      ),
    );
  let dirty = false;
  function readOptions() {
    values.forEach((read) => read());
    conditions?.read();
    draft.description = description.value.trim() || undefined;
    const options = Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== undefined));
    validateOptions({ ...f, options }, parents.length > 0);
    if (conditions) checkConditions({ ...f, options }, m);
    return options;
  }
  const jump =
    openField &&
    button(
      "Edit field",
      "pen",
      () => {
        if (dirty) dialog.querySelector("form").requestSubmit();
        else dialog.close();
        if (!dialog.open) openField();
      },
      "plain lead",
    );
  const dialog = edit(
    "Field settings",
    "Apply settings",
    body,
    () => {
      const options = readOptions();
      checkFieldChange(m, f, { ...f, options, arg: target }, design);
      if (stage) return stage(options, target);
      if (target !== f.arg || options.hierarchyDepth || options.status || options.within) {
        const proposed = { ...f, options, arg: target };
        checkDraftField(
          design,
          m,
          m.fields.map((field) => (field === f ? proposed : field)),
          proposed,
        );
        f.arg = target;
      }
      if (Object.keys(options).length) f.options = options;
      else delete f.options;
    },
    jump,
    () => path,
  );
  dialog.classList.add("field-settings");
  validateRules(dialog, readOptions, (issue) => {
    const rule=issue.condition && conditions?.invalid(issue.condition);
    if (rule) return [rule];
    if (hierarchy && /hierarchy/i.test(issue.message)) return [hierarchy.limit];
    if (/description/i.test(issue.message)) return [description];
    const defaultField = dialog.querySelector("[data-rule-default]");
    if (defaultField && /default/i.test(issue.message)) return [defaultField];
    const fields = [...dialog.querySelectorAll(".rule-pair input")];
    if (/minimum|maximum|length|bound|number/i.test(issue.message) && fields.length) return fields;
    const active = document.activeElement;
    return dialog.contains(active) && active.matches("input,textarea,.picker") ? [active] : [];
  });
  if (jump) {
    const changed = () => {
      dirty = true;
      jump.setAttribute("aria-label", "Apply and edit field");
      jump.setAttribute("aria-description", "Apply these settings and edit " + path + " in Fields.");
      jump.querySelector("span").textContent = "Apply and edit field";
    };
    dialog.addEventListener("input", changed);
    dialog.addEventListener("click", (event) => {
      if (event.target.closest('[role="option"]')) changed();
    });
  }
  dialog.addEventListener("close", restore);
}

// Only the source definition changes. Existing IAM modules can still be
// referenced and inspected, but their declarations belong to the preset.
function relationshipSources(design, managedIAM) {
  return design.modules.filter((m) => !managedIAM(m) && relatedModules(design, m).length);
}

export function relationshipDialog(design, selected, edit, select, managedIAM, initialTarget, connected) {
  const available=relationshipSources(design, managedIAM);
  const sources=design.architecture&&selected?available.filter(m=>(m.service||design.name)===(selected.service||design.name)):available;
  if (!sources.length) return;
  let source = sources.includes(selected) ? selected : sources[0];
  let target;
  const ref = field("", "ref");
  const options = {};
  const hierarchy = parentDepth(options);
  const requirements = linkRequirements(options);
  let requiredChoice = false, uniqueChoice = false, arrayChoice = false;
  const required = checkbox("Required", false, (value) => { requiredChoice = value; cardinality(); }, true);
  const multiple = checkbox("Array", false, (value) => {
    arrayChoice = value;
    if (value) uniqueChoice = false;
    cardinality();
  }, true);
  const unique = checkbox("One to one", false, (value) => { uniqueChoice = value; cardinality(); }, true);
  function cardinality() {
    // A required self-link leaves no valid first row. Optional unique
    // references also differ across engines in how they index absent IDs.
    const self = source.name === target;
    const scalarOnly = source.behavior?.storage === "relational";
    ref.array = !scalarOnly && arrayChoice;
    const one = !self && !ref.array && uniqueChoice;
    if (one) options.unique = true;
    else delete options.unique;
    ref.required = !self && (one || requiredChoice);
    Object.assign(required.querySelector("input"), { disabled: self || one, checked: ref.required });
    Object.assign(unique.querySelector("input"), { disabled: self || ref.array, checked: one });
    Object.assign(multiple.querySelector("input"), { disabled: one || scalarOnly, checked: ref.array });
    hierarchy.refresh(self && !ref.array);
  }
  const name = input("", { required: "", placeholder: "category" });
  const destination = el("div", {});
  const choices = (list) => Object.fromEntries(list.map((m) => [m.name, m.name]));
  const guidance = el("p", {});
  function chooseTarget(value) {
    target = value;
    requirements.refresh(source, relatedModules(design, source).find(m => m.name === value), ref);
    cardinality();
    name.placeholder = source.name === value ? "parentId" : value.split("/").at(-1);
    guidance.textContent = source.behavior?.storage === "relational"
      ? "Relational columns store one ID. Use a linking module for multiple records."
      : source.name === value
      ? "Parent links stay optional so you can create a first record. Choose a different module for one to one."
      : "Array links several records. One to one requires a unique target for every record.";
  }
  function refresh() {
    const targets = relatedModules(design, source);
    chooseTarget((targets.includes(initialTarget) ? initialTarget : targets[0]).name);
    initialTarget = undefined;
    destination.replaceChildren(
      label(
        "To module",
        picker("To module", Object.fromEntries(targets.map((m) => [m.name, referenceTitle(source, m)])), target, chooseTarget),
      ),
    );
  }
  refresh();
  const from = picker("From module", choices(sources), source.name, (v) => {
    source = sources.find((m) => m.name === v);
    refresh();
  });
  function checkRelationship() {
    if (!canAddField(source.fields)) throw Error("Use up to 256 fields including nested properties per module.");
    ref.name = name.value.trim();
    ref.arg = target;
    hierarchy.read(target === source.name);
    requirements.check();
    if (Object.keys(options).length) ref.options = options;
    else delete ref.options;
    checkDraftField(design, source, [...source.fields, ref], ref);
  }
  const dialog = edit(
    "Add relationship",
    "Add relationship",
    [
      el("div", { class: "rule-pair" }, label("From module", from), destination),
      label("Field name", name),
      ...relationPolicies(options),
      requirements.row,
      el(
        "div",
        { class: "rule-flags" },
        required, multiple, unique,
      ),
      hierarchy.row,
      guidance,
    ],
    () => {
      source.fields.push(ref);
      connected?.(source,ref);
      select(source);
    },
    undefined,
    () => source.name + "." + (name.value.trim() || "relationship"),
  );
  dialog.classList.add("field-settings");
  validateRules(dialog, checkRelationship, (e) => [/hierarchy/i.test(e.message) ? hierarchy.limit : name], false);
  dialog.addEventListener("close", () => {
    if (!source.fields.includes(ref)) return;
    const row = Array.from(document.querySelectorAll(".schema-row button, button.schema-row")).find(
      (r) => r.getAttribute("aria-label") === "Configure " + source.name + "." + ref.name,
    );
    row?.focus({preventScroll:true});
    row?.closest(".map-frame")?.scrollIntoView({block:"nearest"});
  });
  const summary = el("p",{role:"status"});
  const suggest = button("Suggest field name",null,()=>{
    const leaf=target.split("/").at(-1);
    const base=target===source.name?(ref.array?"related":"parent")+leaf.charAt(0).toUpperCase()+leaf.slice(1):leaf;
    name.value=base+(ref.array?"Ids":"Id");
    name.dispatchEvent(new Event("input", { bubbles: true }));
    describe();
  });
  function describe(){
    const cardinality = ref.array ? "Many to many · IDs are stored here without a junction table." :
      options.unique ? "One to one · each target can be used once." : "Many to one · a target may be shared.";
    const { enforcement } = referenceDetails(design, { ...ref, options }, source);
    summary.textContent=source.name+"."+(name.value || "…")+" stores "+(ref.array?"a list of IDs":"one ID")+" for "+target+" · "+(ref.required?"Required":"Optional")+" · Archive "+(options.onArchive||"allow")+" · Delete "+(options.onDelete||"restrict") + ". " + cardinality + " " + enforcement + ".";
  }
  dialog.querySelector(".body").append(suggest,summary);
  for(const event of ["input","change","click"])dialog.addEventListener(event,()=>queueMicrotask(describe));
  describe(); name.focus();
}

const ns = "http://www.w3.org/2000/svg";
function svg(tag, attrs) {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

let observer, linkObserver, layoutFrame, cleanupSchema, redrawLinks;
export function stopDiagram(stay = false) {

  linkObserver?.disconnect();
  cleanupSchema?.();
  cleanupSchema = redrawLinks = null;
  observer?.disconnect();
  cancelAnimationFrame(layoutFrame);
}

// Use the gutters between columns, including when cards grow or wrap.
// On small screens, route every relationship through the outer gutter.
// Snap points are fractions of an edge so they survive reflow and resizing.
function nearestPort(r,p){
  const u=(p.clientX-r.left)/r.width,v=(p.clientY-r.top)/r.height;
  const [side,ratio]=[[0,u,Math.abs(v*r.height)],[1,v,Math.abs((1-u)*r.width)],[2,u,Math.abs((1-v)*r.height)],[3,v,Math.abs(u*r.width)]].sort((a,b)=>a[2]-b[2])[0];
  return [side,Math.min(.95,Math.max(.05,Math.round(ratio*20)/20))];
}
function pointAt(rect,[side,t]){
  return [rect.left+[t,1,t,0][side]*rect.width,rect.top+[0,t,1,t][side]*rect.height,side];
}
function wirePath(a,b,source,target,origin){
  const outside=([x,y,s])=>[x+[0,18,0,-18][s],y+[-18,0,18,0][s]];
  const p=outside(a),q=outside(b);
  const xs=[(p[0]+q[0])/2,Math.min(source.left,target.left)-18,Math.max(source.right,target.right)+18,p[0],q[0]];
  const ys=[(p[1]+q[1])/2,Math.min(source.top,target.top)-18,Math.max(source.bottom,target.bottom)+18,p[1],q[1]];
  const candidates=[];
  for(const x of xs) candidates.push([p,[x,p[1]],[x,q[1]],q]);
  for(const y of ys) candidates.push([p,[p[0],y],[q[0],y],q]);
  for(const x of xs)for(const y of ys)candidates.push([p,[x,p[1]],[x,y],[q[0],y],q],[p,[p[0],y],[x,y],[x,q[1]],q]);
  function cost(route){
    let total=0;
    for(let i=1;i<route.length;i++){
      const [x,y]=route[i-1],[u,v]=route[i];
      total+=Math.abs(u-x)+Math.abs(v-y)+3;
      for(const r of [source,target])if(Math.max(x,u)>r.left&&Math.min(x,u)<r.right&&Math.max(y,v)>r.top&&Math.min(y,v)<r.bottom)total+=1e6;
    }
    return total;
  }
  let best,score=Infinity;
  for(const c of candidates){const value=cost(c);if(value<score){score=value;best=c}}
  return "M"+[a,...best,b].map(([x,y])=>(x-origin.left)+" "+(y-origin.top)).join(" L");
}
function cardWires(ctx,canvas,cards,signal,refreshTrace){
  const {scope,design,managedIAM,addRelationship,edit}=ctx;
  const key=l=>"kimepop.ports.1."+JSON.stringify([scope,l.source,l.name,l.target]);
  const valid=p=>Array.isArray(p)&&[0,1,2,3].includes(p[0])&&p[1]>=0&&p[1]<=1;
  function read(l){
    try{
      const pair=JSON.parse(localStorage.getItem(key(l)));
      if(valid(pair?.tail)&&valid(pair?.head))return pair;
    }catch{}
  }
  function write(l,pair){
    try{localStorage.setItem(key(l),JSON.stringify(pair))}catch{}
  }
  const owner=card=>[...cards.keys()].find(m=>cards.get(m)===card);
  const lookup=name=>[...cards.keys()].find(m=>m.name===name);
  const rect=m=>cards.get(m).getBoundingClientRect();
  function reattach(l,source,target,pair){
    const original=lookup(l.source), field=l.field;
    const name=input(field.name,{required:""});
    const review=el("p",{role:"status"});
    const describe=()=>review.textContent=l.source+"."+l.name+" → "+l.target+" becomes "+source.name+"."+name.value+" → "+target.name+".";
    name.oninput=describe;describe();
    edit("Change relationship endpoint","Change endpoint",[review,label("Reference name",name),
      el("p",{},"Existing IDs are not converted or copied. Check dependent rules and plan a backfill before applying source changes.")],()=>{
      if(!original.fields.includes(field)||!relatedModules(design,source).includes(target)||managedIAM(original)||managedIAM(source))throw Error("Choose a valid relationship in the same service.");
      const copy={...field,name:name.value.trim(),arg:target.name};
      if(source!==original&&!canAddField(source.fields))throw Error("The new source module is full.");
      checkFieldChange(original,field,source===original?copy:null,design);
      const old=original.fields;
      const next=source===original?old.map(f=>f===field?copy:f):[...source.fields,copy];
      const remaining=old.filter(f=>f!==field);
      const mapping=revisedFieldMap(design,original,field.name,source===original?copy.name:null,source===original?next:remaining);
      if(source!==original)original.fields=remaining;
      try{checkDraftField(design,source,next,copy)}catch(err){original.fields=old;throw err}
      source.fields=next;
      if(mapping)design.architecture=projectModel.architectureFor({...design,architecture:mapping});
      write({source:source.name,name:copy.name,target:target.name},pair);
      traces.set(design,source.name+"."+copy.name+" → "+target.name);
      ctx.select(source);
    });
  }
  function defaults(l){
    const source = rect(lookup(l.source)), target = rect(lookup(l.target));
    const row = wireSource(l).getBoundingClientRect();
    const title = cards.get(lookup(l.target)).querySelector(".entity-head").getBoundingClientRect();
    const ratio = (box, card) => box.height && card.height
      ? Math.max(0, Math.min(1, (box.top + box.height / 2 - card.top) / card.height))
      : .5;
    const same = Math.abs(row.left - title.left) < 3;
    const right = row.left < title.left && !same;
    return {
      tail: [right ? 1 : 3, ratio(row, source)],
      head: [right || same ? 3 : 1, ratio(title, target)],
    };
  }
  let drag,block=false;
  function start(e,l,end){
    if(e.button!==0||!e.isPrimary||canvas.matches(".schema-editing,.schema-linking,.schema-arranging"))return;
    if (!l) {
      if (e.target.closest(".schema-link,.schema-grip,.schema-line-hit,input,textarea,form,[data-endpoint],.entity-head .icon,.map-caption,.map-resize")) return;
      // Header movement and connector creation must never compete for capture.
      if (e.target.closest(".entity-head") && mapTools && !e.altKey) return;
    }
    let source=l?lookup(l.source):owner(e.target.closest("article"));
    const original=source;
    if(!source||(!l&&managedIAM(source)))return;
    block=false;
    const pair=l?(read(l)||defaults(l)):{tail:nearestPort(rect(source),e)};
    const id=e.pointerId;
    let ghost,marked,target,attached;
    const events=new AbortController(),options={capture:true,signal:events.signal};
    const finish=commit=>{
      events.abort();drag=null;marked?.classList.remove("wire-target");ghost?.remove();
      if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
      if(!ghost||!commit||!attached)return;
      if(l){
        if(source!==original||target.name!==l.target)reattach(l,source,target,pair);
        else {
          write(l,pair);
          traces.set(design,l.source+"."+l.name+" → "+l.target);
          refreshTrace();
          redrawLinks?.();
        }
        return;
      }
      addRelationship(source,target,(m,f)=>{
        if(m===source&&f.arg===target.name)write({source:m.name,name:f.name,target:f.arg},pair);
        traces.set(design,m.name+"."+f.name+" → "+f.arg);
      });
    };
    drag=()=>finish(false);
    function move(p){
      if(p.pointerId!==id)return;
      if(!ghost){
        if(Math.hypot(p.clientX-e.clientX,p.clientY-e.clientY)<6)return;
        block=true;canvas.setPointerCapture(id);
        ghost=svg("svg",{class:"snap-preview","aria-hidden":"true"});
        document.body.append(ghost);
      }
      p.preventDefault();
      const hit = document.elementFromPoint(p.clientX, p.clientY);
      let over = owner(hit?.closest("article"));
      // The visible handle straddles the card edge. Allow a small miss
      // outside the border, but never snap through an unrelated overlay.
      if (!over && canvas.contains(hit)) {
        let nearest = 10;
        for (const m of cards.keys()) {
          const r = rect(m);
          const distance = Math.hypot(
            Math.max(0, r.left - p.clientX, p.clientX - r.right),
            Math.max(0, r.top - p.clientY, p.clientY - r.bottom),
          );
          if (distance < nearest) {
            nearest = distance;
            over = m;
          }
        }
      }
      source = original;
      target = l ? lookup(l.target) : null;
      const tail = end === "tail";
      const fixed = tail ? target : source;
      const current = tail ? source : target;
      const canChange = !l || (l.field.type === "ref" && !managedIAM(original));
      attached = over && (over === current || (canChange && (!tail || !managedIAM(over))
        && relatedModules(design, fixed, false).includes(over)));
      marked?.classList.remove("wire-target");
      marked = attached ? cards.get(over) : null;
      marked?.classList.add("wire-target");
      if (attached) {
        if (tail) source = over;
        else target = over;
        pair[end] = nearestPort(rect(over), p);
      }
      const free = [p.clientX, p.clientY];
      const a = tail && !attached ? free : pointAt(rect(source), pair.tail);
      const b = !tail && !attached ? free : pointAt(rect(target), pair.head);
      const path = attached
        ? wirePath(a, b, rect(source), rect(target), { left: 0, top: 0 })
        : "M" + a[0] + " " + a[1] + " L" + b[0] + " " + b[1];
      const tip = arrow(b[0], b[1], b[2] ?? 3);
      if (!attached) {
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        tip.setAttribute("transform", "translate(" + b[0] + " " + b[1] + ") rotate(" + angle + ")");
      }
      ghost.replaceChildren(svg("path", { d: path }),
        ...[a, b].map(([cx, cy]) => svg("circle", { cx, cy, r: 6 })), tip);
    }
    document.addEventListener("pointermove",move,options);
    document.addEventListener("pointerup",p=>{if(p.pointerId===id){if(ghost)move(p);finish(true)}},options);
    document.addEventListener("pointercancel",()=>finish(false),options);
    document.addEventListener("keydown",p=>{if(p.key==="Escape"){p.preventDefault();p.stopPropagation();finish(false)}},options);
    window.addEventListener("blur",()=>finish(false),{signal:events.signal});
  }
  signal.addEventListener("abort",()=>drag?.(),{once:true});
  canvas.addEventListener("pointerdown",e=>start(e,null,"head"),{signal});
  canvas.addEventListener("click",e=>{if(block&&e.detail){e.preventDefault();e.stopImmediatePropagation();block=false}},{capture:true,signal});
  canvas.addEventListener("pointerdown",()=>block=false,{capture:true,signal});
  function arrow(x,y,side){
    return svg("path",{d:"M-8 -6 L0 0 L-8 6",transform:"translate("+x+" "+y+") rotate("+[90,180,270,0][side]+")"});
  }
  const automatic = new WeakMap();
  function route(link, origin) {
    const pair = read(link);
    if (!pair) {
      if (automatic.has(link)) automatic.get(link)(defaults(link));
      return;
    }
    const source = lookup(link.source), target = lookup(link.target);
    if (!source || !target) return;
    const from = rect(source), to = rect(target);
    const a = pointAt(from, pair.tail), b = pointAt(to, pair.head);
    return {
      x: a[0] - origin.left, y: a[1] - origin.top,
      endX: b[0] - origin.left, endY: b[1] - origin.top,
      angle: [90, 180, 270, 0][b[2]],
      d: wirePath(a, b, from, to, origin),
    };
  }
  function handle(link, end) {
    const dot = svg("circle", { r: 6, "data-endpoint": end });
    dot.addEventListener("pointerdown", e => {
      e.stopPropagation();
      start(e, link, end);
    });
    return dot;
  }
  function controls(l,container){
    const source=lookup(l.source),target=lookup(l.target);
    if(!l.field||!target)return;
    const saved = read(l);
    const pair = saved || defaults(l);
    const sync = [];
    // An auto-routed link can be selected before the cards are laid out.
    // Track its actual endpoints until a developer explicitly places one.
    if (!saved) automatic.set(l, next => {
      if (container.isConnected) for (const update of sync) update(next);
    });
    for(const end of ["tail","head"]){
      const name=end==="head"?"Arrowhead":"Tail";
      const meter = el("span", { "aria-hidden": "true" });
      const position = el("input", {
        type: "range", min: 5, max: 95, step: 5, "aria-label": name + " position",
      });
      function describePosition() {
        position.value = String(Math.round(pair[end][1] * 20) * 5);
        meter.textContent = position.value + "%";
        const origin = pair[end][0] % 2 ? "top" : "left";
        position.title = meter.textContent + " from the " + origin;
        position.setAttribute("aria-valuetext", position.title);
      }
      function setPosition(side, percent) {
        automatic.delete(l);
        pair[end] = [side, percent / 100];
        describePosition();
        write(l, pair);
        redrawLinks?.();
      }
      function edgePicker() {
        const control = picker(name, {0:"Top",1:"Right",2:"Bottom",3:"Left"}, String(pair[end][0]),
          v => setPosition(Number(v), 50));
        control.dataset.portLabel = name;
        return control;
      }
      let side = edgePicker();
      sync.push(next => {
        const changed = next[end][0] !== pair[end][0];
        pair[end] = next[end];
        if (changed) {
          const focused = document.activeElement === side;
          const replacement = edgePicker();
          side.replaceWith(replacement);
          side = replacement;
          if (focused) side.focus({ preventScroll: true });
        }
        describePosition();
      });
      position.oninput = () => setPosition(pair[end][0], Number(position.value));
      describePosition();
      container.append(el("div", { class: "wire-placement" }, side,
        el("div", { class: "wire-offset" }, position, meter)));
    }
    if(l.field.type!=="ref"||managedIAM(source)||managedIAM(target))return;
    const alternatives=[...cards.keys()].filter(m=>m!==source&&m!==target&&(m.service||design.name)===(source.service||design.name));
    if(alternatives.length){
      const options={};
      for(const m of alternatives){
        if(!managedIAM(m))options["tail/"+m.name]="Tail · "+m.name;
        options["head/"+m.name]="Arrowhead · "+m.name;
      }
      container.append(picker("Change endpoint",options,"",v=>{
        if(!v)return;
        const i=v.indexOf("/"),m=lookup(v.slice(i+1));
        if(m)reattach(l,v.startsWith("tail/")?m:source,v.startsWith("head/")?m:target,pair);
      }, { command: true }));
    }
    const title="Reverse "+source.name+"."+l.name;
    const reverse=button(title,"refresh",()=>{
      const field=l.field;
      const name=input(source.name.split("/").at(-1)+(field.array?"Ids":"Id"),{required:""});
      edit(title,"Reverse relationship",[
        el("p",{}, "Remove "+source.name+"."+l.name+" and store a reference to "+source.name+" on "+target.name+". Existing data is not moved. Review dependent code and backfill before applying source."),
        label("New reference name",name),el("p",{},settingsSummary(field.options))
      ],()=>{
        checkFieldChange(source,field,null,design);
        const copy={...field,name:name.value.trim(),arg:source.name};
        const prior=source.fields;
        const remaining=prior.filter(f=>f!==field);
        const mapping=revisedFieldMap(design,source,field.name,null,remaining);
        source.fields=remaining;
        try{
          if(!canAddField(target.fields))throw Error("The target module already has 256 fields including nested properties.");
          checkDraftField(design,target,[...target.fields,copy],copy);
          target.fields.push(copy);
        }catch(e){source.fields=prior;throw e}
        if(mapping)design.architecture=projectModel.architectureFor({...design,architecture:mapping});
        write({source:target.name,name:copy.name,target:source.name},{tail:pair.head,head:pair.tail});
        traces.set(design,target.name+"."+copy.name+" → "+source.name);
        ctx.select(target);
      });
    });
    reverse.querySelector("span").textContent="Reverse";
    container.append(reverse);
  }
  return { route, handle, controls };
}

// A collapsed field has a zero rectangle at the page origin. Its visible
// header takes over as the source until the card expands again.
function wireSource(link) {
  const constrained = link.row.closest(".map-collapsed, .map-sized");
  if (!constrained) return link.row;
  const header = constrained.querySelector(".entity-head");
  if (constrained.classList.contains("map-collapsed")) return header;
  // Scrolling a resized body can hide the reference. Until the field is
  // back in view, attach to its card, just as for a collapsed module.
  const field = link.row.getBoundingClientRect();
  const body = link.row.closest(".schema-fields").getBoundingClientRect();
  const mid = field.top + field.height / 2;
  return mid >= body.top && mid <= body.bottom ? link.row : header;
}

function autoRoute(link, head, i, box) {
  const a = wireSource(link).getBoundingClientRect();
  const b = head.getBoundingClientRect();
  const same = Math.abs(a.left - b.left) < 3;
  const right = a.left < b.left && !same;
  const x = (right ? a.right : a.left) - box.left;
  const y = a.top + a.height / 2 - box.top;
  const endX = (right || same ? b.left : b.right) - box.left;
  const endY = b.top + b.height / 2 - box.top;
  const mid = same ? x - 10 - (i % 3) * 4 : (x + endX) / 2 + ((i % 5) - 2) * 6;
  return {
    x, y, endX, endY, angle: right || same ? 0 : 180,
    d: "M" + x + " " + y + " H" + mid + " V" + endY + " H" + endX,
  };
}

function connection(link, index, editLink, wires) {
  const group = svg("g", {});
  const line = svg("path", { "data-link": index });
  const start = svg("circle", { r: 4 });
  const tip = svg("path", { d: "M-6 -5 L0 0 L-6 5" });
  const hit = svg("path", { class: "schema-line-hit" });
  hit.addEventListener("click", () => editLink(link));
  group.append(line, start, tip, hit);
  const tail = link.field && wires.handle(link, "tail");
  const head = link.field && wires.handle(link, "head");
  if (tail) group.append(tail, head);
  const position = (node, x, y) => {
    node.setAttribute("cx", x);
    node.setAttribute("cy", y);
  };
  function update({ x, y, endX, endY, angle, d }) {
    line.setAttribute("d", d);
    hit.setAttribute("d", d);
    position(start, x, y);
    tip.setAttribute("transform", "translate(" + endX + " " + endY + ") rotate(" + angle + ")");
    if (tail) {
      position(tail, x, y);
      position(head, endX, endY);
    }
  }
  return { group, update };
}

function connect(canvas, links, heads, editLink, wires) {
  const layer = svg("svg", { class: "connections", "aria-hidden": true });
  canvas.prepend(layer);
  let selection;
  const paths = new Map();
  function draw() {
    const box = canvas.getBoundingClientRect();
    // Read every affected route before changing any SVG attributes. Updating
    // one path and then measuring the next forces a layout for every caller
    // of a shared target. Keep the hit targets and active listeners in place.
    const moving = canvas.matches(".map-free.schema-arranging") && canvas.querySelector(".schema-moving");
    const updates = [];
    const rebuild = !moving && (paths.size !== links.length || links.some(link => !paths.has(link)));
    if (rebuild) paths.clear();
    const group = document.createDocumentFragment();
    for (const [i, link] of links.entries()) {
      const head = heads.get(link.target);
      if (!head) continue;
      let path = paths.get(link);
      if (path && moving && !link.row.closest(".schema-moving") && !head.closest(".schema-moving")) continue;
      if (!path) {
        path = connection(link, i, editLink, wires);
        paths.set(link, path);
        group.append(path.group);
      }
      const route = wires.route(link, box) || autoRoute(link, head, i, box);
      updates.push({ path, route, active: link === selection });
    }
    layer.setAttribute("viewBox", "0 0 " + box.width + " " + box.height);
    for (const { path, route, active } of updates) {
      path.update(route);
      path.group.classList.toggle("selected", active);
    }
    if (rebuild) layer.replaceChildren(group);
    else if (group.childElementCount) layer.append(group);
    const selected = paths.get(selection)?.group;
    if (selected && selected !== layer.lastElementChild) layer.append(selected);
  }
  redrawLinks = draw;
  linkObserver = new ResizeObserver(draw);
  linkObserver.observe(canvas);
  for (const node of canvas.querySelectorAll("article, .schema-row, .entity-head"))
    linkObserver.observe(node);
  return (next) => {
    selection = next;
    layer.classList.toggle("tracing", !!selection);
    if (canvas.isConnected) draw();
  };
}

// The path is a visual cue. Keyboard users can follow the same connection
// without finding a narrow pointer target or scrolling through every module.
const traces = new WeakMap();
function traceControls(design, links, heads, render, wires, navigate, bindHistory) {
  const toolbar = el("div", { class: "schema-trace" });
  const controls = el("div", { class: "trace-controls" });
  const jumps = el("div", { class: "trace-jumps", role: "group", "aria-label": "Trace navigation" });
  const description = el("p", { role: "status", class: "domain-note" });
  const options = { "": "All relationships" };
  const labels = links.map(({ source, name, target }, index) => {
    const value = source + "." + name + " → " + target;
    options[index] = value;
    return value;
  });
  function inspect(key, picked = false) {
    const active = links[key];
    for (const head of heads.values()) head.classList.remove("trace-target");
    for (const link of links) link.row.classList.remove("trace-source");
    jumps.replaceChildren();
    controls.replaceChildren();
    render(active, picked && labels[key] !== traces.get(design));
    if (!active) {
      traces.delete(design);
      description.textContent = "";
      return;
    }
    const { row, target, field } = active;
    const head = heads.get(target);
    traces.set(design, labels[key]);
    row.classList.add("trace-source");
    head?.classList.add("trace-target");
    description.textContent = [
      field ? (field.required ? "Required" : "Optional") : "Parent",
      field?.array ? "Multiple records" : "One record",
      ...(field?.type === "ref"
        ? [
            referenceDetails(design, field).enforcement,
            "Delete · " + (field.options?.onDelete || "restrict"),
            "Archive · " + (field.options?.onArchive || "allow"),
            field.options?.status && "Allowed · " + field.options.status.join(", "),
            field.options?.within && "Match · " + field.options.within,
          ]
        : []),
      !head && "Target unavailable. Choose a valid related module.",
    ]
      .filter(Boolean)
      .join(" · ");
    function endpoint(title, icon, label, module, node) {
      const control = button(title, icon, () => navigate(module, node));
      control.title = title + " · " + label;
      control.setAttribute("aria-description", label);
      control.append(el("small", { "aria-hidden": "true" }, label));
      jumps.append(control);
    }
    endpoint(field ? "Source field" : "Source module", "table", active.source + (field ? "." + active.name : ""),
      active.source, field ? row.querySelector(".schema-settings") || row : row.closest("article").querySelector("button"));
    if (head) wires.controls(active, controls);
    if (head) endpoint("Target module", "arrow", target, target, head.querySelector("button"));
    if (mapTools) for (const [title, key, icon] of [
      ["Fit both", "fit", "grid"], ["Back to selection", "back", "undo"], ["Clear trace", "clear", "x"],
      ["One hop", "one"], ["Upstream", "up"], ["Downstream", "down"],
    ]) {
      if (key === "fit" && !head) continue;
      const b = button(title, icon);
      b.dataset.trace = key;
      b.title = title;
      (icon ? jumps : controls).append(b);
    }
    bindHistory(jumps);
  }
  const previous = labels.indexOf(traces.get(design));
  const key = previous < 0 ? "" : String(previous);
  const select = picker("Trace relationship", options, key, next => inspect(next, true));
  select.id = "schema-trace-select";
  toolbar.append(
    el("div", { class: "trace-picker" },
      el("label", { class: "control", for: select.id }, "Trace relationship"), select),
    jumps,
    el("div", { class: "trace-details" }, description, controls),
  );
  inspect(key);
  return toolbar;
}

// A quick edit is one reversible change, even when it spans many keystrokes.
// Keep unconfirmed source changes inside the app's existing review boundary.
function editInCard({ cancelEdit, edit, design, m, index, preview, repaint, finish, report, undoState, propertyPath }) {
  const original = m.fields;
  const originalMap = design.architecture;
  const prior = original[index];
  const draft = prior ? structuredClone(prior) : field();
  const linked = propertyPath?.length && propertyPath.reduce((f, i) => f.properties[i], draft);
  const context = linked ? el("span", { class: "schema-property-context" }) : null;
  let refreshContext;
  const originalPaths = new WeakMap();
  function visitPaths(f, prefix, visit) {
    const path = prefix + f.name;
    visit(f, path);
    for (const child of f.properties || []) visitPaths(child, path + ".", visit);
  }
  if (prior && originalMap) visitPaths(draft, "", (f, path) => originalPaths.set(f, path));
  let position = index;
  let valid = Boolean(prior);
  let touched = false;
  let fieldName;
  const controls = el("div", { class: "schema-inputs" });
  const feedback = el("p", { class: "schema-feedback" });
  const error = el("p", { role: "alert", id: "schema-edit-error" });
  const done = el("button", { type: "submit", class: "primary" }, "Done");
  const cancel = button("Cancel", null, () => finish(false));
  const tools = el("div", { class: "schema-inline-tools" });
  const editor = el(
    "form",
    {
      class: "schema-inline",
      "aria-label": (prior ? "Edit field in " : "Add field to ") + m.name,
      onsubmit: (e) => {
        e.preventDefault();
        if (valid) finish(true);
        else fieldName.focus();
      },
    },
    controls,
    feedback,
    error,
    tools,
    el("div", { class: "schema-inline-actions" }, cancel, done),
  );

  function reveal(control) {
    // The editor is inside the scrollable workspace. Keep action buttons
    // reachable without jumping back to the top of a tall object editor.
    const main = editor.closest("#editor");
    if (!main) return;
    const target = editor.offsetHeight + 24 <= main.clientHeight ? editor : control;
    target?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }

  // Apply only a valid proposal, including nested rules and dependencies.
  // A rejected keystroke remains visible but never replaces the stored field.
  function change(control) {
    touched = true;
    refreshContext?.();
    const next = original.slice();
    if (prior) next.splice(index, 1);
    const value = structuredClone(draft);
    next.splice(position, 0, value);
    editor.querySelectorAll("[aria-invalid]").forEach((node) => {
      node.removeAttribute("aria-invalid");
      node.removeAttribute("aria-describedby");
    });
    let issue;
    try {
      if (prior) checkFieldChange({ ...m, fields: original }, prior, value, design);
      checkDraftField(design, m, next, value);
      if (originalMap) {
        const paths = new Map();
        visitPaths(draft, "", (f, path) => {
          if (originalPaths.has(f)) paths.set(originalPaths.get(f), path);
        });
        design.architecture = revisedFieldMap(design, m, prior?.name, value.name, next, originalMap, paths);
      }
    } catch (e) {
      if(originalMap)design.architecture=originalMap;
      issue = e;
    }
    valid = !issue;
    m.fields = valid ? next : original;
    done.disabled = !valid;
    feedback.textContent = valid
      ? m.name + "." + draft.name + " · " + displayType(draft) + (draft.required ? " · Required" : "")
      : "";
    refreshTools();
    repaint(valid ? position : index);
    preview();
    error.textContent = issue?.message || "";
    if (issue && control) {
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", error.id);
    }
    undoState();
    reveal(control);
  }

  function confirmLoss(title, verb, summary, details, apply, stay) {
    const dialog = modal(
      title,
      el(
        "div",
        { class: "body" },
        el("p", {}, summary),
        details.length ? el("p", {}, details.join(" · ")) : null,
      ),
    );
    let accepted = false;
    dialog.append(
      el(
        "footer",
        {},
        button("Cancel", null, () => dialog.close()),
        button(
          verb,
          null,
          () => {
            accepted = true;
            dialog.close();
            apply();
          },
          "danger",
        ),
      ),
    );
    dialog.addEventListener(
      "close",
      () => {
        if (!accepted) stay?.();
      },
      { once: true },
    );
  }
  function nestedNames(f, prefix = "") {
    return (f.properties || []).flatMap((child, i) => {
      const path = prefix + (child.name || "Property " + (i + 1));
      return [path, ...nestedNames(child, path + ".")];
    });
  }
  function removedSettings(f, nextType) {
    const names = nestedNames(f);
    return [
      settingsSummary(f.options),
      f.required && (!nextType || managed.includes(nextType)) && "Required",
      f.array && (!nextType || scalarOnly.includes(nextType)) && "Array",
      exact.includes(f.type) &&
        f.arg &&
        !exact.includes(nextType) &&
        "Precision " + f.arg.split(",")[0] + " · Scale " + f.arg.split(",")[1],
      f.type === "objectId" && f.arg && "External model · " + f.arg,
      f.numbering?.gapless && "Gapless numbering",
      f.numbering?.reserveUntil && "Issue at " + f.numbering.reserveUntil,
      f.numbering?.voidOn && "Void at " + f.numbering.voidOn,
      f.type === "enum" && f.arg && "Values · " + f.arg,
      (f.type === "ref" || f.type === "polymorphicRef") && f.arg && "Related to " + f.arg,
      names.length &&
        (names.length === 1 ? "1 property" : names.length + " properties") + " · " + names.join(", "),
    ].filter(Boolean);
  }
  const identity = () =>
    m.name + "." + (draft.name || prior?.name || (prior ? "Field " + (index + 1) : "new field"));
  const move = (delta) => {
    if (!valid) return;
    position += delta;
    change();
    const target = delta < 0 ? up : down;
    (target.disabled ? (delta < 0 ? down : up) : target).focus({ preventScroll: true });
    editor.scrollIntoView({ block: "nearest" });
    report("Moved " + identity() + " to position " + (position + 1) + ".");
  };
  const up = action("Move up", "down", () => move(-1), "schema-up");
  const down = action("Move down", "down", () => move(1));
  const drop = action(
    "Remove field",
    "trash",
    () => {
      if (!prior) return;
      try {
        checkFieldChange({ ...m, fields: original }, prior, null, design);
        if(originalMap)revisedFieldMap(design,m,prior.name,null,original.filter(f=>f!==prior),originalMap);
      } catch (e) {
        error.textContent = e.message;
        return;
      }
      confirmLoss(
        "Remove field?",
        "Remove field",
        "Remove 1 field · " + m.name + "." + (prior.name || "Field " + (index + 1)) + " from this design.",
        [...removedSettings(prior), ...(touched ? ["Any edits in this field will also be discarded."] : [])],
        () => {
          m.fields = original.filter((_, i) => i !== index);
          finish(true, "removed");
        },
      );
    },
    "remove",
  );
  function refreshTools() {
    up.disabled = !valid || position === 0;
    down.disabled = !valid || position >= m.fields.length - 1;
    for (const [control, title] of [
      [up, "Move " + identity() + " up"],
      [down, "Move " + identity() + " down"],
      [drop, "Remove " + identity()],
    ]) {
      control.title = title;
      control.setAttribute("aria-label", title);
    }
    tools.hidden = !prior;
  }
  tools.append(el("span", {}, "Position"), up, down, drop);
  const flags = (f, key, title, suffix, path) => {
    const wrap = checkbox(
      title,
      f[key],
      (value) => {
        const apply = () => {
          f[key] = value;
          if (value && key === "array" && f.options) {
            for (const k of ["default", "dynamicDefault", "index", "unique"]) delete f.options[k];
            if (!Object.keys(f.options).length) delete f.options;
          }
          change(box);
        };
        const lost =
          value && key === "array"
            ? ["default", "dynamicDefault", "index", "unique"].filter((k) => f.options?.[k] !== undefined)
            : [];
        if (!lost.length) return apply();
        box.checked = f[key];
        confirmLoss(
          "Convert to array?",
          "Convert to array",
          "Change 1 field · " +
            path() +
            ". Remove " +
            lost.length +
            (lost.length === 1 ? " setting." : " settings."),
          lost.map((k) => settingsSummary({ [k]: f.options[k] })),
          () => {
            box.checked = value;
            apply();
          },
        );
      },
      true,
    );
    const box = wrap.querySelector("input");
    if (suffix) box.setAttribute("aria-label", title + " for property " + suffix);
    box.disabled = key === "array" ? scalarOnly.includes(f.type) : managed.includes(f.type);
    return wrap;
  };
  function fields(f, line, parent, remove) {
    const nested = line.length > 0,
      suffix = line.join(".");
    const title = nested ? "Property name " + suffix : "Field name";
    const path = () => (nested ? parent() + "." + (f.name || "property " + suffix) : identity());
    const name = input(f.name, {
      placeholder: nested ? "propertyName" : "fieldName",
      "aria-label": title,
      oninput: () => {
        f.name = name.value.trim();
        change(name);
      },
    });
    if (!nested) fieldName = name;
    else name.dataset.propertyPath = suffix;
    if (f === linked) {
      // The module header may be outside the viewport for long schemas.
      // Keep the actual owner and parent by the input, even during a rename.
      refreshContext = () => {
        const owner = (m.service || design.name) + " / ";
        context.textContent = owner + parent();
        name.setAttribute("aria-description", owner + path());
      };
      refreshContext();
    }
    const holder = el("div", { class: "schema-edit-field" });
    const typeTitle = "Type for " + (nested ? "property " + suffix : m.name);
    function renderType() {
      const list = available(design, line.length);
      const select = picker(typeTitle, Object.fromEntries(list.map((k) => [k, k])), f.type, (type) => {
        if (type === f.type) return;
        const replace = () => {
          const decimal = exact.includes(f.type) && f.arg;
          f.type = type;
          f.arg = exact.includes(type) ? decimal || "18,2" : "";
          delete f.options;
          delete f.numbering;
          if (type === "object") f.properties = [];
          else delete f.properties;
          if (scalarOnly.includes(type)) f.array = false;
          if (managed.includes(type)) f.required = false;
          renderType();
          change(holder.querySelector(".picker"));
          const params = holder.querySelector(".schema-params");
          (params.querySelector("input,button") || holder.querySelector(".picker")).focus({
            preventScroll: true,
          });
        };
        const loss = removedSettings(f, type);
        if (!loss.length) return replace();
        confirmLoss(
          "Replace field settings?",
          "Change type",
          "Change 1 field · " +
            path() +
            " from " +
            f.type +
            " to " +
            type +
            ". Remove the following settings.",
          loss,
          replace,
          () => {
            renderType();
            holder.querySelector(".picker").focus({ preventScroll: true });
          },
        );
      });
      if (f.immutable) {
        select.disabled = true;
        name.readOnly = true;
      }
      const params = el("div", { class: "schema-params" });
      const extra = (title, v, update, attrs = {}) => {
        const node = input(v, {
          maxlength: 512,
          ...attrs,
          "aria-label": title + (nested ? " " + suffix : ""),
          oninput: () => {
            update(node.value);
            change(node);
          },
        });
        return label(title, node);
      };
      if (exact.includes(f.type)) {
        const pair = f.arg.split(",");
        params.append(
          el(
            "div",
            { class: "schema-inline-pair" },
            ...["Precision", "Scale"].map((label, i) =>
              extra(
                label,
                pair[i] || "",
                (v) => {
                  pair[i] = v;
                  f.arg = pair.join(",");
                },
                { maxlength: 2, inputmode: "numeric" },
              ),
            ),
          ),
        );
      }
      if (f.type === "enum")
        params.append(
          extra(
            "Enum values",
            f.arg,
            (v) => {
              f.arg = v
                .split(",")
                .map((s) => s.trim())
                .join(",");
            },
            { placeholder: "small,medium,large" },
          ),
        );
      if (f.type === "objectId")
        params.append(
          extra(
            "External model",
            f.arg,
            (v) => {
              f.arg = v.trim();
            },
            { maxlength: 63, placeholder: "Optional" },
          ),
        );
      if (f.type === "ref" || f.type === "polymorphicRef") {
        const targets = relatedModules(design, m);
        if (!targets.length)
          params.append(el("p", {}, "Create another module in this service before linking it."));
        if (f.type === "ref") {
          const choose = picker(
            "Related module",
            Object.fromEntries(targets.map((t) => [t.name, referenceTitle(m, t)])),
            f.arg,
            (key) => {
              f.arg = key;
              change(choose);
            },
          );
          params.append(label("Related module", choose));
        } else {
          params.append(el("span", {}, "Related modules"));
          // An imported target may have been renamed or moved to a separate service.
          const stale = new Set(
            f.arg.split(",").filter((value) => value && !targets.some((t) => t.name === value)),
          );
          for (const key of stale) {
            const remove = button("Remove unavailable target " + key, "x", () => {
              f.arg = f.arg
                .split(",")
                .filter((value) => value !== key)
                .join(",");
              remove.remove();
              change();
              (params.querySelector("button,input") || select).focus({ preventScroll: true });
            });
            params.append(remove);
          }
          for (const other of targets)
            params.append(
              checkbox(
                referenceTitle(m, other),
                f.arg.split(",").includes(other.name),
                (checked) => {
                  const set = new Set(f.arg.split(",").filter(Boolean));
                  if (checked) set.add(other.name);
                  else set.delete(other.name);
                  f.arg = [...set].join(",");
                  change();
                },
                true,
              ),
            );
        }
      }
      if (f.type === "object") {
        const children = el("div", { class: "schema-properties" });
        const add = button(nested ? "Add property to " + suffix : "Add property", "plus", () => {
          if (f.properties.length >= 64) return;
          f.properties.push(field());
          renderChildren();
          const last = children.lastElementChild.querySelector("input");
          change(last);
          last.focus({ preventScroll: true });
          reveal(last);
        });
        function renderChildren() {
          children.replaceChildren(
            ...f.properties.map((prop, i) => {
              const key = [...line, i + 1];
              const drop = action(
                "Remove property " + key.join("."),
                "trash",
                () => {
                  const remove = () => {
                    f.properties.splice(i, 1);
                    renderChildren();
                    change(add);
                    add.focus({ preventScroll: true });
                  };
                  if (!prop.name && !prop.properties?.length) return remove();
                  confirmLoss(
                    "Remove property?",
                    "Remove property",
                    "Remove 1 property · " + path() + "." + (prop.name || key.join(".")) + ".",
                    removedSettings(prop),
                    remove,
                  );
                },
                "remove",
              );
              return fields(prop, key, path, drop);
            }),
          );
          add.disabled = f.properties.length >= 64;
        }
        renderChildren();
        params.append(children, add);
      }
      holder.replaceChildren(
        ...(f === linked ? [context] : []),
        el("div", { class: "schema-inline-pair" }, label(title, name), label("Type", select)),
        el(
          "div",
          { class: "schema-flags" },
          flags(f, "required", "Required", suffix, path),
          flags(f, "array", "Array", suffix, path),
          remove,
        ),
        params,
      );
    }
    renderType();
    return holder;
  }
  controls.append(fields(draft, []));
  const advanced = button("Advanced settings", "sliders", () => {
    if (!valid) return fieldName.focus();
    fieldDialog({
      edit, design, m, f: m.fields[position], parents: [], index: position,
      stage(options, target) {
        if (Object.keys(options).length) draft.options = options;
        else delete draft.options;
        draft.arg = target;
        change(advanced);
        if (!valid) throw Error(error.textContent);
        controls.replaceChildren(fields(draft, []));
      },
      restore: () => advanced.focus(),
    });
  });
  editor.insertBefore(advanced, tools);
  editor.onkeydown = (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (touched) cancelEdit(); else finish(false);
    }
  };
  if (prior) {
    try {
      checkDraftField(design, m, original, prior);
      feedback.textContent = identity() + " · " + displayType(prior);
    } catch (e) {
      valid = false;
      error.textContent = e.message;
      if (!prior.name) {
        fieldName.setAttribute("aria-invalid", "true");
        fieldName.setAttribute("aria-describedby", error.id);
      }
    }
  }
  refreshTools();
  done.disabled = !valid;
  return {
    editor,
    prior,
    original,
    originalMap,
    index,
    m,
    valid: () => valid,
    dirty: () => touched && (!valid || JSON.stringify(m.fields) !== JSON.stringify(original)),
    changed: () => valid && JSON.stringify(m.fields) !== JSON.stringify(original),
    position: () => position,
    focus: () => {
      const control = linked
        ? controls.querySelector('[data-property-path="' + propertyPath.map(i => i + 1).join(".") + '"]')
        : fieldName;
      if (!control) return;
      control.focus({ preventScroll: true });
      control.select();
      if (linked) control.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      else reveal(control);
    },
  };
}

function displayType(f) {
  const reference = ["ref", "polymorphicRef"].includes(f.type);
  return (reference && f.arg ? f.arg.split(",").join(", ") : f.type) + (f.array ? "[]" : "");
}

// A card can be edited while a different module is selected. Describe the
// actual change, never infer the changed field from the sidebar selection.
function editLabel(before, after) {
  if (JSON.stringify(before.architecture?.relations) !== JSON.stringify(after.architecture?.relations))
    return "service relationship";
  const key = (m) => JSON.stringify([m.service, m.name]);
  const previous = new Map(before.modules.map((m) => [key(m), m]));
  for (const module of after.modules) {
    const prior = previous.get(key(module));
    const path = (module.service ? module.service + " · " : "") + module.name;
    if (!prior) return path;
    previous.delete(key(module));
    if (JSON.stringify(module) === JSON.stringify(prior)) continue;
    const removed = prior.fields.length > module.fields.length;
    const fields = removed ? prior.fields : module.fields;
    const other = removed ? module.fields : prior.fields;
    const index = fields.findIndex((f, i) => JSON.stringify(f) !== JSON.stringify(other[i]));
    if (index < 0) {
      const oldIndexes = prior.behavior?.indexes ?? [];
      const indexes = module.behavior?.indexes ?? [];
      if (!Array.isArray(oldIndexes) || !Array.isArray(indexes)) return path + " settings";
      const removedIndex = oldIndexes.length > indexes.length;
      const changed = removedIndex ? oldIndexes : indexes;
      const otherIndexes = removedIndex ? indexes : oldIndexes;
      const item = changed.find((value, i) => JSON.stringify(value) !== JSON.stringify(otherIndexes[i]));
      const names = Object.keys(item?.fields || {});
      if (names.length && names.every((name) => module.fields.some((f) => f.name === name))) {
        const verb = removedIndex ? "Remove" : indexes.length > oldIndexes.length ? "Add" : "Edit";
        return verb + " index " + path + " (" + names.join(", ") + ")";
      }
      return path + " settings";
    }
    const field = fields[index];
    const action = !removed && field.options?.index && !other[index]?.options?.index ? "Index " : "";
    return action + path + "." + (field.name || "Field " + (index + 1));
  }
  return previous.values().next().value?.name || "project settings";
}

// A source checkpoint or an explicit design replacement starts fresh. Only
// an exact, confirmed browser draft can resume its own history on reload.
let timeline;
export function historyFor(design, selected, cache, snapshot) {
  if (timeline?.owner !== design) {
    const restored = !timeline && cache?.take(design);
    timeline = { owner: design, entries: [], cursor: -1, ...restored };
  }
  const state = timeline;
  function checkpoint(module, group, content = JSON.stringify(design)) {
    if (state.entries[state.cursor]?.content === content) return;
    state.entries.splice(state.cursor + 1);
    const prior = state.entries[state.cursor];
    if (group && prior?.group === group) {state.entries.pop(); state.cursor--;}
    state.entries.push({ content, group, selected: module?.name, service: module?.service });
    while (state.entries.length > 41 || (state.entries.length > 2 && state.entries.reduce((n,e)=>n+e.content.length,0)>32*1024*1024)) state.entries.shift();
    state.cursor = state.entries.length - 1;
  }
  checkpoint(selected, document.activeElement?.closest("#module tbody input"), snapshot);
  return {
    checkpoint,
    keep: () => cache?.keep(design, state.entries, state.cursor),
    // List changed settings only. A previous default, description or
    // credential must never be copied into a history label.
    recent(module, field) {
      const match = (snapshot) => {
        const m = snapshot.modules.find((m) => m.name === module.name && m.service === module.service);
        if (!field) return m;
        const f = m?.fields.find((f) => f.name === field.name);
        if (!f) return;
        const { options, ...attributes } = f;
        return { ...attributes, ...options };
      };
      const edits = [];
      let after = match(design);
      for (let i = state.cursor; i > 0 && after; i--) {
        const before = match(JSON.parse(state.entries[i - 1].content));
        if (!before) {
          edits.push({ added: true });
          break;
        }
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        const changed = [...keys].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
        if (changed.length) edits.push({ changed });
        after = before;
      }
      return edits;
    },
    label(step) {
      const i = state.cursor + (step > 0 ? 1 : 0);
      const entry = state.entries[i];
      if (!entry || !state.entries[i - 1]) return;
      const current = i === state.cursor ? design : null;
      return entry.label ??= editLabel(JSON.parse(state.entries[i - 1].content), current || JSON.parse(entry.content));
    },
    allowed: (step) => Boolean(state.entries[state.cursor + step]),
    move(step) {
      const next = state.entries[state.cursor + step];
      if (!next) return;
      state.cursor += step;
      for (const key of Object.keys(design)) delete design[key];
      Object.assign(design, JSON.parse(next.content));
      return design.modules.find((m) => m.name === selected?.name && m.service === selected.service) ||
        design.modules.find((m) => m.name === next.selected && m.service === next.service) || design.modules[0];
    },
  };
}

// Keep ordinary creation short. Show the override automatically for words
// such as "feedback", and make it available later in module settings.
export function pluralControl(name, { value = "", singular = "", change, editing, basePath } = {}) {
  const prefix = change ? "rc-" : "module-";
  const hint = el("p", { id: prefix + "names-hint", class: "rc-hint" });
  const one = input(singular, { id: prefix + "singular", "aria-describedby": hint.id });
  const many = input(value, { id: prefix + "plural", maxlength: 70, "aria-describedby": hint.id });
  const box = el("details", { class: "field-conditions" },
    el("summary", {}, el("span", {}, "Customize names"), icon("down")),
    el("div", { class: "condition-body" },
      el("div", { class: "module-naming condition-preview" },
        label("Singular name (optional)", one), label("Plural name (optional)", many), hint)));
  box.open = !!(editing || singular || value);
  const overrides = () => ({
    ...(one.value.trim() ? { singular: one.value.trim() } : {}),
    ...(many.value.trim() ? { plural: many.value.trim() } : {}),
  });
  function show() {
    const leaf = name.value.trim();
    const suggested = moduleNaming({ name: leaf });
    if (suggested.automatic && !one.value && !many.value) box.open = true;
    one.placeholder = suggested.key?.slice(0, -2) || "Default";
    many.placeholder = suggested.automatic || suggested.plural || "Default";
    one.removeAttribute("aria-invalid");
    many.removeAttribute("aria-invalid");
    try {
      const { key, path, plural } = moduleNaming({ name: leaf, ...overrides() });
      if (one.value && !many.value && plural) many.placeholder = plural;
      hint.textContent = key
        ? "Record ID " + key + " · Default read grant " + key.slice(0, -2) + ":read · " +
          (basePath ? "Custom path /" + basePath : "Collection /" + path)
        : "The singular name sets the record ID and default grants. The plural names the collection.";
    } catch (error) {
      const invalid = /singular/i.test(error.message) ? one : many;
      invalid.setAttribute("aria-invalid", "true");
      hint.textContent = error.message;
    }
  }
  name.addEventListener("input", show);
  for (const control of [one, many]) control.addEventListener("input", () => {
    change?.(many.value, one.value);
    show();
  });
  show();
  return { box, apply(module) { Object.assign(module, overrides()); } };
}

// Each service owns its own choices. Switching back to an owner restores
// that owner's pair, even when several services reuse the same names.
function moduleLinks(design, selected, managedIAM, currentOwner) {
  const byOwner = new Map();
  for (const module of design.modules) {
    if (managedIAM(module) || !canLinkTarget(module)) continue;
    const owner = module.service || design.name;
    const profile = serviceDesign(design, module);
    const database = profile.runtime === "go" ? profile.database : profile.nodeDatabase;
    if (indexSupport(profile.runtime + ":" + database) === "unsupported") continue;
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner).push(module);
  }
  const pairs = new Map();
  const row = el("div", { class: "rule-pair" });
  const message = el("p", { role: "status" });
  const box = el("div", { class: "stack", hidden: true }, row, message);
  function show() {
    const key = currentOwner();
    const candidates = byOwner.get(key) || [];
    row.hidden = candidates.length < 2;
    if (row.hidden) {
      row.replaceChildren();
      message.textContent = "Choose a service with two modules that support reading individual records.";
      return;
    }
    if (!pairs.has(key)) {
      const left = candidates.includes(selected) ? selected : candidates[0];
      pairs.set(key, [left, candidates.find((m) => m !== left)]);
    }
    const pair = pairs.get(key);
    const choices = (except) => Object.fromEntries(candidates.filter((m) => m !== except).map((m) => [m.name, m.name]));
    const target = (name) => candidates.find((m) => m.name === name);
    const describe = () => {
      message.textContent = "One record per " + pair[0].name + " and " + pair[1].name +
        " pair. Both references are fixed after creation and require read access. Linked records cannot be archived or deleted.";
    };
    const second = el("div", {});
    const refresh = () => {
      second.replaceChildren(label("Second module", picker("Second module", choices(pair[0]), pair[1].name, (name) => {
        pair[1] = target(name);
        describe();
      })));
      describe();
    };
    const first = picker("First module", choices(), pair[0].name, (name) => {
      const before = pair[0];
      pair[0] = target(name);
      if (pair[0] === pair[1]) pair[1] = before;
      refresh();
    });
    row.replaceChildren(label("First module", first), second);
    refresh();
  }
  function apply(next) {
    const pair = pairs.get(currentOwner());
    if (!pair) throw Error("Choose two modules in the same service.");
    const names = pair.map((m) => moduleNaming(m).key?.slice(0, -2) || m.name.split("/").at(-1));
    if (names[0] === names[1]) throw Error("Choose modules with distinct record names.");
    next.fields = pair.map((m, i) => ({
      ...field(names[i], "ref", true), arg: m.name,
      options: { authorizeLink: true, updatable: false, onArchive: "restrict", onDelete: "restrict" },
    }));
    next.behavior = { indexes: [{ fields: { [names[0]]: 1, [names[1]]: 1 }, options: { unique: true } }] };
  }
  return { available: [...byOwner.values()].some((list) => list.length > 1), show, box, apply };
}

function newSchemaModule({ design, selected, select, managedIAM, edit, existing }) {
  const name = input("", { required: "", placeholder: "warehouse" });
  const plural = pluralControl(name);
  const modules = design.modules;
  const parents = parentChoices(design, m => !managedIAM(m));
  const owners = [...new Set([design.name, ...modules.map((m) => m.service || design.name)])];
  let linking = false, parent = "",
    owner = selected?.service || design.name;
  const links = moduleLinks(design, selected, managedIAM, () => owner);
  const destination = label(
    "Service",
    picker("Service", Object.fromEntries(owners.map((key) => [key, key])), owner, (k) => {
      owner = k;
      if (linking) links.show();
    }),
  );
  const inherited = el("p", {}, "");
  const place = (v) => {
    parent = v;
    destination.hidden = !!parent || owners.length < 2;
    const container = parents.get(parent);
    inherited.textContent = container
      ? "This module will belong to " + (container.service || design.name) + " with " + parent + "."
      : "Add fields on the diagram after you create the module.";
  };
  place("");
  const parentControl = parents.size ? label("Parent module",
    picker("Parent module", { "": "No parent", ...Object.fromEntries([...parents.keys()].map(key => [key, key])) }, "", place)) : null;
  const modes = el("div", { class: "views", role: "group", "aria-label": "Module type" });
  function changeMode(link) {
    linking = link;
    for (const [i, node] of [...modes.querySelectorAll(":scope > button:not(.choice-select)")].entries()) node.setAttribute("aria-pressed", (i === 1) === linking);
    if (parentControl) parentControl.hidden = link;
    destination.hidden = (!link && !!parent) || owners.length < 2;
    inherited.hidden = link;
    links.box.hidden = !link;
    if (link) links.show();
    name.placeholder = link ? "membership" : "warehouse";
  }
  if (links.available) {
    for (const [i, title] of ["Standard", "Link module"].entries()) {
      const tab = button(title, null, () => changeMode(i === 1));
      tab.onkeydown = (e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        changeMode(e.key === "Home" ? false : e.key === "End" ? true : !linking);
        modes.children[Number(linking)].focus();
      };
      modes.append(tab);
    }
    changeMode(false);
    responsiveChoices(modes);
  }
  function proposed() {
    if (name.value.includes("/")) throw Error("Choose the parent separately.");
    const submodule = !linking && parent && parents.get(parent);
    const next = moduleSpec((submodule ? submodule.name + "/" : "") + name.value.trim());
    plural.apply(next);
    const service = submodule ? submodule.service : owner;
    if (service && service !== design.name) next.service = service;
    if (linking) links.apply(next);
    checkModule(design, next);
    if (!existing) checkPlacement(design, null, next);
    checkModuleGroup({ ...design, modules: [...modules, next] }, [next]);
    return next;
  }
  const dialog = edit(
    "Add module",
    "Create module",
    [
      links.available ? modes : null,
      label("Module name", name),
      plural.box,
      parentControl,
      destination,
      links.available ? links.box : null,
      inherited,
    ],
    () => {
      const next = proposed();
      modules.push(next);
      select(next);
      queueMicrotask(() => focusSchema("Add field to " + next.name));
    },
    undefined,
    () => name.value.trim() || "new module",
  );
  dialog.classList.add("schema-module-dialog");
  validateRules(dialog, proposed, () => [name], false);
  name.focus();
}

function focusSchema(title) {
  const target = Array.from(document.querySelectorAll(".schema-panel button")).find(
    (node) => (node.getAttribute("aria-label") || node.title) === title,
  );
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function diagram(ctx) {
  const {
    design,
    selected,
    open,
    configure,
    addRelationship,
    managedIAM,
    scope,
    editModule,
    guard,
    leaveDraft,
    preview,
    redraw,
  } = ctx;
  const history = historyFor(design, selected);
  const modules = ctx.members || design.modules;
  const links = [];
  const heads = new Map(),
    cards = new Map();
  const canvas = el("div", { class: "diagram" });
  const sourceRows = new Map();
  const events = new AbortController();
  const listen = { signal: events.signal };
  const split = modules.some((m) => m.service);
  let active, layout, trace, stopConnecting, camera;
  const undo = action("Undo", "undo", () => travel(-1));
  const redo = action("Redo", "redo", () => travel(1));
  const reset = action("Reset layout", "refresh", () => {
    if (!camera || !canvas.classList.contains("map-free")) return layout.reset();
    camera.resetPositions();
    const { left, top } = camera.viewport();
    // After dragging far outside the initial lanes, a reset must not leave
    // the user looking at an empty part of the board.
    if (left || top) camera.fit();
    if (reset.disabled && !undo.disabled) undo.focus({preventScroll:true});
  });
  const add = button("Add relationship", "workflow", () => addRelationship(), "primary");
  add.disabled = !relationshipSources(design, managedIAM).length;
  const create = button("Add module", "plus", () => newSchemaModule(ctx));
  const tools = el("div", { class: "diagram-tools" }, create, add);
  const stats = el("div", { class: "schema-stats" });
  const hint = el("p", { class: "schema-hint", role: "status" });
  const boardbar = el(
    "div",
    { class: "schema-boardbar" },
    hint,
    el("div", { class: "schema-history" }, reset, undo, redo),
  );
  const section = panel("Modules", "cube", tools, canvas, modules.length);
  section.classList.add("schema-panel");
  section.setAttribute("aria-label", "Schema designer");
  section.append(stats);
  canvas.before(boardbar);

  const layoutStep = (step) => !active && camera?.canMoveInHistory(step);
  function updateHistory() {
    undo.disabled = !!active?.dirty() || (!active?.changed() && !layoutStep(-1) && !history.allowed(-1));
    redo.disabled = !!active?.dirty() || !!active?.changed() || (!layoutStep(1) && !history.allowed(1));
    for (const [control,step] of [[undo,-1],[redo,1]]) {
      const description = layoutStep(step) ? "Card layout" : history.allowed(step) && history.label(step);
      control.title = (step < 0 ? "Undo" : "Redo") + (description ? " · " + description : "");
      control.setAttribute("aria-description",control.title);
    }
    // Keep the camera toolbar the same size when the first drag leaves the
    // automatic layout. Inserting a button here can push the board down a row.
    const custom = canvas.classList.contains("map-free") || layout?.custom();
    reset.hidden = !camera && !custom;
    reset.disabled = !!active || !custom;
  }
  function announce(text) {
    const first = !links.length && !add.disabled ? "No relationships yet. " : "";
    hint.textContent =
      text ||
      (modules.length
        ? modules.length === 1 && !add.disabled
          ? "Use Add relationship to link records in this module."
          : first + (mapTools ? "Drag a header to move a card. Drag from a field or link icon to connect."
            : "Drag the dotted grip to move a card. Drag between cards to connect them.")
        : "Add a module to start designing your schema.");
    updateHistory();
  }
  function travel(step) {
    if (active?.dirty()) return;
    if (layoutStep(step)) {
      const trigger = step < 0 ? undo : redo;
      const focused = trigger === document.activeElement;
      camera.moveInHistory(step);
      if (focused && trigger.disabled) (step < 0 ? redo : undo).focus({preventScroll:true});
      return;
    }
    if (active) endInline(active.valid(), "stay");
    if (!history.allowed(step)) return;
    const m = history.move(step);
    redraw(m);
    const next = step < 0 ? "Undo" : "Redo",
      fallback = step < 0 ? "Redo" : "Undo";
    focusSchema(
      document.querySelector('.schema-history [aria-label="' + next + '"]:enabled') ? next : fallback,
    );
  }
  function statsAndLines() {
    links.length = 0;
    for (const [m, card] of cards) {
      const parent = card.querySelector(".schema-row.parent");
      if (parent) links.push({ row: parent, target: parentModule(m.name), source: m.name, name: "parent" });
      m.fields.forEach((f, index) => {
        if (!["ref", "polymorphicRef"].includes(f.type)) return;
        const row = sourceRows.get(m)[index];
        for (const target of f.arg.split(",").filter(Boolean))
          links.push({ row, target, source: m.name, name: f.name || "Field " + (index + 1), field: f });
      });
    }
    const fieldCount = modules.reduce((n, m) => n + m.fields.length, 0);
    stats.replaceChildren(
      el("span", {}, fieldCount + (fieldCount === 1 ? " field" : " fields")),
      el("span", {}, links.length + (links.length === 1 ? " relationship" : " relationships")),
      ...(add.disabled && modules.length
        ? [
            el(
              "span",
              {},
              split
                ? "Relationships require two modules in the same service."
                : modules.some(managedIAM)
                  ? "Add an editable module to store a relationship."
                  : "Add two modules to link records.",
            ),
          ]
        : []),
      ...(links.length ? [el("span", {}, "Source → target")] : []),
      el("span", {}, "[] Array"),
      el("span", {}, el("b", { class: "required" }, "*"), " Required"),
    );
  }
  function releaseTraceFilter() {
    for (const card of cards.values()) card.hidden = false;
  }
  function bindTraceHistory(controls) {
    const back = controls?.querySelector('[data-trace="back"]');
    if (back) camera?.bindBack(back, controls.querySelector('[data-trace="fit"]') || controls.querySelector('[data-trace="clear"]'));
  }
  function refreshTrace() {
    const previousTrace = trace;
    const bar = section.querySelector(".map-bar");
    bar?.querySelector(".trace-picker")?.remove();
    trace = null;
    if (links.length) {
      trace = traceControls(design, links, heads, (active, changed) => {
        // A hop filter belongs to one relationship. A different picker choice
        // must release it before the new endpoints are measured.
        if (changed) releaseTraceFilter();
        highlight(active);
        if (changed) camera?.refresh();
        try{if(active)sessionStorage.setItem(traceKey,active.source+"."+active.name+" → "+active.target);else sessionStorage.removeItem(traceKey)}catch{}
      }, wires, jumpToEndpoint, bindTraceHistory);
      if (previousTrace?.parentNode) previousTrace.replaceWith(trace);
      else (section.querySelector(".map-frame") || canvas).before(trace);
      bar?.querySelector(".map-find").after(trace.querySelector(".trace-picker"));
    } else {
      previousTrace?.remove();
      traces.delete(design);
      for (const head of heads.values()) head.classList.remove("trace-target");
      highlight();
    }
  }

  const savedFields = new Map();
  if (ctx.baseline) {
    for (const module of modules) {
      const saved = baselineModule(ctx.baseline, module);
      savedFields.set(module, new Map(saved?.fields.map((field) => [field.name, field])));
    }
  }
  function makeRow(m, f, i) {
    const locked = managedIAM(m);
    const name = f.name || "Field " + (i + 1);
    const path = m.name + "." + name;
    const type = displayType(f);
    const details = settingsSummary(f.options);
    const pending = ctx.baseline && pendingField(savedFields.get(m)?.get(f.name), f);
    const meta = [pending && "Pending edit", !f.name && "Name needed", type, f.required && "required", f.array && "array", details]
      .filter(Boolean)
      .join(", ");
    const label = item(f.type, name, true);
    if (f.required) label.append(el("b", { class: "required", "aria-hidden": true }, "*"));
    const indicators = [pending && "Pending", f.options?.unique ? "Unique" : f.options?.index && "Indexed", (f.options?.min != null || f.options?.max != null) && "Bounds"].filter(Boolean);
    const caption = el("small", {}, f.name ? [type,...indicators].join(" · ") : "Name needed");
    const row = el("div", {
      class: "schema-row" + (["ref", "polymorphicRef"].includes(f.type) ? " relation" : ""),
    });
    if (!f.name) row.classList.add("schema-unnamed");
    if (locked) {
      row.setAttribute("role", "group");
      row.tabIndex = -1;
      row.setAttribute("aria-label", "Read only · " + path);
      row.setAttribute("aria-description", meta);
      row.append(label, caption);
    } else {
      // Speak the qualified name as one identifier. The same field and its
      // type are painted separately so their columns stay aligned.
      label.setAttribute("aria-hidden", "true");
      caption.setAttribute("aria-hidden", "true");
      const main = el(
        "button",
        {
          type: "button",
          class: "schema-edit-trigger",
          "aria-description": meta,
          "aria-expanded": "false",
          title: "Edit " + path,
          onclick: () => begin(m, i),
        },
        actionContext("Edit " + path),
        label,
        caption,
      );
      const rules = action(
        "Configure " + path,
        "sliders",
        () => configure(m, m.fields[i], i),
        "schema-settings",
      );
      rules.setAttribute("aria-description", meta);
      rules.title = details ? "Field settings · " + details : "Field settings";
      if (details) rules.classList.add("has-settings");
      row.classList.add("schema-editable");
      row.append(main, rules);
    }
    return row;
  }
  // Only replace field rows. Keep the live controls, selection and scroll
  // anchored during input, even while a new relationship is being drawn.
  function repaint(m, at) {
    const card = cards.get(m);
    const rows = sourceRows.get(m);
    const editor = active?.editor;
    for (const row of rows) row.remove();
    const next = m.fields.map((f, i) => makeRow(m, f, i));
    sourceRows.set(m, next);
    const activeRow = next[at];
    const placeholder = card.querySelector(".first-field");
    if (placeholder) placeholder.hidden = !!editor || next.length > 0;
    if (editor) {
      const before = next.slice(0, at + 1),
        after = next.slice(at + 1);
      editor.before(...before);
      editor.after(...after);
      activeRow?.classList.add("schema-active");
      activeRow?.querySelector(".schema-edit-trigger")?.setAttribute("aria-expanded", "true");
    } else card.querySelector(".schema-fields").append(...next);
    statsAndLines();
    refreshTrace();
    redrawLinks?.();
  }
  function begin(m, i, propertyPath) {
    if (managedIAM(m) || i > m.fields.length || (i === m.fields.length && !canAddField(m.fields))) return;
    if (active) {
      if (active.dirty()) return;
      endInline(active.valid(), "stay");
    }
    const card = cards.get(m);
    active = editInCard({
      cancelEdit: () => leaveDraft(() => redraw(m)),
      edit: (...args) => ctx.edit(...args, true),
      design,
      m,
      index: i,
      propertyPath,
      preview,
      repaint: (at) => repaint(m, at),
      finish: endInline,
      report: announce,
      undoState: updateHistory,
    });
    canvas.classList.add("schema-editing");
    for (const control of canvas.querySelectorAll(".schema-link")) control.disabled = true;
    const row = sourceRows.get(m)[i];
    if (row) {
      row.after(active.editor);
      row.classList.add("schema-active");
      row.querySelector(".schema-edit-trigger").setAttribute("aria-expanded", "true");
    } else {
      const first = card.querySelector(".first-field");
      if (first) first.hidden = true;
      card.querySelector(".schema-fields").append(active.editor);
    }
    guard(
      () => Boolean(active?.dirty()),
      () => endInline(false, "stay"),
      active.editor,
    );
    announce("Done applies the field and its settings together. Cancel restores the previous field.");
    active.focus();
  }
  function endInline(keep, mode) {
    if (!active) return;
    ctx.clearFieldFocus?.();
    const { m, index, original, editor } = active;
    const position = keep ? active.position() : index;
    if (!keep) {
      const changed = active.changed();
      m.fields = original;
      if(active.originalMap)design.architecture=active.originalMap;
      if (mode === "stay" && changed) repaint(m, index);
      preview();
    }
    editor.remove();
    active = null;
    canvas.classList.remove("schema-editing");
    for (const control of canvas.querySelectorAll(".schema-link")) control.disabled = false;
    guard(
      () => false,
      () => {},
    );
    history.checkpoint(m);
    if (mode === "stay") {
      const card = cards.get(m);
      const row = card.querySelector(".schema-active");
      row?.classList.remove("schema-active");
      row?.querySelector(".schema-edit-trigger")?.setAttribute("aria-expanded", "false");
      const first = card.querySelector(".first-field");
      if (first) first.hidden = m.fields.length > 0;
      const plus = heads.get(m.name).querySelector("button:last-child");
      plus.disabled = !canAddField(m.fields);
      // Invalid edits already show the original rows. Preserve a pending
      // click on a sibling while the unsaved-changes dialog is closing.
      announce();
      return;
    }
    redraw(m);
    const target = m.fields[position] || (mode === "removed" ? m.fields.at(-1) : null);
    focusSchema(
      target ? "Edit " + m.name + "." + (target.name || "Field " + (position + 1)) : "Add field to " + m.name,
    );
  }
  function beforeAction(event) {
    if (
      !active ||
      event.defaultPrevented ||
      event.target.closest("dialog,.options,.schema-inline,.skip,.schema-history")
    )
      return;
    const target = event.target.closest("button,a,[role='button']");
    if (!target) return;
    if (active.dirty()) {
      event.stopImmediatePropagation();
      event.preventDefault();
      // Discard repaints this module. Resolve the clicked sibling by its
      // original field object, even when a pending reorder changed its index.
      const { m, original } = active;
      const index = sourceRows.get(m).indexOf(target.closest(".schema-row"));
      const sibling = m.fields[index];
      const selector = target.matches(".schema-edit-trigger") ? ".schema-edit-trigger"
        : target.matches(".schema-settings") ? ".schema-settings" : null;
      leaveDraft(() => {
        if (target.isConnected) return target.click();
        if (!selector || m.fields !== original || !sibling) return;
        sourceRows.get(m)?.[original.indexOf(sibling)]?.querySelector(selector)?.click();
      });
    } else endInline(active.valid(), "stay");
  }
  document.addEventListener("click", beforeAction, { ...listen, capture: true });
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        canvas.matches(".schema-arranging, .schema-linking") ||
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.target.closest("dialog, .options, input, textarea, [contenteditable]") ||
        document.querySelector("dialog[open]")
      )
        return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      e.preventDefault();
      travel(key === "y" || e.shiftKey ? 1 : -1);
    },
    listen,
  );

  for (const m of modules) {
    const locked = managedIAM(m);
    const title = button(
      locked ? "Manage " + m.name : m.name,
      locked ? "encrypted" : "cube",
      () => open(m),
      "plain",
    );
    if (locked) title.querySelector("span").append(el("small", { class: "owner-name" }, "Managed by IAM"));
    else {
      title.setAttribute("aria-label", "Open " + m.name + " fields");
      const { key } = moduleNaming(m);
      if (key) {
        const keyLabel = "Key · " + key;
        title.setAttribute("aria-description", keyLabel);
        title.title = keyLabel;
        title.querySelector("svg").replaceWith(icon("recordKey"));
      }
    }
    if (split)
      title.querySelector("span").append(el("small", { class: "owner-name" }, m.service || design.name));
    const plus = action("Add field to " + m.name, "plus", () => begin(m, m.fields.length));
    plus.disabled = !canAddField(m.fields);
    const head = el(
      "div",
      { class: "entity-head", "data-return-key": locked ? "schema-iam-" + m.name :
        "schema-title-" + (m.service || design.name) + "/" + m.name },
      title,
      locked ? null : action("Edit module " + m.name, "pen", () => editModule(m)),
      locked ? null : plus,
    );
    heads.set(m.name, head);
    const card = el("article", { "aria-label": m.name, class: m === selected ? "current" : "" }, head);
    cards.set(m, card);
    const fields = el("div", {class: "schema-fields"});
    fields.addEventListener("scroll", () => redrawLinks?.(), listen);
    card.append(fields);
    if (m.name.includes("/"))
      fields.append(
        el(
          "div",
          { class: "schema-row parent" },
          item("ref", parentModule(m.name), true),
          el("small", {}, "Parent"),
        ),
      );
    const rows = m.fields.map((f, i) => makeRow(m, f, i));
    sourceRows.set(m, rows);
    fields.append(...rows);
    if (mapTools) {
      const focus = button(m.name, "cube", () => chooseResult(byName.get(m.name)), "map-caption");
      focus.setAttribute("aria-label", "Focus " + m.name);
      focus.append(el("small", {}, m.fields.length + (m.fields.length === 1 ? " field" : " fields")));
      card.append(focus);
    }
    if (!locked && !m.fields.length)
      fields.append(button("Add first field", "plus", () => begin(m, 0), "plain first-field"));
  }
  statsAndLines();

  // Measure once the diagram is attached, before the first keyboard or
  // pointer command can save the temporary single-column arrangement.
  // Older shells only attach the returned element, without a mount hook.
  const onMount = ctx.onMount ?? ((initialize) => {
    layoutFrame = requestAnimationFrame(initialize);
  });

  // Changing the width of the lanes can also change the height of their
  // viewport. Wait for the next layout pass instead of re-entering a resize
  // callback while the browser is still notifying the other diagram observers.
  function watchLanes(element, resize) {
    resize();
    observer = new ResizeObserver(() => {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = requestAnimationFrame(resize);
    });
    observer.observe(element);
  }

  if (links.length) {
    canvas.classList.add("linked");
    // A single pair of lanes eventually gets too tall for the lowest zoom.
    // Add pairs so sources and targets can still use opposite sides.
    const pairs = mapTools ? Math.ceil(modules.length / 36) : 1;
    const columns = Array.from({ length: pairs * 2 }, () => el("div", { class: "lane" }));
    if (pairs > 1)
      canvas.style.gridTemplateColumns = "repeat(" + columns.length + ", minmax(0, 1fr))";
    if (mapTools) {
      // An auto-width grid expands as CSS zoom decreases. Use the unscaled
      // viewport so the same spot stays under the pointer while zooming.
      onMount(() => {
        const viewport = canvas.closest(".map-viewport");
        if (!canvas.isConnected || !viewport) return;
        const sizeLanes = () => {
          const width = viewport.clientWidth;
          if (width) canvas.style.width = pairs === 1 ? width + "px" :
            "calc(" + columns.length + " * clamp(28rem, " + width + "px, 64rem))";
        };
        watchLanes(viewport, sizeLanes);
      });
    }
    const side = new Map();
    for (const { row, target } of links) {
      const source = row.closest("article").getAttribute("aria-label");
      if (!side.has(source)) side.set(source, side.has(target) ? 1 - side.get(target) : 0);
      if (!side.has(target)) side.set(target, 1 - side.get(source));
    }
    // Keep related modules together at the top. Prefer opposite sides,
    // but use an outer gutter when one parent has many referencing cards.
    const heights = columns.map(() => 0);
    const weight = (m) => m.fields.length + 2;
    const budget = Math.ceil(modules.reduce((total, m) => total + weight(m), 0) / columns.length);
    function shortest(side) {
      let index = side ?? 0;
      for (let i = index; i < heights.length; i += side == null ? 1 : 2)
        if (heights[i] < heights[index]) index = i;
      return index;
    }
    const ordered = [...cards].sort(([a], [b]) => Number(side.has(b.name)) - Number(side.has(a.name)));
    for (const [m, card] of ordered) {
      const preferred = shortest(side.get(m.name));
      const column = heights[preferred] >= budget ? shortest() : preferred;
      heights[column] += weight(m);
      columns[column].append(card);
    }
    canvas.append(...columns);
  } else {
    // Fill each lane in reading order, giving short modules the free space
    // beside taller siblings when fewer columns fit.
    const arrange = (count) => {
      if (!canvas.isConnected || canvas.querySelectorAll(":scope > .lane").length === count) return;
      const focused = canvas.contains(document.activeElement) ? document.activeElement : null;
      const lanes = Array.from({ length: count }, () => el("div", { class: "lane" }));
      const heights = lanes.map(() => 0);
      for (const [m, card] of cards) {
        const column = heights.indexOf(Math.min(...heights));
        heights[column] += m.fields.length + 2;
        lanes[column].append(card);
      }
      for (const prior of canvas.querySelectorAll(":scope > .lane")) prior.remove();
      canvas.append(...lanes);
      layout?.refresh();
      focused?.focus({ preventScroll: true });
    };
    // Compute the lanes at the viewport's natural width before the camera
    // measures Fit all. Zooming and moving cards must not reflow those lanes.
    const resize = () => {
      if (!canvas.isConnected || canvas.classList.contains("schema-arranging")) return;
      const viewport = canvas.closest(".map-viewport");
      const width = (viewport || canvas).clientWidth;
      if (!width) return;
      const style = getComputedStyle(canvas);
      const gap = parseFloat(style.columnGap);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const rem = parseFloat(style.fontSize);
      const normal = Math.floor((width - padding + gap) / (16 * rem + gap));
      // On tablets and phones a single tall strip wastes most of Fit all.
      // Keep the same lanes as the user zooms in to move an overview card.
      const overview = viewport && cards.size >= 12
        ? Math.ceil(Math.sqrt(cards.size * Math.min(1, Math.max(0.5, width / 850)))) : 1;
      const count = Math.min(cards.size, Math.max(overview, normal));
      if (viewport) {
        const cardWidth = Math.min(20 * rem, width - padding);
        const span = overview > normal && overview > 1 ? count * (cardWidth + gap) - gap + padding : width;
        canvas.style.width = span + "px";
      }
      arrange(count);
    };
    if (modules.length) {
      canvas.append(el("div", { class: "lane" }, ...cards.values()));
      onMount(() => {
        if (!canvas.isConnected) return;
        watchLanes(canvas.closest(".map-viewport") || canvas, resize);
      });
    }
  }

  const traceKey="kimepop.trace.1."+scope;
  if(!traces.has(design))try{const prior=sessionStorage.getItem(traceKey);if(prior)traces.set(design,prior)}catch{}
  const wires = cardWires(ctx,canvas,cards,events.signal,refreshTrace);
  const highlight = connect(canvas, links, heads, (link) => {
    if (canvas.matches(".schema-editing,.schema-arranging,.schema-linking")) return;
    const { row } = link;
    const trigger = row.querySelector(".schema-edit-trigger");
    if (trigger) trigger.click();
    else {
      traces.set(design, link.source + "." + link.name + " → " + link.target);
      refreshTrace();
      trace?.querySelector(".picker")?.focus();
    }
  }, wires);
  refreshTrace();
  if (modules.length) {
    // The title hint and the link handle must describe the same operation.
    // A protected IAM module can receive references but cannot start one.
    const linkSources = new Set(modules.filter(m =>
      !managedIAM(m) && relatedModules(design, m, false).some(other => cards.has(other))));
    layout = installSchemaLayout({
      canvas,
      cards,
      heads,
      design,
      linkSources,
      scope,
      redraw: () => redrawLinks?.(),
      announce,
    });
    stopConnecting = installSchemaConnect({
      canvas,
      cards,
      heads,
      design,
      linkSources,
      managedIAM,
      link: addRelationship,
      announce,
      blocked: () => canvas.matches(".schema-editing,.schema-arranging"),
    });
  } else canvas.hidden = true;
  let inspected = selected, property;
  // A graph redraw replaces every field object. Keep a selection on this
  // browser entry only, without persisting draft values or touching source.
  const navigation = window.history;
  const fieldIdentity = (module, field) => {
    const service = module.service || design.name;
    const resource = design.architecture?.resources.find((r) => r.name === module.name && r.service === service);
    return {
      scope, revision: ctx.sourceRevision, service, module: module.name, field: field.name,
      resource: resource?.id, fieldId: resource?.fields?.[field.name],
    };
  };
  const matchesField = (stored, current) =>
    stored && current && Object.keys(current).every((key) => stored[key] === current[key]);
  function rememberField(module, field) {
    inspected = module;
    property = field;
    const state = navigation.state;
    const next = scope && field?.name && !managedIAM(module) ? fieldIdentity(module, field) : undefined;
    if (next ? matchesField(state?.schemaField, next) : !state?.schemaField) return;
    try {
      navigation.replaceState({ ...state, schemaField: next }, "");
    } catch { /* The current inspector can still work without browser history. */ }
  }
  const last = navigation.state?.schemaField;
  if (last && !ctx.focusPath) {
    const owners = modules.filter((m) => m.name === last.module && (m.service || design.name) === last.service);
    const module = owners.length === 1 && owners[0];
    const fields = module && !managedIAM(module) && module.fields.filter((f) => f.name === last.field);
    if (fields?.length === 1 && matchesField(last, fieldIdentity(module, fields[0])))
      rememberField(module, fields[0]);
    else rememberField(selected, undefined);
  }
  function inspectItem(m, f, endpoint) {
    return inspectSource({
      ctx, m, f, links, trigger: inspect, configure, open, managedIAM, endpoint,
      recent: () => history.recent(m, f),
      editing: !!active,
    });
  }
  const inspect = button("Inspect selection","search",()=>{
    if(!inspected)return announce("Choose a module or field first.");
    const m=inspected,f=property;
    if (inspectSource) return inspectItem(m, f);
    const path=m.name+(f?"."+f.name:"");
    const body=el("div",{class:"body"});
    const info=el("div",{class:"inspect-content"});
    const dialog=modal("Inspect selection",body);
    // Older shells may be missing both assets for the source inspector.
    dialog.classList.add("schema-inspector");
    const actions = el("div", { class: "graph-actions" });
    const views = el("div", { class: "views", role: "group", "aria-label": "Inspect" });
    const tabs = new Map();
    const show = (title) => {
      for (const [key, view] of tabs) view.trigger.setAttribute("aria-pressed", String(key === title));
      info.replaceChildren(el("pre", { class: "schema-diff", tabindex: 0, "aria-label": title }, tabs.get(title).content()));
    };
    function tab(title, content) {
      const trigger = button(title, null, () => show(title));
      tabs.set(title, { content, trigger });
      views.append(trigger);
    }
    views.addEventListener("keydown", (event) => {
      const keys = [...tabs.keys()];
      const i = keys.findIndex(key => tabs.get(key).trigger === document.activeElement);
      if (i < 0) return;
      const destination = {
        ArrowLeft: (i + keys.length - 1) % keys.length,
        ArrowRight: (i + 1) % keys.length,
        Home: 0,
        End: keys.length - 1,
      }[event.key];
      if (destination === undefined) return;
      event.preventDefault();
      tabs.get(keys[destination]).trigger.focus();
      show(keys[destination]);
    });
    const definition=()=>JSON.stringify(f||m,null,2);
    const refs=links.filter(l=>l.target===m.name || (l.source===m.name && (!f||l.field===f)));
    tab("Definition",definition);
    tab("References",()=>refs.map(l=>l.source+"."+l.name+" → "+l.target).join("\n")||"No matching local references.");
    tab("Indexes and API",()=>JSON.stringify({indexes:m.behavior?.indexes||[],indexed:m.fields.filter(f=>f.options?.index||f.options?.unique).map(f=>f.name),route:m.behavior?.basePath||moduleNaming(m).path,permissions:m.behavior?.permissions||"Check generated permissions"},null,2));
    tab("CLI declaration", () => {
      const preview = document.querySelector("#preview");
      if (managedIAM(m) || !preview.querySelector("code") || (!f && !m.fields.length)) return preview.innerText;
      return path + "\n" + declarations(f ? [f] : m.fields) + "\n\n" + preview.innerText;
    });
    tab("Changes", () => {
      if (!ctx.baseline) return "Browser draft · no saved source attached.";
      const original = baselineModule(ctx.baseline, m);
      const saved = f ? original?.fields.find(v => v.name === f.name) : original;
      return "Saved source\n" + (saved ? JSON.stringify(saved, null, 2) : "No saved declaration.") +
        "\nDraft\n" + definition();
    });
    const go=fn=>()=>{dialog.close();fn()};
    if(f&&!managedIAM(m))actions.append(button("Edit settings","sliders",go(()=>configure(m,f,m.fields.indexOf(f)))));
    actions.append(button("Open fields","table",go(()=>open(m))));
    if(ctx.baseline)actions.append(button("Review files and SQL","document",go(ctx.review)),button("Configure connection","db",go(ctx.connection)),button("Prepare offline revision",null,go(ctx.offline)));
    else info.setAttribute("aria-description","Generated files require a source folder.");
    show("Definition");
    const owner = m.service && m.service !== design.name ? design.name + " / " + m.service : design.name;
    body.append(
      el("div", { class: "schema-identity" },
        el("small", {}, owner),
        el("strong", {}, m.name, f ? "." : null, f ? el("wbr") : null, f?.name),
      ),
      responsiveChoices(views), info, actions,
      el("small", {}, ctx.baseline ? "Source review stages a copy. Database operations require a separate review." :
        "Generated code and migration plans require an open source project."),
    );
  });
  tools.append(inspect);
  canvas.addEventListener("focusin",event=>{
    const card=event.target.closest("article");
    const n=nodes.find(n=>n.card===card);
    if(!n)return;
    rememberField(n.m, n.m.fields[sourceRows.get(n.m).indexOf(event.target.closest(".schema-row"))]);
  });
  const nodes = modules.map(m=>({id:design.architecture?.resources.find(r=>r.name===m.name && r.service===(m.service||design.name))?.id || (m.service||design.name)+"/"+m.name, card:cards.get(m),m}));
  const byName = new Map(nodes.map(n=>[n.m.name,n]));
  const entries = () => nodes.flatMap(({m,id})=>[undefined,...m.fields].map(f=>({id,m,f,label:(m.service||design.name)+" / "+m.name+(f?"."+f.name:"")})));
  function jumpToEndpoint(module, node) {
    const n = byName.get(module);
    if (!n) return;
    if (camera) {
      camera.checkpoint();
      camera.select(n.id);
      camera.reveal(n.id, node);
    } else {
      node.focus({preventScroll:true});
      node.scrollIntoView({block:"center"});
    }
  }
  function chooseResult({ id, m, f }) {
    for (const node of nodes) {
      node.card.hidden = false;
      node.card.classList.toggle("current", node.m === m);
    }
    ctx.select(m);
    rememberField(m, f);
    const related = links.find(l => l.source === m.name && l.field === f);
    if (related) traces.set(design, related.source + "." + related.name + " → " + related.target);
    else traces.delete(design);
    refreshTrace();
    const row = f && sourceRows.get(m)[m.fields.indexOf(f)];
    const focus = (row && (row.querySelector("button") || row)) || heads.get(m.name).querySelector("button");
    camera.select(id);
    camera.reveal(id, focus);
  }
  camera = mapTools?.({
    board:canvas,nodes,key:"schema."+scope,signal:events.signal,initial:byName.get(selected?.name)?.id,
    overviewOnOpen: modules.length >= 12 && !ctx.focusPath && !traces.has(design),
    searchLabel:"Search schema",results:q=>entries().filter(item=>item.label.toLowerCase().includes(q)),
    draw:()=>redrawLinks?.(), onLayoutHistory:updateHistory, onPinChange:layout?.describePin,
    choose: chooseResult,
  });
  if (camera) {
    bindTraceHistory(trace);
    section.classList.add("schema-canvas");
    camera.frame.before(...(trace ? [trace] : []));
    if (trace) camera.bar.querySelector(".map-find").after(trace.querySelector(".trace-picker"));
    camera.bar.append(boardbar.querySelector(".schema-history"));
    const actions = el("div", { class: "schema-camera", role: "group", "aria-label": "Diagram controls" });
    actions.append(...camera.bar.querySelectorAll(":scope > button, :scope > output, :scope > .schema-history"));
    camera.bar.append(actions);
    for (const button of tools.querySelectorAll("button")) button.title = button.getAttribute("aria-label");
    for (const button of camera.bar.querySelectorAll("button")) button.title ||= button.getAttribute("aria-label");
    section.addEventListener("reveal-module", (e) => {
      const node = nodes.find(n => n.m === e.detail);
      if (node) chooseResult(node);
    }, listen);
  }
  section.addEventListener("click", e=>{
    const command=e.target.closest("[data-trace]")?.dataset.trace;
    if(!command || !camera)return;
    const link=links.find(l=>l.source+"."+l.name+" → "+l.target===traces.get(design));
    if(!link)return;
    const ends=[byName.get(link.source)?.id,byName.get(link.target)?.id];
    if(command==="fit")camera.pair(ends);
    if(command==="back"){
      camera.back();
      // Restore the camera and selection without reviving another trace's
      // filter over either endpoint of the relationship currently shown.
      if (byName.get(link.source)?.card.hidden || byName.get(link.target)?.card.hidden)
        releaseTraceFilter();
    }
    if(command==="clear"){
      traces.delete(design);
      refreshTrace();
      section.querySelector("#schema-trace-select")?.focus({preventScroll:true});
    }
    const seen=new Set([link.source,link.target]);
    if(command==="up"||command==="down"){
      for(const key of seen)for(const l of links)if((command==="up"?l.target:l.source)===key)seen.add(command==="up"?l.source:l.target);
    }
    if(["up","down","one","clear"].includes(command)){
      for(const n of nodes)n.card.hidden=command!=="clear"&&!seen.has(n.m.name);
      if(command!=="clear")camera.fit();
    }
    camera.refresh();
  });
  const previous = window.history.state?.inspection;
  if (previous && ctx.inspectAPI && inspectSource) {
    const { inspection, ...state } = window.history.state;
    window.history.replaceState(state, "");
    requestAnimationFrame(() => {
      if (!canvas.isConnected || document.querySelector("dialog[open]")) return;
      const matches = entries().filter(({ m, f }) =>
        m.name === inspection.module && f?.name === inspection.field &&
        (m.service || design.name) === inspection.service);
      inspect.focus({ preventScroll: true });
      if (inspection.scope !== scope || inspection.revision !== ctx.sourceRevision ||
        matches.length !== 1 || managedIAM(matches[0].m) || !inspection.endpoint) {
        return announce("The previous selection is unavailable. Choose a module or field to inspect.");
      }
      const { m, f } = matches[0];
      rememberField(m, f);
      document.querySelector("#editor")?.scrollTo(0, state.top || 0);
      inspectItem(m, f, inspection.endpoint);
    });
  } else if(ctx.focusPath&&selected)requestAnimationFrame(()=>{
    const [i,...nested]=ctx.focusPath;
    if(!canvas.isConnected || active || document.querySelector("dialog[open]"))return;
    const row=sourceRows.get(selected)?.[i];
    if (camera) chooseResult({...byName.get(selected.name), f:selected.fields[i]});
    else row?.querySelector("button")?.focus();
    if (nested.length) begin(selected, i, nested);
  });
  cleanupSchema = () => {
    events.abort();
    stopConnecting?.();
    layout?.destroy();
  };
  announce();
  return section;
}

// Arrange only the rendered cards. The design, its field order and all
// references used by the inspector and relationship tracer stay intact.
function installSchemaLayout({ canvas, cards, heads, design, linkSources, scope, redraw, announce }) {
  const articles = [...cards.values()];
  const listeners = new AbortController();
  const key = scope && "kimepop.schema-layout.v1." + scope;
  const identity = JSON.stringify(design.modules.map((m) => [m.name, m.service || ""]));
  const busy = () => canvas.matches('.schema-editing, .schema-linking, [aria-busy="true"]');
  let lanes = [],
    automatic,
    manual,
    drag,
    frame,
    suppressClick;

  // A saved arrangement must account for each live module exactly once.
  // Never interpret storage values as selectors or move arbitrary nodes.
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (
        saved?.identity === identity &&
        Array.isArray(saved.order) &&
        saved.order.every((lane) => Array.isArray(lane) && lane.length)
      ) {
        const indices = saved.order.flat();
        if (
          indices.length === articles.length &&
          new Set(indices).size === articles.length &&
          indices.every((i) => Number.isInteger(i) && articles[i])
        )
          manual = saved.order.map((lane) => lane.map((i) => articles[i]));
      }
    } catch {
      // Storage can be disabled, or an old preference may be unreadable.
    }
  }

  const current = () => lanes.map((lane) => [...lane.children]);
  function show(order) {
    const focus = canvas.contains(document.activeElement) && document.activeElement;
    order.forEach((column, i) => {
      const lane = lanes[i];
      column.forEach((card, j) => {
        if (lane.children[j] !== card) lane.insertBefore(card, lane.children[j] || null);
      });
    });
    if (focus && document.activeElement !== focus) focus.focus({ preventScroll: true });
  }
  function refresh() {
    const next = [...canvas.querySelectorAll(":scope > .lane")];
    if (next.length === lanes.length && next.every((lane, i) => lane === lanes[i])) return;
    if (drag) finish(false, false);
    lanes = next;
    automatic = current();
    if (!manual) return;
    // Reflow in reading order. Widening restores the user's exact columns
    // until another move explicitly replaces them at a different width.
    const readingOrder = manual.flat();
    show(
      manual.length === lanes.length ? manual : automatic.map((lane) => readingOrder.splice(0, lane.length)),
    );
    redraw?.();
  }
  function save(card) {
    manual = card ? current() : undefined;
    const message = card
      ? card.getAttribute("aria-label") +
        " moved to position " +
        (manual.flat().indexOf(card) + 1) +
        " of " +
        cards.size +
        "."
      : "Automatic layout restored.";
    let persisted = false;
    if (key) {
      try {
        if (manual) {
          const order = manual.map((lane) => lane.map((item) => articles.indexOf(item)));
          localStorage.setItem(key, JSON.stringify({ identity, order }));
        } else localStorage.removeItem(key);
        persisted = true;
      } catch {}
    }
    announce(message + (persisted ? "" : " This layout change lasts until you leave this view."));
  }

  // When removing the only card would leave a blank column, exchange
  // positions instead. The same rule applies to keyboard and pointer moves.
  function arrange(original, card, column, row) {
    const order = original.map((lane) => lane.slice());
    const source = order.find((lane) => lane.includes(card));
    const target = order[column];
    if (source !== target && source.length === 1) {
      row = Math.min(row, target.length - 1);
      source[0] = target[row];
      target[row] = card;
    } else {
      source.splice(source.indexOf(card), 1);
      target.splice(row, 0, card);
    }
    // A swap or a change higher in the lane can also move a pinned card.
    // Revert a disallowed pointer preview without saving a new arrangement.
    if (original.some((lane, i) => {
      const lastPin = lane.findLastIndex(item => item.classList.contains("map-pin"));
      return lastPin >= 0 && lane.slice(0, lastPin + 1).some((item, j) => order[i][j] !== item);
    })) {
      show(original);
      return false;
    }
    show(order);
    return true;
  }
  function keyboard(event, handle, card) {
    const { key } = event;
    if (
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(key)
    )
      return;
    event.preventDefault();
    if (drag || busy() || card.classList.contains("map-pin") || canvas.classList.contains("map-free")) return;
    const start = current();
    const column = lanes.indexOf(card.parentElement);
    const row = start[column].indexOf(card);
    const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
    let moved;
    if ((key === "ArrowLeft" || key === "ArrowRight") && lanes.length > 1) {
      if (!start[column + step]) return;
      moved = arrange(start, card, column + step, row);
    } else {
      const linear = start.flat();
      const neighbour = linear[linear.indexOf(card) + step];
      if (!neighbour) return;
      const other = lanes.indexOf(neighbour.parentElement);
      moved = arrange(start, card, other, start[other].indexOf(neighbour) + Number(column !== other && step < 0));
    }
    if (!moved) return announce("That move would displace a pinned module. Unpin it in Layout tools first.");
    redraw?.();
    handle.focus({ preventScroll: true });
    handle.scrollIntoView({ block: "nearest", inline: "nearest" });
    save(card);
  }

  // Measure once in canvas coordinates so moving another card out of the
  // way cannot change the hit target while the pointer is stationary.
  function begin(event, handle, card) {
    if (drag || busy() || card.classList.contains("map-pin") || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const box = canvas.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const bounds = current().map((lane) =>
      lane.map((item) => {
        const b = item.getBoundingClientRect();
        return { x: b.left + b.width / 2 - box.left, y: b.top - box.top, height: b.height };
      }),
    );
    drag = {
      handle,
      card,
      bounds,
      original: current(),
      id: event.pointerId,
      events: new AbortController(),
      x: event.clientX,
      y: event.clientY,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      scroller: canvas.closest("#editor"),
    };
    const options = { signal: drag.events.signal, capture: true };
    window.addEventListener("pointermove", move, options);
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId === drag.id) finish(!busy());
      },
      options,
    );
    const cancel = () => finish(false);
    window.addEventListener(
      "pointercancel",
      (e) => {
        if (e.pointerId === drag.id) cancel();
      },
      options,
    );
    // Moving a focused button between parents also dispatches blur. Only
    // leaving the window cancels the gesture.
    window.addEventListener("blur", cancel, { signal: drag.events.signal });
    window.addEventListener("resize", cancel, options);
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      },
      options,
    );
  }
  function move(event) {
    if (event.pointerId !== drag.id) return;
    if (busy()) return finish(false);
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 7) return;
      drag.active = true;
      suppressClick = true;
      canvas.setPointerCapture(drag.id);
      canvas.addEventListener(
        "lostpointercapture",
        (e) => {
          if (e.target === canvas && e.pointerId === drag.id) finish(false);
        },
        { signal: drag.events.signal },
      );
      canvas.classList.add("schema-arranging");
      drag.card.classList.add("schema-moving");
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    cancelAnimationFrame(frame);
    preview();
  }
  function preview() {
    if (!canvas.isConnected || busy()) return finish(false);
    const { card, x, y, dx, dy, bounds, original, scroller } = drag;
    const box = canvas.getBoundingClientRect();
    const nearest = (distances) => distances.indexOf(Math.min(...distances));
    const stacked = bounds.length > 1 && bounds[0][0].x === bounds[1][0].x;
    const column = nearest(
      bounds.map((lane) => {
        if (!stacked) return Math.abs(x - box.left - lane[0].x);
        const last = lane.at(-1);
        return Math.max(0, lane[0].y - (y - box.top), y - box.top - last.y - last.height);
      }),
    );
    const lane = bounds[column];
    let row = nearest(lane.map((b) => Math.abs(y - dy - box.top - b.y)));
    if (row === lane.length - 1 && y - box.top > lane[row].y + lane[row].height / 2) row++;
    arrange(original, card, column, row);
    const rect = card.getBoundingClientRect();
    const left = rect.left - (drag.tx || 0);
    const top = rect.top - (drag.ty || 0);
    drag.tx = Math.max(box.left, Math.min(x - dx, box.right - rect.width)) - left;
    drag.ty = Math.max(box.top, Math.min(y - dy, box.bottom - rect.height)) - top;
    card.style.transform = "translate(" + drag.tx + "px," + drag.ty + "px)";
    redraw?.();
    if (!scroller) return;
    const viewport = scroller.getBoundingClientRect();
    const speed = y < viewport.top + 36 ? -12 : y > viewport.bottom - 36 ? 12 : 0;
    if (speed && y >= viewport.top && y <= viewport.bottom) {
      const before = scroller.scrollTop;
      scroller.scrollTop += speed;
      if (before !== scroller.scrollTop) frame = requestAnimationFrame(preview);
    }
  }
  function finish(commit, restore = true) {
    const { events, active, id, handle, card, original } = drag;
    drag = undefined;
    events.abort();
    cancelAnimationFrame(frame);
    if (!active) return;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.classList.remove("schema-arranging");
    card.classList.remove("schema-moving");
    card.style.removeProperty("transform");
    if (!restore) return;
    if (!commit) show(original);
    redraw?.();
    handle.focus({ preventScroll: true });
    if (!commit) announce("Move cancelled.");
    else if (current().some((lane, i) => lane.some((item, j) => item !== original[i][j]))) save(card);
  }

  const options = { signal: listeners.signal };
  const pinHints = new Map();
  if (cards.size > 1 || mapTools) {
    for (const [module, card] of cards) {
      const handle = heads.get(module.name).querySelector("button");
      handle.classList.add("schema-handle");
      handle.append(el("span", {class:"schema-grip", "aria-hidden":"true", title:"Drag to move"}));
      const movement = mapTools
        ? "Drag to move · Shift + arrows to nudge" + (linkSources.has(module) ? " · Alt + drag to connect" : "")
        : "Drag the grip or use Alt + arrows to reorder";
      const name = handle.title, description = handle.getAttribute("aria-description");
      const caption = card.querySelector(".map-caption");
      const describe = (pin) => {
        handle.title = [name, pin || movement].filter(Boolean).join(" · ");
        handle.setAttribute("aria-description", [description, pin || movement].filter(Boolean).join(". "));
        if (pin) handle.removeAttribute("aria-keyshortcuts");
        else handle.setAttribute("aria-keyshortcuts", mapTools ? "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight" :
          "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight");
        if (caption) caption.title = "Click to focus " + module.name + " · " + (pin || "Drag to move");
      };
      pinHints.set(card, describe);
      describe("");
      handle.addEventListener("pointerdown", (event) => {
        if (canvas.classList.contains("map-free") || !event.target.closest(".schema-grip")) return;
        if (!mapTools || event.altKey || canvas.classList.contains("schema-columns")) begin(event, handle, card);
      }, options);
      handle.addEventListener("keydown", (event) => keyboard(event, handle, card), options);
    }
    canvas.addEventListener(
      "click",
      (event) => {
        if (!suppressClick || !event.detail || !event.target.closest(".schema-handle")) return;
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      },
      { ...options, capture: true },
    );
  }
  refresh();
  return {
    refresh,
    describePin: (card, pin) => pinHints.get(card)?.(pin),
    custom: () => !!manual,
    reset() {
      if (busy()) return;
      if (drag) finish(false);
      show(automatic);
      redraw?.();
      save(null);
      canvas.querySelector(".schema-handle")?.focus({ preventScroll: true });
    },
    destroy() {
      if (drag) finish(false, false);
      listeners.abort();
    },
  };
}

// The gesture only selects a pair. The ordinary relationship editor still owns
// constraints, review and saving. No draft is changed while drawing a line.
function installSchemaConnect({ canvas, design, cards, heads, managedIAM, linkSources, link, announce, blocked }) {
  const controls = [];
  let cancel;

  function choose(source, trigger, keyboard, pointerId) {
    if (blocked() || !canvas.isConnected || !design.modules.includes(source) || managedIAM(source)) return;
    const choices = relatedModules(design, source, false).filter((m) => cards.has(m));
    if (!choices.length) return;
    const scope = new AbortController();
    const options = { capture: true, signal: scope.signal };
    const origin = cards.get(source);
    const targets = new Map(choices.map((m) => [cards.get(m), m]));
    const title = (m) => heads.get(m.name).querySelector("button.plain");
    const candidate = (node) => targets.get(node?.closest("article"));
    const restore = [];
    const hint = "Choose a target for " + source.name + ". Arrow keys move, Enter reviews, Escape cancels.";

    // Reuse the module buttons, including managed reference targets. While
    // choosing, a tap anywhere on a target must not edit an underlying field.
    for (const [m, card] of cards) {
      const picker = targets.has(card) ? title(m) : null;
      for (const b of card.querySelectorAll("button:not([inert])")) {
        if (b === trigger || b === picker) continue;
        b.inert = true;
        restore.push(() => (b.inert = false));
      }
      if (!picker) continue;
      const previous = ["title", "aria-label", "aria-description", "aria-keyshortcuts"].map((name) => [
        name,
        picker.getAttribute(name),
      ]);
      card.classList.add("schema-candidate");
      picker.title = "Connect " + source.name + " to " + m.name;
      picker.setAttribute("aria-label", picker.title);
      picker.setAttribute("aria-description", "Enter to review or Escape to cancel.");
      picker.removeAttribute("aria-keyshortcuts");
      restore.push(() => {
        for (const [name, value] of previous) {
          if (value == null) picker.removeAttribute(name);
          else picker.setAttribute(name, value);
        }
        card.classList.remove("schema-candidate", "schema-destination");
      });
    }
    const original = trigger.title;
    trigger.title = "Cancel connection from " + source.name;
    trigger.setAttribute("aria-label", trigger.title);
    trigger.removeAttribute("aria-description");
    trigger.replaceChildren(icon("x"));
    origin.classList.add("schema-origin");
    canvas.classList.add("schema-linking");
    announce(hint);

    // Keep the temporary layer inside a card, independent of lane reflow and
    // the persisted relationship SVG (which may redraw during the gesture).
    const ns = "http://www.w3.org/2000/svg";
    const wire = document.createElementNS(ns, "svg");
    const line = document.createElementNS(ns, "path");
    const end = document.createElementNS(ns, "circle");
    wire.classList.add("schema-wire");
    wire.setAttribute("aria-hidden", "true");
    end.setAttribute("r", 4);
    wire.append(line, end);
    origin.prepend(wire);
    let current;
    function show(target, point) {
      if (current !== target) {
        cards.get(current)?.classList.remove("schema-destination");
        current = target;
        cards.get(target)?.classList.add("schema-destination");
        announce(target ? source.name + " → " + target.name + ". Select to review. Escape to cancel." : hint);
      }
      if (!target && !point) {
        wire.style.display = "none";
        return;
      }
      wire.style.display = "";
      const box = origin.getBoundingClientRect();
      const from = trigger.getBoundingClientRect();
      const to = target && heads.get(target.name).getBoundingClientRect();
      const bounds = canvas.getBoundingClientRect();
      const sameLane = to && Math.abs(to.left - box.left) < 3;
      const right = to && to.left > box.right;
      const x = (to ? (right ? box.right : box.left) : from.left + from.width / 2) - box.left;
      const y = from.top + from.height / 2 - box.top;
      const u =
        (to
          ? right || sameLane
            ? to.left
            : to.right
          : Math.min(bounds.right - 6, Math.max(bounds.left + 6, point.clientX))) - box.left;
      const v =
        (to ? to.top + to.height / 2 : Math.min(bounds.bottom - 6, Math.max(bounds.top + 6, point.clientY))) -
        box.top;
      const mid = sameLane ? -18 : (x + u) / 2;
      // Cross the top gutter when another lane separates the cards.
      const spansLanes = to && Math.abs(x - u) > parseFloat(getComputedStyle(canvas).columnGap) + 3;
      const offset = right ? 11 : -11;
      const path = spansLanes
        ? `H${x + offset} V${bounds.top - box.top + 10} H${u - offset} V${v} H${u}`
        : `C${mid} ${y} ${mid} ${v} ${u} ${v}`;
      line.setAttribute("d", `M${x} ${y} ${path}`);
      end.setAttribute("cx", u);
      end.setAttribute("cy", v);
    }
    const resize = new ResizeObserver(() => {
      if (current) show(current);
    });
    resize.observe(canvas);
    const editor = canvas.closest("#editor");
    let frame;
    function preview(e) {
      if (pointerId != null && e.pointerId !== pointerId) return;
      cancelAnimationFrame(frame);
      show(candidate(document.elementFromPoint(e.clientX, e.clientY)), pointerId == null ? null : e);
      if (!editor || pointerId == null) return;
      // A short viewport may only fit one card. Scroll the editor while the
      // pointer is held near its edge, stopping at the bounds of the diagram.
      const view = editor.getBoundingClientRect();
      const board = canvas.getBoundingClientRect();
      const { clientX: x, clientY: y } = e;
      if (x < view.left || x > view.right || y < view.top || y > view.bottom) return;
      const before = editor.scrollTop;
      if (y < view.top + 36 && board.top < view.top) editor.scrollTop -= Math.min(12, view.top - board.top);
      else if (y > view.bottom - 36 && board.bottom > view.bottom)
        editor.scrollTop += Math.min(12, board.bottom - view.bottom);
      if (editor.scrollTop !== before) frame = requestAnimationFrame(() => preview(e));
    }
    function finish(target, refocus = true) {
      scope.abort();
      cancelAnimationFrame(frame);
      resize.disconnect();
      cancel = null;
      wire.remove();
      canvas.classList.remove("schema-linking");
      origin.classList.remove("schema-origin");
      trigger.title = original;
      trigger.setAttribute("aria-label", "Connect from " + source.name);
      trigger.setAttribute("aria-description", instructions);
      trigger.replaceChildren(icon("url"));
      for (const undo of restore) undo();
      announce("");
      if (refocus) {
        // The original button may still have focus after edge scrolling.
        // focus() alone would leave the keyboard cursor outside the viewport.
        trigger.focus({ preventScroll: true });
        trigger.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      if (
        target &&
        !blocked() &&
        design.modules.includes(source) &&
        !managedIAM(source) &&
        relatedModules(design, source).includes(target)
      )
        link(source, target);
    }
    cancel = (focus = true) => finish(null, focus);
    document.addEventListener("pointermove", preview, options);
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!canvas.contains(e.target)) finish(null, false);
        else if (e.target !== trigger) e.stopPropagation();
      },
      options,
    );
    // A field is inert while picking. Otherwise a click in its place focuses
    // the scrollable main pane before the card receives its click.
    canvas.addEventListener("mousedown", (e) => e.preventDefault(), options);
    canvas.addEventListener(
      "click",
      (e) => {
        if (trigger.contains(e.target)) return;
        e.stopPropagation();
        e.preventDefault();
        finish(candidate(e.target));
      },
      options,
    );
    document.addEventListener(
      "focusin",
      (e) => {
        if (!canvas.contains(e.target)) finish(null, false);
        else show(candidate(e.target));
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const index = choices.indexOf(candidate(document.activeElement));
        const next = {
          ArrowRight: index + 1,
          ArrowDown: index + 1,
          ArrowLeft: index - 1,
          ArrowUp: index - 1,
          Home: 0,
          End: choices.length - 1,
        };
        if (e.key !== "Escape" && !Object.hasOwn(next, e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") finish();
        else title(choices[(next[e.key] + choices.length) % choices.length]).focus();
      },
      options,
    );
    window.addEventListener("blur", () => finish(null, false), { signal: scope.signal });
    if (keyboard) title(choices[0]).focus();
    return {
      move: preview,
      drop: (e) => finish(candidate(document.elementFromPoint(e.clientX, e.clientY))),
    };
  }

  const instructions = "Drag to a module or press Enter to choose a target.";
  for (const m of linkSources) {
    const head = heads.get(m.name);
    let press;
    let drag;
    let ignoreClick = false;
    const start = action(
      "Connect from " + m.name,
      "url",
      (e) => {
        if (ignoreClick && e.detail) return;
        if (cancel) cancel();
        else choose(m, start, !e.detail);
      },
      "schema-link",
    );
    start.title += ". Drag to a module or click to choose one.";
    start.setAttribute("aria-description", instructions);
    start.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      ignoreClick = false;
      if (cancel || blocked()) return;
      press = e;
      start.setPointerCapture(e.pointerId);
    });
    start.addEventListener("pointermove", (e) => {
      if (
        press?.pointerId !== e.pointerId ||
        drag ||
        Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < 5
      )
        return;
      ignoreClick = true;
      drag = choose(m, start, false, e.pointerId);
      drag?.move(e);
    });
    function release(e) {
      if (press?.pointerId !== e.pointerId) return;
      press = null;
      if (drag && cancel) {
        if (e.type === "pointerup") drag.drop(e);
        else cancel();
      }
      drag = null;
    }
    start.addEventListener("pointerup", release);
    start.addEventListener("pointercancel", release);
    start.addEventListener("lostpointercapture", release);
    head.insertBefore(start, head.lastElementChild);
    controls.push(start);
  }
  return () => {
    cancel?.(false);
    for (const start of controls) start.remove();
  };
}
