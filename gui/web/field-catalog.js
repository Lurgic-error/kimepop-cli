import { el, button, item, modal, notify } from "./ui.js";
import { grid } from "./admin.js";
import { canAddField, field, numberingOptions, serviceDesign } from "./design.mjs";
import { fieldDialog, settingsSummary } from "./schema.js";

const group = (...children) => el("div", { class: "adm-actions" }, ...children);

function describe(m, fields, owner, parents = [], trail = []) {
  return fields.flatMap((f, index) => {
    const path = [...trail, f.name || "Field " + (index + 1)];
    const { default: value, dynamicDefault, ...rules } = f.options || {};
    const name = [m.name, ...path].join(".");
    const numbering = f.numbering || {};
    const format = rules.format || "{number}";
    const fiscal = format.includes("{fiscalYear}")
      ? new Date(Date.UTC(2024, (rules.fiscalMonth || 1) - 1, 1)).toLocaleString("en", {
          month: "long",
          timeZone: "UTC",
        })
      : null;
    const row = {
      m,
      f,
      index,
      parents,
      name: owner ? name + " · " + owner : name,
      path: name,
      type: f.type + (f.array ? "[]" : ""),
      rules: [f.required ? "Required" : "Optional", settingsSummary(rules)].filter(Boolean).join(" · "),
      initial: settingsSummary({ default: value, dynamicDefault }).replace(/^Default /, ""),
      format,
      series: [
        "Start " + (rules.start || 1),
        rules.width && rules.width + " digits",
        rules.scope && "Scope · " + rules.scope,
        fiscal && "Fiscal year starts in " + fiscal,
      ]
        .filter(Boolean)
        .join(" · "),
      policy: [
        numbering.gapless && "Gapless",
        numbering.reserveUntil ? "Reserved until " + numbering.reserveUntil : "Issue on creation",
        numbering.voidOn && "Void at " + numbering.voidOn,
      ]
        .filter(Boolean)
        .join(" · "),
      tracked: !!numberingOptions(numbering),
    };
    return [row, ...(f.type === "object" ? describe(m, f.properties, owner, [...parents, f], path) : [])];
  });
}

function chooseModule(trigger, choices, open) {
  if (choices.length === 1) return open(choices[0].m);
  const list = el("div", { class: "body" });
  trigger.focus({ preventScroll: true });
  const dialog = modal("Choose a module", list);
  for (const { m, title } of choices) {
    const choose = button(title, "cube", () => {
      dialog.close();
      open(m);
    });
    choose.setAttribute("aria-label", "Choose " + title);
    list.append(choose);
  }
}

export function renderCatalog(ctx) {
  const { root, design, view, workspace, persisted } = ctx;
  if (workspace?.deployment) return;
  const numbers = view === "numbering";
  const params = new URLSearchParams(location.search);
  const scope = params.get("module");
  // The router already resolved the module and its owning service together.
  // Never select a sibling with the same name or broaden an incomplete link.
  const choices = ctx
    .moduleChoices()
    .filter(({ m }) => (!scope || m === ctx.selected) && !(workspace && m.domain === "iam"));
  if (params.has("module") ? !scope || choices.length !== 1 : params.has("memberId")) {
    root.append(
      el("p", { role: "alert" }, "Module unavailable. Choose a module you can edit."),
      button("All modules", "layers", () => ctx.go(view)),
    );
    return;
  }
  const supported = (m) => {
    const owner = serviceDesign(design, m);
    return owner.runtime === "node" || ["postgres", "sqlite", "mysql", "mongodb"].includes(owner.database);
  };
  const candidates = choices.filter(({ m }) => supported(m) && canAddField(m.fields));
  const rows = choices
    .flatMap(({ m, title }) =>
      describe(m, m.fields, !scope && title !== m.name ? m.service || design.name : ""),
    )
    .filter((r) => !numbers || (!r.parents.length && r.f.type === "sequence"));
  root.classList.add("adm", "field-catalog", "catalog-" + view);
  const key = ({ m, path }) => [view, m.service || design.name, path].join(":");
  const focus = (m, f) =>
    ctx.afterRender(() => {
      const list = document.querySelector(".field-catalog.catalog-" + view);
      if (!list || document.querySelector("dialog[open]")) return;
      const current = [m.name, f.name].join(".");
      const found = rows.find((r) => r.f === f);
      const id = key(found || { m, path: current });
      const row = [...list.querySelectorAll("tr[data-return-key]")].find((r) => r.dataset.returnKey === id);
      if (row) return row.querySelector("button")?.focus();
      if (!m.fields.includes(f) && !found) return list.querySelector("header .primary")?.focus();
      notify("The field is outside your current search.");
      list.querySelector(".adm-filter input")?.focus();
    });
  function configure(row) {
    const { m, f, parents, index } = row;
    const restore = () => focus(m, f);
    if (numbers) return ctx.numberingDialog(m, f, index, { restore });
    fieldDialog({
      edit: ctx.edit,
      design,
      m,
      f,
      parents,
      index,
      existing: !!workspace,
      restore,
      openField: () => ctx.openField(m, parents, index),
    });
  }
  function addSequence(m) {
    const f = field("", "sequence");
    ctx.numberingDialog(m, f, m.fields.length, { creating: true, restore: () => focus(m, f) });
  }
  const add = !choices.length
    ? button("Add module", "plus", () => ctx.moduleDialog(), "primary")
    : numbers
      ? candidates.length
        ? button(
            "Add sequence",
            "plus",
            ({ currentTarget }) => chooseModule(currentTarget, candidates, addSequence),
            "primary",
          )
        : null
      : button("Edit fields", "table", ({ currentTarget }) =>
          chooseModule(currentTarget, choices, (m) => ctx.openField(m, [], 0)),
        );
  const tools = group(
    scope ? button("All modules", "layers", () => ctx.go(view)) : null,
    button(numbers ? "Field settings" : "Numbering", numbers ? "sliders" : "sequence", () =>
      ctx.go(numbers ? "field-rules" : "numbering", scope),
    ),
    add,
  );
  const description = [];
  if (scope) description.push("Module · " + choices[0].title + ".");
  if (numbers) {
    if (choices.length && !candidates.length)
      description.push(
        choices.some(({ m }) => supported(m))
          ? "Each supported module already has 64 fields."
          : "Use PostgreSQL, MySQL, MongoDB or SQLite to add a sequence.",
      );
    if (workspace && !persisted) description.push("Apply source changes before reviewing saved numbers.");
    else if (workspace && rows.some((r) => r.tracked))
      description.push("Preview existing numbers before backfilling. Existing numbers stay unchanged.");
    else if (rows.length && !rows.some((r) => r.tracked))
      description.push("Enable gapless numbering, reservations or voiding to track issued numbers.");
  }
  if (workspace && design.modules.some((m) => m.domain === "iam"))
    description.push("IAM modules are managed separately.");
  const actionColumn = {
    title: "Actions",
    draw: (row) => {
      const edit = button(numbers ? "Numbering" : "Configure", "sliders", () => configure(row));
      edit.setAttribute("aria-label", (numbers ? "Numbering for " : "Configure ") + row.name);
      const actions = group(edit);
      if (numbers && workspace && persisted && row.tracked) {
        const backfill = button("Backfill", "db", () => ctx.backfillField(row.path));
        backfill.setAttribute("aria-label", "Backfill " + row.name);
        actions.append(backfill);
      }
      return actions;
    },
  };
  root.append(
    grid({
      title: numbers ? "Sequences" : "Fields and properties",
      glyph: numbers ? "sequence" : "table",
      key: view,
      description: description.join(" "),
      tool: tools,
      items: rows,
      returnKey: key,
      empty: !choices.length
        ? "Add a module to begin."
        : numbers
          ? candidates.length
            ? "No sequences yet. Add a sequence to generate numbers when records are created."
            : "No sequences yet."
          : "No fields yet. Open Edit fields to add a field.",
      columns: [
        { key: "name", title: numbers ? "Sequence" : "Field", draw: (r) => el("strong", {}, r.name) },
        ...(numbers
          ? [
              { key: "format", title: "Format", draw: (r) => el("code", {}, r.format) },
              { key: "series", title: "Counter" },
              { key: "policy", title: "Issuing policy" },
            ]
          : [
              { key: "type", title: "Type", draw: (r) => item(r.f.type, r.type, true) },
              { key: "rules", title: "Rules" },
              { key: "initial", title: "Default" },
            ]),
        actionColumn,
      ],
    }),
  );
  const search = root.querySelector(".adm-filter input");
  if (search) {
    search.placeholder = "Search";
    search.onkeydown = (event) => {
      if (event.key === "Escape") {
        search.value = "";
        search.oninput();
      }
    };
  }
}
