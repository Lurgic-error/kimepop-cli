import { t } from "./i18n.mjs";
import { node, button, input, picker, choiceGroup } from "./controls.mjs";
import { query, condition, all, any, not } from "./queryset.mjs";

const options = (entries) => Object.entries(entries).map(([value, label]) => ({ value, label: t(label) }));
const numeric = (f) => ["number", "integer"].includes(f.type);
function operators(f) {
  const match = { exact: "Equals", different: "Does not equal" };
  if (numeric(f))
    Object.assign(match, { gt: "Greater than", gte: "At least", lt: "Less than", lte: "At most" });
  else if (f.type !== "boolean")
    Object.assign(match, { icontains: "Contains", startswith: "Starts with", endswith: "Ends with" });
  return options({ ...match, isnull: "Is missing", present: "Is present" });
}

export function mountQuery(container, { fields, rows, apply, across = false }, session = {}) {
  container.replaceChildren();
  if (!fields.length) return;
  const choices = fields.map((f) => ({ value: f.name, label: f.label || f.name }));
  const find = (key) => fields.find((f) => f.name === key);
  const form = node("form", null, "query-builder");
  const heading = node("div", null, "bar");
  const actions = node("div", null, "actions");
  const conditions = node("div");
  const summary = node("div", null, "query-line");
  const status = node("p");
  status.role = "status";
  const rules = new Map();
  let dirty = false,
    committed = {};
  function pending() {
    dirty = true;
    status.textContent = across
      ? t("Apply pending changes to all loaded records.")
      : t("Changes are pending. Apply to update this page.");
  }
  function matchControl() {
    let mode = all;
    const match = choiceGroup(
      t("Match conditions"),
      [
        { label: t("All"), value: all },
        { label: t("Any"), value: any },
      ],
      mode,
      (next) => {
        mode = next;
        pending();
      },
      true,
    );
    return { match, read: (children) => mode(...Array.from(children.values(), (read) => read())) };
  }
  const rootMode = matchControl();
  const clauses = new Map();
  const add = button(t("Add condition"), () => addRule(rules, conditions, add));
  let serial = 0;
  const addGroup = button(t("Add group"), () => {
    const title = t("Condition group {number}", { number: ++serial });
    const box = node("div", null, "query-clause");
    box.role = "group";
    box.setAttribute("aria-label", title);
    const children = new Map();
    const mode = matchControl();
    const header = node("div", null, "query-line");
    const name = node("h3", title);
    const addChild = button(t("Add to group"), () => addRule(children, box, addChild));
    const remove = button(t("Remove group"), () => {
      rules.delete(box);
      clauses.delete(box);
      box.remove();
      updateAdd();
      addGroup.focus();
      pending();
    });
    header.append(name, mode.match, addChild, remove);
    box.append(header);
    clauses.set(box, { children, addChild });
    rules.set(box, () => mode.read(children));
    conditions.append(box);
    addRule(children, box, addChild);
  });
  function updateAdd() {
    let count = rules.size - clauses.size;
    for (const { children } of clauses.values()) count += children.size;
    add.disabled = count >= 24;
    addGroup.disabled = add.disabled || clauses.size >= 6;
    for (const { children, addChild } of clauses.values()) {
      addChild.disabled = add.disabled;
      // Keep a group meaningful. Removing the group is always available.
      for (const line of children.keys()) line.lastElementChild.disabled = children.size === 1;
    }
  }
  function addRule(bucket, container, trigger) {
    const line = node("div", null, "query-line");
    const field = picker(t("Field"), choices, choices[0].value, () => {
      replaceComparison();
      field.focus();
      pending();
    });
    let comparison, value;
    const remove = button(t("Remove"), () => {
      line.remove();
      bucket.delete(line);
      updateAdd();
      trigger.focus();
      pending();
    });
    function replaceValue() {
      const f = find(field.value);
      const previous = value;
      value =
        f.type === "boolean"
          ? picker(t("Value"), options({ true: "True", false: "False" }), "true", pending)
          : input(t("Value"), numeric(f) ? "number" : "text", "");
      const control = value.querySelector("input");
      if (control) {
        control.required = true;
        control.maxLength = 512;
        if (f.type === "number") control.step = "any";
        control.oninput = pending;
      }
      if (previous) previous.replaceWith(value);
    }
    function changeOperation() {
      value.hidden = ["isnull", "present"].includes(comparison.value);
      const control = value.querySelector("input");
      if (control) control.disabled = value.hidden;
      pending();
    }
    function replaceComparison() {
      comparison = picker(t("Comparison"), operators(find(field.value)), "exact", changeOperation);
      replaceValue();
      line.replaceChildren(field, comparison, value, remove);
    }
    replaceComparison();
    bucket.set(line, () => {
      const op = comparison.value;
      if (value.hidden) return condition(field.value, "isnull", op === "isnull");
      const f = find(field.value);
      const raw = value.querySelector("input")?.value ?? value.value;
      const v = numeric(f) ? Number(raw) : f.type === "boolean" ? raw === "true" : raw;
      return op === "different" ? not(condition(field.value, "exact", v)) : condition(field.value, op, v);
    });
    container.append(line);
    updateAdd();
    field.focus();
    pending();
  }
  const clear = button(t("Clear query"), () => {
    mountQuery(container, { fields, rows, apply, across }, session);
    apply(rows);
    container.querySelector("button")?.focus();
  });
  const submit = node("button", t("Apply query"), "primary");
  submit.type = "submit";
  actions.append(add, addGroup, clear, submit);
  const title = node("h2", across ? t("Query all pages") : t("Query this page"));
  heading.append(title, actions);
  const order = picker(
    t("Sort by"),
    [
      { value: "", label: t("Service order") },
      ...choices.filter((c) => !["decimal", "percentage"].includes(find(c.value).type)),
    ],
    "",
    (v) => {
      direction.hidden = !v;
      pending();
    },
  );
  const direction = picker(t("Direction"), options({ asc: "Ascending", desc: "Descending" }), "asc", pending);
  direction.hidden = true;
  const measure = picker(
    t("Total"),
    [{ value: "", label: t("Count only") }, ...choices.filter((c) => find(c.value).type === "integer")],
    "",
    pending,
  );
  const groupBy = picker(t("Group by"), [{ value: "", label: t("No groups") }, ...choices], "", pending);
  const groups = node("div", null, "query-groups");
  groups.hidden = true;
  summary.append(rootMode.match, order, direction, groupBy, measure);
  form.append(heading, summary, conditions, status, groups);
  function evaluate({ predicate, sort, total, by }) {
    const names = fields.map((f) => f.name);
    let index = "index";
    while (names.includes(index)) index += "_";
    let result = query(
      rows.map((r, i) => ({ ...r, [index]: i })),
      [index, ...names],
    );
    if (predicate) result = result.filter(predicate);
    if (sort) result = result.orderBy(sort);
    const selected = result.list().map((r) => rows[r[index]]);
    const number = (value) =>
      value === null ? t("Unavailable") : value.toLocaleString(document.documentElement.lang || undefined);
    const counts = { count: selected.length, size: rows.length };
    let message = across
      ? t("{count} of {size} records across all pages.", counts)
      : t("{count} of {size} records on this page.", counts);
    if (total) {
      const { sum } = result.aggregate({ sum: ["sum", total] }).first();
      message += " " + t("{field} total {value}.", { field: find(total).label || total, value: number(sum) });
    }
    const table = node("table");
    if (by && selected.length) {
      const labels = [find(by).label || by, t("Records")];
      if (total) labels.push(t("Total") + " · " + (find(total).label || total));
      table.setAttribute("aria-label", t("Group by") + " " + labels[0]);
      const heading = table.createTHead().insertRow();
      labels.forEach((label, i) => {
        const cell = node("th", label, i ? "numeric" : "");
        cell.scope = "col";
        heading.append(cell);
      });
      const body = table.createTBody();
      const countKey = by === "count" ? "recordCount" : "count";
      const sumKey = by === "sum" ? "recordSum" : "sum";
      const metrics = { [countKey]: ["count"] };
      if (total) metrics[sumKey] = ["sum", total];
      for (const record of result.groupBy(by).aggregate(metrics).list()) {
        const row = body.insertRow();
        const key = record[by];
        const values = [
          key === null ? t("Missing") : typeof key === "boolean" ? t(key ? "Yes" : "No") : key,
          number(record[countKey]),
        ];
        if (total) values.push(number(record[sumKey]));
        values.forEach((value, i) => {
          const cell = row.insertCell();
          cell.dataset.label = labels[i];
          if (i) cell.className = "numeric";
          cell.textContent = value;
        });
      }
    }
    groups.replaceChildren(...(by && selected.length ? [table] : []));
    groups.hidden = !groups.childElementCount;
    apply(selected);
    status.textContent = message;
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      const next = {
        predicate: rules.size ? rootMode.read(rules) : null,
        sort: order.value && (direction.value === "desc" ? "-" : "") + order.value,
        total: measure.value,
        by: groupBy.value,
      };
      evaluate(next);
      committed = next;
      dirty = false;
    } catch {
      status.textContent = t("Could not apply this query. Check the fields and number ranges.");
    }
  };
  status.textContent = across
    ? t("Filters, order and totals use all loaded records.")
    : t("Filters, order and totals use only the records on this page.");
  container.append(form);
  session.refresh = (nextRows, allPages = across) => {
    rows = nextRows;
    across = allPages;
    title.textContent = across ? t("Query all pages") : t("Query this page");
    evaluate(committed);
    if (dirty) pending();
  };
  return (...args) => session.refresh(...args);
}
