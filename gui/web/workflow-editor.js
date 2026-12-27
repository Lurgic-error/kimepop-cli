// Visual, declarative workflow policies. Save through the existing module
// validation and review pipeline. Only explicit saved scenarios persist.
import { el, button, action, input, label, picker, checkbox, panel, modal, icon } from "./ui.js";
import { transitionsFor, workflowFields, workflowRuleFields, scenarioCommands, scenarioActors, scenarioCodes, validDeadlineInstant } from "./domain.mjs";
import { decisionLabels, creatorDecision, recoveryKinds, expiryCandidate } from "./domain.mjs";
import { evaluateRule, evaluateTransition, deadline, extensionEnd, remainingMinutes } from "../../templates/core/utils/workflow-policy.mjs";

// Older local hosts can still save a design before the new asset is available.
const library = await import("./rule-library.mjs").catch(() => null);

const block = (...content) => el("div", { class: "wf-block" }, ...content);
const controls = (...content) => el("div", { class: "wf-controls" }, ...content);
const layout = (...content) => el("div", { class: "wf-layout" }, ...content);
const text = (v) => el("strong", {}, v);
const choices = (values) => Object.fromEntries(values.map((v) => [v, v]));
const optional = (choices, empty = "None") => ({ "": empty, ...choices });
const comparison = {
  eq: "Equals",
  member: "Is one of",
  ne: "Does not equal",
  lt: "Less than",
  lte: "At most",
  gt: "Greater than",
  gte: "At least",
  present: "Is present",
  missing: "Is missing or empty",
  absent: "Field is absent",
  null: "Is explicitly null",
  beforeNow: "Before now",
  afterNow: "After now",
};
const calculations = { count: "Count", sum: "Sum", add: "Add", subtract: "Subtract", multiply: "Multiply" };
const numbers = ["integer", "number", "decimal", "percentage"];
const dates = ["date", "dateOnly", "timestamp"];
const hasValue = (op) => !["present", "missing", "absent", "null", "beforeNow", "afterNow"].includes(op);
const factTitles = {
  "@actor.userId": "Actor ID", "@actor.principalType": "Actor type",
  "@actor.organizationId": "Actor organization ID", "@command.action": "Command name",
};
const factTitle = key => Object.hasOwn(factTitles, key) ? factTitles[key] :
  key.replace(/^@related\.(.+)\.status$/, "Related $1 status").replace(/^@previous\./, "Previous ").replace(/^@input\./, "Input ");
const conditionText = (c) => {
  if (c.not) return "NOT (" + conditionText(c.not) + ")";
  if (c.all || c.any)
    return (c.all || c.any)
      .map((child) => {
        const value = conditionText(child);
        return child.all || child.any ? "(" + value + ")" : value;
      })
      .join(c.all ? " AND " : " OR ");
  const field = c.calc
    ? calculations[c.calc] + "(" + factTitle(c.field) + (c.withField ? ", " + factTitle(c.withField) : "") + ")"
    : factTitle(c.field);
  return (
    field + " " + comparison[c.op].toLowerCase() + (hasValue(c.op) ? " " + (c.compareField ? factTitle(c.compareField) : c.value) : "")
  );
};
function fieldChoices(fields) {
  return Object.fromEntries(fields.map((f) => [f.name, (f.title || f.name) + " · " + f.type + (f.array ? "[]" : "")]));
}
function named(name, choices, selected, change) {
  return label(name, picker(name, choices, selected, change));
}
function scalar(name, value, update, attrs = {}) {
  const node = input(value ?? "", { "aria-label": name, maxlength: 256, ...attrs });
  node.oninput = () => update(node.value);
  return label(name, node);
}
function toggle(name, value, change) {
  return el("div", { class: "domain-checks" }, checkbox(name, value === true, change, true));
}
function more(title, content, expanded = false) {
  const section = el("details", { class: "wf-details" }, el("summary", {}, title, icon("down")), content);
  section.open = expanded;
  return section;
}
function optionalSet(obj, key, value) {
  if (value === false || value === "" || value === undefined) delete obj[key];
  else obj[key] = value;
}
function savedPolicy(ctx) {
  const {selected, design} = ctx;
  return ctx.workspace?.design?.modules.find((m) => m.name === selected.name &&
    (m.service || design.name) === (selected.service || design.name))?.behavior?.workflowPolicy;
}
function version(ctx, current) {
  const base = savedPolicy(ctx)?.version || 0;
  return Math.max(current?.version || 1, base + 1);
}
function writable(ctx, b) {
  const p = (b.workflowPolicy ||= {});
  p.version = version(ctx, p);
  return p;
}
function prune(ctx, b, collection, index) {
  const p = writable(ctx, b);
  p[collection].splice(index, 1);
  if (!p[collection].length) delete p[collection];
  if (!p.guards && !p.rules) {
    if (savedPolicy(ctx))
      throw Error("Review retirement of the last workflow policy in source.");
    delete b.workflowPolicy;
  }
}
function changedVersion(ctx, p, note) {
  const original = savedPolicy(ctx);
  return note(
    "Policy v" +
      p.version +
      (ctx.workspace && original?.version !== p.version
        ? ". Existing records stay on their earlier version and are blocked until an explicit migration."
        : "."),
  );
}

// A compact recursive editor for all/any groups, negation and comparisons.
// Redrawing a row preserves neighbouring drafts and restores keyboard focus.
function conditionEditor(rule, fields, changed) {
  const host = layout();
  const numeric = fields.filter((f) => numbers.includes(f.type) && !f.array);
  function nextField(f = fields[0]) {
    return {
      field: f.name,
      op: f.array ? "present" : "eq",
      ...(f.array ? {} : { value: f.type === "boolean" ? "true" : "" }),
    };
  }
  if (!rule.condition) rule.condition = { all: [nextField()] };
  if (!rule.condition.all && !rule.condition.any) rule.condition = { all: [rule.condition] };
  function render(focus) {
    let index = 0,
      groups = 0;
    const redraw = (name) => {
      changed();
      render(name);
    };
    function group(node, depth, removeGroup) {
      const negated = !!node.not;
      const value = negated ? node.not : node;
      const key = value.all ? "all" : "any";
      const children = value[key];
      const groupIndex = ++groups;
      const match = "Match group " + groupIndex;
      const panel = layout(
        controls(
          named(match, { all: "All conditions (AND)", any: "Any condition (OR)" }, key, (k) => {
            delete value[key];
            value[k] = children;
            redraw(match);
          }),
          toggle("Negate group " + groupIndex, negated, (flag) => {
            if (flag) {
              node.not = { ...value };
              delete node[key];
            } else {
              delete node.not;
              Object.assign(node, value);
            }
            redraw("Negate group " + groupIndex);
          }),
        ),
      );
      if (removeGroup)
        panel.prepend(
          controls(text("Group " + groupIndex), action("Remove group " + groupIndex, "trash", removeGroup)),
        );
      for (const [i, child] of children.entries()) {
        const condition = child.not || child;
        const remove = () => {
          children.splice(i, 1);
          redraw(match);
        };
        if (condition.all || condition.any) {
          panel.append(block(group(child, depth + 1, remove)));
          continue;
        }
        const n = ++index;
        const field = fields.find((f) => f.name === condition.field) || fields[0];
        const current = "Field " + n;
        const test = "Comparison " + n;
        const title = controls(text("Condition " + n), action("Remove condition " + n, "trash", remove));
        const reset = (f) => {
          const target = nextField(f);
          if (child.not) child.not = target;
          else children[i] = target;
          redraw(current);
        };
        const type = condition.calc === "count" ? "integer" : field.type;
        const numericTest = numbers.includes(type);
        const date = dates.includes(type);
        const ops =
          field.array && !condition.calc
            ? ["present", "missing", "absent", "null"]
            : [
                "eq",
                "ne",
                ...(!condition.calc && !condition.compareField && depth < 6 ? ["member"] : []),
                ...(numericTest || date ? ["lt", "lte", "gt", "gte"] : []),
                ...(date ? ["beforeNow", "afterNow"] : []),
                ...(condition.calc ? [] : ["present", "missing", "absent", "null"]),
              ];
        const line = controls(
          named(current, fieldChoices(fields), condition.field, (key) =>
            reset(fields.find((f) => f.name === key)),
          ),
          named(test, Object.fromEntries(ops.map((op) => [op, comparison[op]])), condition.op, (v) => {
            if (v === "member") {
              // Expand to the existing typed OR expression. The same controls
              // then edit, negate and validate each item on both runtimes.
              const member = { any: [
                { ...nextField(field), value: condition.value ?? nextField(field).value },
                nextField(field),
              ] };
              children[i] = child.not ? { not: member } : member;
              redraw("Value " + n);
              return;
            }
            condition.op = v;
            if (!hasValue(v)) {
              delete condition.value;
              delete condition.compareField;
            } else if (!condition.compareField) condition.value ??= type === "boolean" ? "true" : "";
            redraw(test);
          }),
        );
        const row = block(title, line);
        if (hasValue(condition.op)) {
          const other = fields.filter(
            (f) => !f.array && (f.type === type || (numericTest && numbers.includes(f.type))),
          );
          const name = "Compare with " + n;
          const target = named(
            name,
            optional(fieldChoices(other), "Fixed value"),
            condition.compareField || "",
            (v) => {
              if (v) {
                condition.compareField = v;
                delete condition.value;
              } else {
                delete condition.compareField;
                condition.value = type === "boolean" ? "true" : "";
              }
              redraw(name);
            },
          );
          const value = "Value " + n;
          const literal = condition.compareField
            ? null
            : type === "boolean"
              ? named(value, { true: "True", false: "False" }, condition.value, (v) => {
                  condition.value = v;
                  changed();
                })
              : scalar(value, condition.value, (v) => (condition.value = v), {
                  required: "",
                  placeholder:
                    type === "dateOnly"
                      ? "YYYY-MM-DD"
                      : date
                        ? "YYYY-MM-DDTHH:mm:ssZ"
                        : numericTest
                          ? "0"
                          : "Comparison value",
                });
          row.append(controls(target, literal));
        }
        const options = field.array
          ? ["count", ...(numbers.includes(field.type) ? ["sum"] : [])]
          : numbers.includes(field.type)
            ? ["add", "subtract", "multiply"]
            : [];
        const calc = "Calculation " + n;
        row.append(
          controls(
            options.length
              ? named(
                  calc,
                  optional(Object.fromEntries(options.map((k) => [k, calculations[k]])), "Field value"),
                  condition.calc || "",
                  (v) => {
                    optionalSet(condition, "calc", v);
                    delete condition.withField;
                    delete condition.compareField;
                    if (v && !field.array) condition.withField = numeric[0].name;
                    condition.op = v || !field.array ? "eq" : "present";
                    if (hasValue(condition.op)) condition.value = "";
                    else delete condition.value;
                    redraw(calc);
                  },
                )
              : null,
            condition.withField
              ? named(
                  "Operand " + n,
                  fieldChoices(numeric),
                  condition.withField,
                  (v) => (condition.withField = v),
                )
              : null,
            toggle("Negate condition " + n, !!child.not, (v) => {
              children[i] = v ? { not: condition } : condition;
              redraw("Negate condition " + n);
            }),
          ),
        );
        panel.append(row);
      }
      const nextIndex = index + 1;
      const nextGroup = groups + 1;
      panel.append(
        controls(
          button(depth ? "Add to group " + groupIndex : "Add condition", "plus", () => {
            children.push(nextField());
            redraw("Field " + nextIndex);
          }),
          depth < 6
            ? button(depth ? "Add subgroup " + groupIndex : "Add group", "plus", () => {
                children.push({ any: [nextField()] });
                redraw("Match group " + nextGroup);
              })
            : null,
        ),
      );
      return panel;
    }
    host.replaceChildren(group(rule.condition, 0));
    if (focus) {
      const target = [...host.querySelectorAll("[aria-label]")].find((n) => {
        const label = n.getAttribute("aria-label");
        return label === focus || label.startsWith(focus + " · ");
      });
      target?.focus();
    }
  }
  render();
  return host;
}

// A decision table stores exactly the same expression interpreted by both
// services. Each accepted row is a conjunction, the table is their union.
// Unlisted or incomplete combinations have no positive rule to match.
function tableColumns(rule) {
  const cases = rule?.condition?.any;
  const first = cases?.[0]?.all;
  if (!first?.length || first.length > 2 || cases.length > 50) return;
  const columns = first.map((c) => c.field);
  if (new Set(columns).size !== columns.length) return;
  if (
    cases.every(
      (row) =>
        row.all?.length === columns.length &&
        row.all.every(
          (c, i) => c.field === columns[i] && ["eq","lt","lte","gt","gte"].includes(c.op) && !c.calc && typeof c.value === "string",
        ),
    )
  )
    return columns;
}

function caseEditor(rule, fields, changed, note) {
  const host = layout();
  const list = fields.filter((f) => !f.array);
  const names = tableColumns(rule) || [list[0].name];
  const rows = rule.condition?.any?.map((row) =>
    Object.fromEntries(row.all.map((c) => [c.field, { op: c.op, value: c.value }])),
  ) || [{}];
  rule.match ??= "unique";
  rule.outcomes ??= rows.map(() => "allow");
  let removed;
  const field = (name) => list.find((f) => f.name === name);
  function key(c) {
    const type = field(c.field).type;
    if (numbers.includes(type))
      return c.value
        .replace(/^(-?)0+(?=\d)/, "$1")
        .replace(/(\.\d*?)0+$/, "$1")
        .replace(/\.$/, "")
        .replace(/^-0$/, "0");
    if (dates.includes(type) && Number.isFinite(Date.parse(c.value))) return Date.parse(c.value);
    return c.value;
  }
  function update() {
    rule.condition = {
      any: rows.map((row) => ({
        all: names.map((name) => ({ field: name, op: row[name]?.op || "eq", value: row[name]?.value ?? "" })),
      })),
    };
  }
  function commit(focus) {
    changed();
    render();
    if (focus != null) host.querySelectorAll("tbody tr")[focus]?.querySelector("input,button")?.focus();
  }
  function valueControl(row, name, index) {
    const f = field(name),
      title = "Case " + (index + 1) + " · " + name;
    const set = (v) => {
      row[name] = { op: row[name]?.op || "eq", value: v };
      update();
    };
    let values;
    if (f.type === "boolean") values = { true: "True", false: "False" };
    if (f.type === "enum" && f.arg) values = choices(f.arg.split(","));
    if (values) return picker(title, optional(values, "Choose"), row[name]?.value ?? "", set);
    const node = input(row[name]?.value ?? "", {
      "aria-label": title,
      maxlength: 256,
      required: "",
      placeholder: dates.includes(f.type) ? "UTC date" : f.type,
    });
    node.oninput = () => set(node.value);
    if (!numbers.includes(f.type) && !dates.includes(f.type)) return node;
    const operators = Object.fromEntries(["eq", "lt", "lte", "gt", "gte"].map((op) => [op, comparison[op]]));
    const op = picker("Case " + (index + 1) + " " + name + " comparison", operators, row[name]?.op || "eq", (value) => {
      row[name] = { op: value, value: node.value };
      update();
      changed();
    });
    return layout(op, node);
  }
  function render() {
    update();
    const columns = controls(
      named("First field", fieldChoices(list), names[0], (name) => {
        if (names[1] === name) names[1] = names[0];
        names[0] = name;
        commit();
        host.querySelector(".picker")?.focus();
      }),
      list.length > 1
        ? named(
            "Second field",
            optional(fieldChoices(list.filter((f) => f.name !== names[0])), "One field only"),
            names[1] || "",
            (name) => {
              if (name) names[1] = name;
              else names.splice(1);
              commit();
              host.querySelectorAll(".picker")[1]?.focus();
            },
          )
        : null,
    );
    const grid = el(
      "table",
      { class: "wf-cases", "aria-label": "Allowed combinations" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Case"),
          ...names.map((name) => el("th", { scope: "col" }, name)),
          el("th", {scope:"col"}, "Result"),
          ...(rows.length > 1 ? [el("th", { scope: "col" }, "Edit")] : []),
        ),
      ),
      el(
        "tbody",
        {},
        ...rows.map((row, index) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, el("span", {}, "Case "), String(index + 1)),
            ...names.map((name) =>
              el("td", {}, el("span", { "aria-hidden": "true" }, name), valueControl(row, name, index)),
            ),
            el("td", {}, el("span", {"aria-hidden":"true"}, "Result"),
              picker("Result for case " + (index + 1), {allow:"Allow",deny:"Deny"}, rule.outcomes[index],
                value => {rule.outcomes[index] = value; changed();})),
            rows.length > 1
              ? el(
                  "td",
                  {},
                  action("Remove case " + (index + 1), "trash", () => {
                    removed = { row, index, result: rule.outcomes.splice(index, 1)[0] };
                    rows.splice(index, 1);
                    commit(Math.min(index, rows.length - 1));
                  }),
                )
              : null,
          ),
        ),
      ),
    );
    host.replaceChildren(
      columns,
      named("Match policy", {unique:"Unique match", first:"First matching row"}, rule.match,
        value => {rule.match = value; changed();}),
      note("All columns must match. Unlisted values are denied. Unique cases cannot overlap. With first match, each case must still be reachable."),
      grid,
      controls(
        rows.length < 50
          ? button("Add case", "plus", () => {
              rows.push({});
              rule.outcomes.push("allow");
              commit(rows.length - 1);
            })
          : null,
        removed && rows.length < 50
          ? button("Undo removal", "undo", () => {
              const { row, index } = removed;
              rows.splice(index, 0, row);
              rule.outcomes.splice(index, 0, removed.result);
              removed = null;
              commit(index);
            })
          : null,
      ),
    );
  }
  render();
  return {
    host,
    validate() {
      const cases = new Map();
      rule.condition.any.forEach((row, index) => {
        if (row.all.some((c) => !c.value.trim()))
          throw Error("Complete every value in case " + (index + 1) + ".");
        const signature = JSON.stringify(row.all.map((c) => [c.op, key(c)]));
        if (cases.has(signature))
          throw Error(
            "Cases " +
              cases.get(signature) +
              " and " +
              (index + 1) +
              " match the same values. Change one or remove it.",
          );
        cases.set(signature, index + 1);
      });
    },
  };
}

function conditionAdvice(ctx, rule, existing, transition = false) {
  const module = ctx.selected;
  const check = rules => library?.ruleConflicts?.(module, rules, ctx.profile.runtime + ":");
  let report = check([rule]);
  if (!report || report.state === "incomplete") return;
  const peers = module.behavior?.workflowPolicy?.rules?.filter(r => r !== existing && r.onWrite && !r.match) || [];
  let joint = false;
  if ((rule.onWrite || transition) && peers.length && report.state !== "conflict") {
    const combined = check([rule, ...peers]);
    if (combined.state === "conflict" && combined.clauses.some(c => !c.rule) && combined.clauses.some(c => c.rule)) {
      report = combined;
      joint = true;
    }
  }
  if (report.state === "clear") return;
  if (report.state === "limited")
    return { body: "This check covers small groups of direct comparisons. Use Test rule to try specific inputs." };
  const clauses = report.clauses.filter(c => !c.rule);
  const conditions = clauses.map(c => c.condition);
  const other = [...new Set(report.clauses.filter(c => c.rule).map(c => peers[c.rule - 1].id))];
  const title = joint ? (transition ? "These rules cannot pass together" : "These write rules cannot pass together")
    : report.state === "partial" ? report.blocked + " of " + report.total + " combinations cannot match"
    : "These conditions cannot match";
  if (report.cause === "dates")
    return { title, body: "The effective dates do not overlap with " + other.join(", ") + ". Check both date ranges." };
  const labels = conditions.length === 1 ? "Condition " + conditions[0]
    : "Conditions " + conditions.slice(0, -1).join(", ") + " and " + conditions.at(-1);
  const field = factTitle(report.field);
  const subject = report.peer && report.peer !== report.field ? field + " and " + factTitle(report.peer) : field;
  const body = joint ? labels + " on " + subject + (conditions.length === 1 ? " conflicts" : " conflict") +
    " with " + other.join(", ") + ". Check the rules for every write."
    : report.cause === "clock" ? "No date for " + field + " meets " + labels.toLowerCase() + " at the same time."
    : report.cause === "comparison" && report.field === report.peer
      ? labels + " cannot pass when comparing " + field + " with itself."
    : report.cause === "comparison" ? "No values for " + subject + " satisfy " + labels.toLowerCase() + "."
    : report.cause === "bounds" ? labels + " set limits for " + field + " that do not overlap."
    : report.cause === "presence" ? labels + " require incompatible states for " + field + "."
    : labels + " exclude every matching value for " + field + ".";
  return { title, body, focus: conditions.at(-1) };
}

function reviewAdvice(ctx, ui, rule, transition = false) {
  if (!rule || rule.match) return [];
  const advice = conditionAdvice(ctx, rule, rule, transition);
  return advice?.title ? [text(advice.title), ui.note(advice.body)] : [];
}

function ruleInspector(ctx, ui, existing, table = false) {
  const { form, note } = ui;
  const fields = workflowRuleFields(ctx.selected, ctx.profile.runtime + ":", ctx.design);
  const rule = structuredClone(existing || {});
  if (!table && rule.outcomes && !rule.outcomes.includes("deny")) {
    delete rule.match;
    delete rule.outcomes;
  }
  let cases, conditions;
  const feedback = el("div", { class: "wf-results", role: "status", "aria-label": "Condition checks" });
  function describe(review = false) {
    const advice = conditionAdvice(ctx, rule, existing);
    if (!advice) return [];
    const parts = advice.title ? [text(advice.title), note(advice.body)] : [note(advice.body)];
    if (!review && advice.focus) {
      const n = advice.focus;
      parts.push(button("Show condition " + n, null, () => {
        const inputs = [...conditions.querySelectorAll("[aria-label]")];
        for (const id of ["Value " + n, "Comparison " + n]) {
          const target = inputs.find(control => {
            const label = control.getAttribute("aria-label");
            return label === id || label.startsWith(id + " · ");
          });
          if (target) {
            target.focus({ preventScroll: true });
            target.scrollIntoView({ block: "center" });
            return;
          }
        }
      }));
    }
    return parts;
  }
  const update = () => {
    if (table) return;
    const next = describe();
    if (next.map(el => el.textContent).join("") !== feedback.textContent) feedback.replaceChildren(...next);
  };
  form(
    ctx,
    (existing ? "Edit " : "Add ") + (table ? "decision table" : "rule"),
    table ? "Review decision table" : "Review rule",
    (changed) => {
      const edited = () => {
        changed();
        update();
      };
      const editor = table ? (cases = caseEditor(rule, fields, changed, note)).host
        : (conditions = conditionEditor(rule, fields, edited));
      const body = layout(
        scalar("Rule ID", rule.id, (v) => (rule.id = v.trim()), {
          maxlength: 63,
          required: "",
          placeholder: "eligible",
          ...(existing ? { readonly: "" } : {}),
        }),
        toggle("Validate every write", rule.onWrite, (v) => {
          optionalSet(rule, "onWrite", v);
          update();
        }),
        note("Use a rule on transitions, or enforce it whenever the record is saved."),
        ...(fields.some(f => f.name.startsWith("@related.")) ? [
          note("Related status uses the saved record at the time of the command. The caller must have access to that record."),
        ] : []),
        note("Input uses the command values. Previous uses the saved record before this write. The service supplies the actor and command name."),
        editor,
        table ? null : feedback,
        more(
          "Effective dates",
          layout(
            note("Both dates are inclusive in UTC. Outside these dates the rule does not pass."),
            controls(
              ...[
                ["start", "Effective from"],
                ["end", "Effective until"],
              ].map(([key, name]) =>
                scalar(name, rule[key], (v) => optionalSet(rule, key, v.trim()), {
                  maxlength: 10,
                  placeholder: "YYYY-MM-DD",
                }),
              ),
            ),
          ),
          !!(rule.start || rule.end),
        ),
      );
      if (!table) {
        body.addEventListener("input", update);
        update();
      }
      return [body];
    },
    (_next, b) => {
      cases?.validate();
      const policy = writable(ctx, b);
      const rules = (policy.rules ||= []);
      if (existing) rules[rules.findIndex((r) => r.id === existing.id)] = rule;
      else rules.push(rule);
      return [
        text(rule.id),
        ...(!table ? describe(true) : []),
        ...(rule.match ? [note((rule.match === "first" ? "First match" : "Unique match") + " · Default deny"),
          ...rule.condition.any.map((c,i) => note(conditionText(c) + " → " + rule.outcomes[i]))]
          : [note(conditionText(rule.condition))]),
        note(rule.onWrite ? "Applies to every write." : "Available to transition guards."),
        changedVersion(ctx, policy, note),
      ];
    },
    { wide: true, review: table ? "Save decision table" : "Save rule" },
  );
}

const pair = (g) => g.from + " → " + g.to;
function guardSummary(g) {
  const parts = [
    g.decision && decisionLabels[g.decision],
    g.auditEvent && "Audit event " + g.auditEvent,
    creatorDecision(g.decision) && "Creator only",
    g.rule && "Rule " + g.rule,
    g.extraPermission && "Require " + g.extraPermission + " unless " + g.unlessRule + " passes",
    g.permission && "Permission " + g.permission,
    g.role && "Role " + g.role,
    g.independent && "Independent reviewer",
    g.reason && (g.decision ? "Case reference" : "Decision reason"),
    g.guidance && "Guidance · " + g.guidance,
    g.required?.length && "Required fields " + g.required.join(", "),
    g.evidence && "Evidence reference " + g.evidence,
    g.signature && "Approval reference " + g.signature,
    g.reviewers?.length &&
      (g.parallel ? "Parallel" : "Sequential") +
        " approval · " +
        g.reviewers.map((r) => r.permission + " × " + r.count).join(", "),
    g.claimMinutes && "Assignment window · " + g.claimMinutes + " min from request",
    g.delegateMinutes && "Delegation · up to " + g.delegateMinutes + " min with coordinator approval",
    g.afterMinutes && "Wait " + g.afterMinutes + " min",
    g.withinMinutes && "Deadline " + g.withinMinutes + " min",
    g.escalation && "Escalation " + g.escalation,
    g.escalationMinutes && "Extension " + g.escalationMinutes + " min",
  ];
  return parts.filter(Boolean).join(" · ");
}
// One edit creates the complete path, including the exact return edge.
// The three guards retain their own independent rule and timing controls.
function addRecovery(ctx, ui, states) {
  const { note, form } = ui;
  const module = ctx.selected;
  const namespace = module.name.split("/").at(-1);
  const next = { start: states[0], done: "", failed: "",
    perform: namespace + ":perform", reportFailure: namespace + ":reportFailure", compensate: namespace + ":compensate" };
  const prop = (name, key, placeholder) => scalar(name, next[key], raw => { next[key] = raw.trim(); },
    { required: "", maxlength: key === "done" || key === "failed" ? 63 : 127, placeholder });
  form(ctx, "Add local recovery", "Review recovery", changed => [
    layout(
      note("If a completed step fails, a second person reports it. A third can restore only the local status. Each step needs a case reference and live sign-in."),
      named("Starting status", choices(states), next.start, value => { next.start = value; changed(); }),
      controls(prop("Completed step status", "done", "reserved"), prop("Failure status", "failed", "failed")),
      note("Enter existing or new status names. Use a separate failure status with no other exits."),
      text("Three independent permissions"),
      prop("Perform permission", "perform"),
      prop("Report permission", "reportFailure"),
      prop("Compensation permission", "compensate"),
      note("Assign each permission in IAM after generation. Nobody gains access by saving this path."),
    ),
  ], (draft, behavior) => {
    const { start, done, failed } = next;
    if (new Set([start, done, failed]).size !== 3)
      throw Error("Choose three different statuses for local recovery.");
    for (const status of [done, failed])
      if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(status) || status in Object.prototype ||
          status === "prototype" || status === "archived")
        throw Error("Choose a non-archive status starting with a letter. Use letters, numbers or underscores.");
    const edges = behavior.transitions = structuredClone(transitionsFor(draft));
    const added = [done, failed].filter(name => !draft.statuses.includes(name));
    draft.statuses.push(...added);
    const p = writable(ctx, behavior);
    const guards = p.guards ||= [];
    const path = [start, done, failed, start];
    const recovery = recoveryKinds.map((decision, index) => {
      const from = path[index], to = path[index + 1];
      if (guards.some(g => g.from === from && g.to === to))
        throw Error("A guard already protects " + from + " → " + to + ". Choose a separate path.");
      const out = edges[from] ||= [];
      if (!out.includes(to)) out.push(to);
      return { from, to, decision, permission: next[decision], independent: true, reason: true };
    });
    guards.push(...recovery);
    return [
      text("3 protected transitions in " + module.name),
      ...(added.length ? [note("New statuses · " + added.join(", "))] : []),
      ...recovery.map(g => note(decisionLabels[g.decision] + " · " + pair(g) + " · " + g.permission)),
      note("Reviewers must be different people. Compensation restores only the local status. Configured status events still run. Check external transactions separately."),
      note("Use Configure transition to add a normal completion path from " + done + " if needed."),
      changedVersion(ctx, p, note),
    ];
  }, { wide: true, review: "Save recovery" });
}

function recoveryControl(ctx, ui, states, guards) {
  const path = guards.filter(g => recoveryKinds.includes(g.decision));
  if (!path.length) return states.length ?
    button("Add recovery", "plus", () => addRecovery(ctx, ui, states)) : null;
  return button("Remove recovery", "trash", () => ui.remove(ctx, "recovery",
    "Remove 3 transitions from " + ctx.selected.name + " and their checks. " +
    path.map(pair).join(", ") + ". Statuses and records stay in place. Complete open work before applying.",
    b => {
      for (const g of path) b.transitions[g.from] = b.transitions[g.from].filter(to => to !== g.to);
      for (let i = guards.length - 1; i >= 0; i--)
        if (recoveryKinds.includes(guards[i].decision)) prune(ctx, b, "guards", i);
    }));
}

function guardInspector(ctx, ui, from, to) {
  const { form, note } = ui;
  const m = ctx.selected;
  const edges = transitionsFor(m);
  const policy = m.behavior?.workflowPolicy;
  const prev = policy?.guards?.find((g) => g.from === from && g.to === to);
  const guard = structuredClone(prev || { from, to });
  let windowDraft = String(guard.claimMinutes ?? 30);
  let delegationDraft = String(guard.delegateMinutes ?? Math.min(10, guard.claimMinutes || 30));
  let delegate = guard.delegateMinutes !== undefined;
  const source = layout(),
    reviewers = layout();
  const states = m.statuses.filter((s) => s !== "archived");
  const fields = workflowFields(m);
  const references = fields.filter((f) => !f.array && ["string", "uuid"].includes(f.type));
  const rules = choices((policy?.rules || []).map((r) => r.id));
  function updateSource() {
    const targets = states.filter((s) => s !== guard.from);
    if (!targets.includes(guard.to)) guard.to = targets[0];
    const destination = named("Destination", choices(targets), guard.to, (v) => {
      guard.to = v;
      updateSource();
      source.querySelectorAll("button")[1]?.focus();
    });
    const start = named("Source", choices(states), guard.from, (v) => {
      guard.from = v;
      updateSource();
      source.querySelector("button")?.focus();
    });
    if (prev) start.querySelector("button").disabled = destination.querySelector("button").disabled = true;
    source.replaceChildren(
      controls(start, destination),
      note(
        edges[guard.from].includes(guard.to)
          ? "This path is already allowed. Add checks before a record can move."
          : "Applying this change will add the path to the workflow.",
      ),
    );
  }
  function assignmentOptions(groups) {
    const host = layout();
    const details = layout(
      scalar("Assignment window in minutes", windowDraft, value => {
        windowDraft = value;
        guard.claimMinutes = /^\d+$/.test(value.trim()) ? Number(value) : 0;
      }, { inputmode: "numeric", maxlength: 4, required: "" }),
      note("Choose 1–1440 minutes from the request. A separate coordinator with workflow:assign can assign or transfer the next vote. The reviewer still needs their group permission."),
      note("Enable account policy in IAM and use live sessions for assignments and votes. Static tokens and external OIDC profiles cannot authorize this step."),
    );
    const delegation = layout(
      scalar("Delegation window in minutes", delegationDraft, value => {
        delegationDraft = value;
        guard.delegateMinutes = /^\d+$/.test(value.trim()) ? Number(value) : 0;
      }, { inputmode: "numeric", maxlength: 4, required: "" }),
      note("The assigned reviewer can offer one vote to a qualified applicant in Records → Task inbox. A separate coordinator must approve it. No permissions transfer."),
      note("Choose up to the assignment window. The clock starts at the offer and ends sooner if a request, assignment or transition expires."),
    );
    const applyDelegation = () => {
      if (delegate && guard.claimMinutes !== undefined)
        guard.delegateMinutes = /^\d+$/.test(delegationDraft.trim()) ? Number(delegationDraft) : 0;
      else delete guard.delegateMinutes;
    };
    const offer = toggle("Allow temporary delegation", delegate, enabled => {
      delegate = enabled;
      applyDelegation();
      refresh();
      (enabled ? delegation : offer).querySelector("input")?.focus();
    });
    function refresh() {
      host.replaceChildren(...[
        !guard.parallel && assigned,
        guard.claimMinutes !== undefined && details,
        guard.claimMinutes !== undefined && offer,
        guard.delegateMinutes !== undefined && delegation,
        groups.length > 1 && guard.claimMinutes === undefined && parallel,
        groups.length > 1 && note("Assignment requires groups to review in order."),
      ].filter(Boolean));
    }
    const assigned = toggle("Require an assigned reviewer", guard.claimMinutes !== undefined, enabled => {
      if (enabled) guard.claimMinutes = /^\d+$/.test(windowDraft.trim()) ? Number(windowDraft) : 0;
      else delete guard.claimMinutes;
      applyDelegation();
      refresh();
      (enabled ? details : assigned).querySelector("input")?.focus();
    });
    const parallel = toggle("Allow groups to review in parallel", guard.parallel, enabled => {
      optionalSet(guard, "parallel", enabled);
      refresh();
      parallel.querySelector("input")?.focus();
    });
    refresh();
    return host;
  }
  function reviewList(changed) {
    const groups = guard.reviewers || [];
    reviewers.replaceChildren(
      note(
        "Each person can vote once and must be independent of the creator and editor. Each group needs its own explicit permission.",
      ),
      ...groups.map((g, index) =>
        block(
          controls(
            text("Reviewer group " + (index + 1)),
            action("Remove reviewer group " + (index + 1), "trash", () => {
              groups.splice(index, 1);
              changed();
              if (!groups.length) {
                delete guard.reviewers;
                delete guard.claimMinutes;
                delete guard.delegateMinutes;
                delegate = false;
              }
              if (groups.length < 2) delete guard.parallel;
              reviewList(changed);
              reviewers.lastElementChild?.focus();
            }),
          ),
          controls(
            scalar("Reviewer permission " + (index + 1), g.permission, (v) => (g.permission = v.trim()), {
              required: "",
              maxlength: 128,
              placeholder: "reviews:legal",
            }),
            scalar("Approvals needed " + (index + 1), g.count, (v) => (g.count = Number(v)), {
              required: "",
              inputmode: "numeric",
              maxlength: 3,
            }),
          ),
        ),
      ),
      groups.length ? assignmentOptions(groups) : null,
      button("Add reviewer group", "plus", () => {
        (guard.reviewers ||= []).push({ permission: "", count: 1 });
        changed();
        reviewList(changed);
        reviewers
          .querySelectorAll(".wf-block")
          .item(guard.reviewers.length - 1)
          ?.querySelector("input")
          ?.focus();
      }),
    );
  }
  function update(key, value) {
    optionalSet(guard, key, value);
  }
  function prop(key, name, placeholder, attrs = {}) {
    return scalar(name, guard[key], (v) => update(key, v.trim()), { maxlength: 128, placeholder, ...attrs });
  }
  function minutes(key, name) {
    return scalar(name, guard[key], (v) => update(key, v.trim() ? Number(v) : ""), {
      inputmode: "numeric",
      maxlength: 6,
      placeholder: "Minutes",
    });
  }
  function decisionOptions(changed) {
    const details = layout();
    let standard = { independent: guard.independent, reason: guard.reason };
    const standardChecks = layout(
      toggle("Require an independent reviewer", guard.independent, v => update("independent", v)),
      toggle("Require a decision reason", guard.reason, v => update("reason", v)),
      note("Independent decisions need a verified human identity or an explicit workflow:human grant. A wildcard never supplies either claim."),
    );
    const copy = el("textarea", { rows: 3, maxlength: 180, placeholder: "What should the person do next?" });
    copy.value = guard.guidance || "";
    copy.oninput = () => update("guidance", copy.value.trim());
    const guidance = label("Public guidance", copy);
    const eventName = input(guard.auditEvent || "", { maxlength: 63, placeholder: "claims.submitted" });
    eventName.oninput = () => update("auditEvent", eventName.value.trim());
    const eventControl = label("Audit event", eventName);
    const recovery = recoveryKinds.includes(guard.decision);
    const options = Object.fromEntries(Object.entries(decisionLabels).filter(([key]) => !recoveryKinds.includes(key)));
    const kind = recovery ? text(decisionLabels[guard.decision]) :
      named("Decision type", optional(options, "Standard transition"), guard.decision || "", value => {
      if (!guard.decision) standard = { independent: guard.independent, reason: guard.reason };
      update("decision", value);
      update("reason", value ? true : standard.reason);
      update("independent", value ? !creatorDecision(value) : standard.independent);
      update("guidance", value ? copy.value.trim() : "");
      update("auditEvent", value ? eventName.value.trim() : "");
      show();
      changed();
    });
    function show() {
      if (!guard.decision) return details.replaceChildren(standardChecks);
      const guide = {
        reject: "An independent reviewer returns the record. Add a Resubmit path in reverse to accept corrections.",
        resubmit: "Only the creator can return this record to its previous status after rejection or withdrawal.",
        withdraw: "Only the creator can withdraw the record. Add a Resubmit path in reverse to allow a return.",
        cancel: "An independent reviewer cancels the record. Add a Reopen path if it can return to the workflow.",
        reopen: "An independent reviewer must have a completed decision to reopen. Archived records need a separate restore first.",
        perform: "Save the step receipt so a separate reviewer can report a later failure.",
        reportFailure: "Report a confirmed failure against the same completed step. An uncertain reply needs a status check first.",
        compensate: "Restore only the local status. The person who performed the step and the person who reported failure cannot do this.",
        record: "An independent reviewer records the decision. Choose a unique audit event for this transition.",
      };
      eventName.required = guard.decision === "record";
      details.replaceChildren(
        note(guide[guard.decision]),
        note("Requires live IAM, an exact business permission, a case reference and the current record version. Enable account policy and sign in before using Task inbox."),
        eventControl,
        note((guard.decision === "record" ? "Required. " : "Optional. ") +
          "Use two lowercase words separated by a dot. This public label helps history readers filter status changes. It sends no notification."),
        ...(ctx.profile.runtime === "go" && !m.behavior?.auditTrail ?
          [note("To read these events in the console, enable record history under Endpoints and assign audit access.")] : []),
        guidance, note("One public line, up to 180 characters. Leave out customer details and secrets."),
      );
    }
    show();
    return [kind, details];
  }
  const wanted = new Set(guard.required);
  function requirement(name, v) {
    if (v) wanted.add(name);
    else wanted.delete(name);
    update("required", wanted.size ? [...wanted] : "");
  }
  form(
    ctx,
    prev ? "Edit transition guard" : "Configure transition",
    "Review transition",
    (changed) => {
      updateSource();
      reviewList(changed);
      const [decisionType, decisionChecks] = decisionOptions(changed);
      return [
        layout(
          source,
          decisionType,
          named("Business rule", optional(rules), guard.rule || "", (v) => update("rule", v)),
          !Object.keys(rules).length ? note("Create a rule in Business rules to use it on this path.") : null,
          controls(
            prop("permission", "Required permission", "claims:review"),
            prop("role", "Authorized role", "finance", { maxlength: 63 }),
          ),
          note(
            "A role requires its exact role grant, such as role:finance. These checks are additional to the endpoint permission.",
          ),
          more("Conditional permission",layout(
            note("If the standard rule fails, the reviewer also needs this exact permission. All other checks still apply."),
            controls(
              named("Standard rule",optional(choices((policy?.rules||[]).filter(r=>!r.onWrite).map(r=>r.id))),
                guard.unlessRule||"",v=>update("unlessRule",v)),
              prop("extraPermission","Additional permission","claims:large"),
            ),
            note("Use a separate rule and a business permission. Assign it in IAM after generation."),
          ),!!(guard.unlessRule||guard.extraPermission)),
          decisionChecks,
          more(
            "Required fields and references",
            layout(
              note("References must already be present on the record. This checks completeness only."),
              references.length
                ? controls(
                    named(
                      "Evidence reference",
                      optional(fieldChoices(references)),
                      guard.evidence || "",
                      (v) => update("evidence", v),
                    ),
                    named(
                      "Approval reference",
                      optional(fieldChoices(references)),
                      guard.signature || "",
                      (v) => update("signature", v),
                    ),
                  )
                : null,
              fields.length
                ? el(
                    "div",
                    { class: "domain-checks" },
                    ...fields.map((f) =>
                      checkbox(f.name, wanted.has(f.name), (v) => requirement(f.name, v), true),
                    ),
                  )
                : note("Add a public field to require it on a transition."),
            ),
            !!(wanted.size || guard.evidence || guard.signature),
          ),
          recoveryKinds.includes(guard.decision) ? null : more("Reviewers and approvals", reviewers, !!guard.reviewers),
          more(
            "Timing and escalation",
            layout(
              note(
                "Count UTC minutes after entering the status. Working days and holidays are set in the policy.",
              ),
              controls(minutes("afterMinutes", "Minimum wait"), minutes("withinMinutes", "Deadline")),
              controls(prop("escalation", "Late review permission", "reviews:escalate"),
                minutes("escalationMinutes", "Extension limit")),
              note("Without a late review permission, the path closes at the deadline. With one, choose 1 to 10,080 extra minutes or leave the limit blank for no end date."),
              note("Closed days pause the clock. The extension keeps the original alert and assignment times."),
            ),
            !!(guard.afterMinutes || guard.withinMinutes || guard.escalation || guard.escalationMinutes),
          ),
        ),
      ];
    },
    (_next, b) => {
      const { from, to } = guard;
      const addPath = !edges[from].includes(to);
      if (addPath || guard.decision && !b.transitions)
        b.transitions = addPath ? { ...edges, [from]: [...edges[from], to] } : { ...edges };
      const summary = guardSummary(guard);
      if (Object.keys(guard).length === 2) {
        if (!addPath) throw Error("This path already exists. Add at least one requirement.");
        return [
          text(pair(guard)),
          note("Add 1 transition without extra checks. Endpoint permissions still apply."),
        ];
      }
      const policy = writable(ctx, b);
      const guards = (policy.guards ||= []);
      if (prev) guards[guards.findIndex((g) => g.from === from && g.to === to)] = guard;
      else guards.push(guard);
      return [
        text(pair(guard)),
        note(
          addPath
            ? "Add 1 transition and enforce these requirements."
            : "Apply the following checks to this transition.",
        ),
        note(summary),
        ...reviewAdvice(ctx, ui, m.behavior?.workflowPolicy?.rules?.find(r => r.id === guard.rule), true),
        changedVersion(ctx, policy, note),
      ];
    },
    { wide: true, review: "Apply transition" },
  );
}

function policySettings(ctx, ui) {
  const { form, note } = ui;
  const p = ctx.selected.behavior.workflowPolicy;
  const revision = input(String(version(ctx, p)), { inputmode: "numeric", required: "", maxlength: 10 });
  const earlier = input(p.migrateFrom ?? "", {
    inputmode: "numeric",
    maxlength: 10,
    placeholder: "Keep blocked",
  });
  const states = ctx.selected.statuses.filter(s => s !== "archived");
  const finals = new Set(p.finalStatuses || []);
  const days = new Set(p.calendar?.weekdays || [1, 2, 3, 4, 5, 6, 7]);
  const holidays = el(
    "textarea",
    { rows: 3, maxlength: 4096, placeholder: "2026-12-25", spellcheck: "false" },
    (p.calendar?.holidays || []).join("\n"),
  );
  form(
    ctx,
    "Workflow policy",
    "Review policy",
    () => [
      layout(
        controls(label("Policy version", revision), label("Migrate from version", earlier)),
        note(
          "Leave the prior version blank to block migration. Enter 0 for records that have no policy yet.",
        ),
        note(
          "To migrate one record, an independent human with workflow:migrate must submit its current status and a reason. Pending reviews cannot migrate.",
        ),
        ...(states.length ? [more("Final statuses",
          layout(
            note("Choose where a case can finish. Every status must be reachable and have a path to a final status. A correction can loop back if it also has an exit."),
            note("Leave all unchecked for an open workflow. Clear this selection before changing the graph in stages."),
            el("div", { class: "domain-checks" }, ...states.map(s =>
              checkbox("Final status " + s, finals.has(s), value => value ? finals.add(s) : finals.delete(s), true))),
          ), finals.size > 0)] : []),
        text("Working days in UTC"),
        el(
          "div",
          { class: "domain-checks" },
          ...["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) =>
            checkbox(label, days.has(i + 1), (v) => (v ? days.add(i + 1) : days.delete(i + 1)), true),
          ),
        ),
        label("Holidays · one YYYY-MM-DD date per line", holidays),
      ),
    ],
    (_next, b) => {
      const policy = b.workflowPolicy;
      if (!/^[1-9]\d*$/.test(revision.value) || Number(revision.value) < version(ctx, p))
        throw Error("Set a version of at least " + version(ctx, p) + ".");
      if (earlier.value && !/^(0|[1-9]\d*)$/.test(earlier.value))
        throw Error("Enter a previous version or 0.");
      policy.version = Number(revision.value);
      if (finals.size) policy.finalStatuses = states.filter(s => finals.has(s));
      else delete policy.finalStatuses;
      optionalSet(policy, "migrateFrom", earlier.value === "" ? "" : Number(earlier.value));
      const closed = holidays.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (days.size === 7 && !closed.length) delete policy.calendar;
      else policy.calendar = { weekdays: [...days].sort(), ...(closed.length ? { holidays: closed } : {}) };
      return [
        text("Policy v" + policy.version),
        note(policy.finalStatuses ? "Final statuses · " + policy.finalStatuses.join(", ") : "Open workflow"),
        note(days.size + " working days per week · " + closed.length + " holiday dates."),
        note(
          policy.migrateFrom === undefined
            ? "Existing versions stay blocked."
            : "Allow explicit migration from version " + policy.migrateFrom + ". No records will change now.",
        ),
      ];
    },
    { wide: true, review: "Save policy" },
  );
}

function usedFields(c, names) {
  if (c.not) return usedFields(c.not, names);
  if (c.all || c.any) return (c.all || c.any).forEach((child) => usedFields(child, names));
  for (const key of ["field", "compareField", "withField"]) if (c[key]) names.add(c[key]);
}
function simulator(ctx, ui, g, rule) {
  const { note, tag } = ui;
  const m = ctx.selected;
  const policy = m.behavior.workflowPolicy;
  const selected = rule ? [rule] : policy.rules?.filter((r) => r.onWrite || r.id === g.rule || r.id === g.unlessRule) || [];
  const needed = new Set([...(g?.required || []), g?.evidence, g?.signature].filter(Boolean));
  for (const r of selected) usedFields(r.condition, needed);
  const fields = workflowRuleFields(m).filter((f) => needed.has(f.name));
  const types = Object.fromEntries(fields.map((f) => [f.name, f.type]));
  const inputs = Object.create(null);
  const nullable = new Set();
  const nulls = new Set();
  function inspectPresence(c) {
    if (c.not) return inspectPresence(c.not);
    if (c.all || c.any) return (c.all || c.any).forEach(inspectPresence);
    if (["null", "absent", "missing", "present"].includes(c.op)) nullable.add(c.field);
  }
  for (const r of selected) inspectPresence(r.condition);
  const samples = fields.map((f) => {
    const sample = (inputs[f.name] = input("", {
      maxlength: 256,
      "aria-label": "Sample " + (f.title || f.name),
      placeholder: f.array
        ? "Comma-separated values"
        : f.type === "dateOnly"
          ? "YYYY-MM-DD"
          : f.type === "boolean"
            ? "true or false"
            : dates.includes(f.type)
              ? "UTC timestamp"
              : f.type,
    }));
    const name = f.title || f.name;
    const field = label("Sample " + name, sample);
    if (!nullable.has(f.name)) return field;
    return layout(field, toggle("Use null for " + name, false, checked => {
      sample.disabled = checked;
      if (checked) nulls.add(f.name);
      else nulls.delete(f.name);
      sample.dispatchEvent(new Event("input", { bubbles:true }));
    }));
  });
  const now = new Date().toISOString();
  const at = input(now, { maxlength: 24 });
  const entered = input(now, { maxlength: 24 });
  const reason = input("", { maxlength: 256, placeholder: "Sample explanation" });
  const grants = input(
    [g?.permission, g?.role && "role:" + g.role, ...(g?.reviewers || []).map((r) => r.permission)]
      .filter(Boolean)
      .join(", "),
    { maxlength: 1024 },
  );
  let creator = creatorDecision(g?.decision),
    human = true;
  const needsPrior = ["resubmit", "reopen", "reportFailure", "compensate"].includes(g?.decision);
  let prior = needsPrior;
  function exampleReceipt() {
    if (!prior) return undefined;
    const sample = { id: "sample-only", from: g.to, status: g.from, decidedBy: "different-reviewer" };
    if (recoveryKinds.includes(g.decision)) {
      const operation = policy.guards.find(edge => edge.decision === "perform");
      const failed = g.decision === "compensate";
      return { ...sample, decision: failed ? "reportFailure" : "perform", policyVersion: policy.version,
        from: failed ? operation.to : operation.from, reference: "Example.1",
        ...(failed && { previousId: "step", operation: { id: "step", from: operation.from, by: "operator", reference: "Example.2" } }) };
    }
    return { ...sample, decision: g.decision === "resubmit" ? "reject" : "cancel" };
  }
  const result = el("div", { class: "wf-results", tabindex: -1, role: "status" });
  const run = el("button", { type: "submit", class: "primary" }, "Run simulation");
  // Votes belong to this fictional record in this dialog only. A different
  // reviewer may have other grants, but cannot change the reviewed facts.
  const total = g?.reviewers?.reduce((n, r) => n + r.count, 0) || 0;
  let pending,
    lastVote,
    reviewer = 1,
    complete = false;
  const votes = el("strong", { "aria-live": "polite" });
  const advance = button("Next reviewer", "arrow", () => {
    reviewer++;
    reason.value = "";
    updateVotes();
    result.replaceChildren();
    (g.reason ? reason : grants).focus();
  });
  const reset = button("Reset sample votes", "undo", () => {
    clearVotes();
    result.replaceChildren();
    run.focus();
  });
  let step = g?.claimMinutes ? "request" : "vote";
  const holder = () => step === "delegate" || step === "reclaim";
  const actor = () => holder() && pending?.claims?.assignment?.actor || "reviewer-" + reviewer;
  const coordinator = () => !holder() && !["request", "vote"].includes(step);
  const routingGrants = input([g?.permission, g?.role && "role:" + g.role, "workflow:assign"]
    .filter(Boolean).join(", "), { maxlength: 1024 });
  const reference = input("", { maxlength: 80, placeholder: "Case.37", autocomplete: "off" });
  const routing = layout();
  const chosenGrants = () => coordinator() ? routingGrants : grants;
  const routingStep = g?.claimMinutes ? named("Routing step", {
    request: "Request assignment", assign: "Assign reviewer", reassign: "Reassign reviewer",
    ...(g.delegateMinutes && { delegate: "Delegate vote", approveDelegation: "Approve delegation",
      reclaim: "Reclaim vote", revokeDelegation: "Revoke delegation" }),
    decline: "Decline request", release: "Release assignment", vote: "Record vote",
  }, step, value => {
    step = value;
    showStep();
    updateVotes();
    result.replaceChildren();
  }) : null;
  function showStep() {
    routing.replaceChildren(...[
      label("Explicit grants · comma separated", chosenGrants()),
      step !== "vote" || g?.decision ? label("Sample case reference", reference) : g?.reason && label("Decision reason", reason),
    ].filter(Boolean));
  }
  if (g) showStep();
  function updateVotes() {
    const count = complete ? total : pending?.votes.length || 0;
    votes.textContent =
      (complete ? "Review complete" : coordinator() ? "Sample coordinator" :
        holder() ? "Sample holder · " + actor() : "Sample reviewer " + reviewer) +
      " · " +
      count +
      " of " +
      total +
      " votes";
    const claims = pending?.claims;
    if (claims?.request) votes.textContent += " · Request " + claims.request.reference;
    if (claims?.assignment) votes.textContent += " · Assigned to " + claims.assignment.actor;
    if (claims?.delegation) votes.textContent += (claims.delegation.approved ? " · Delegated to " : " · Awaiting approval for ") +
      claims.delegation.actor + " until " + claims.delegation.until;
    advance.disabled = complete || holder() || (!pending?.votes.some((v) => v.actor === actor()) &&
      claims?.assignment?.actor !== actor());
    reset.disabled = !pending && !complete;
    run.disabled = complete;
  }
  function clearVotes() {
    pending = undefined;
    lastVote = undefined;
    complete = false;
    reviewer = 1;
    updateVotes();
  }
  if (total) updateVotes();
  const form = el(
    "form",
    {},
    el(
      "div",
      { class: "body" },
      layout(
        note(
          "Simulation only. Run policy checks on fictional values. The endpoint, identity provider and database are never called.",
        ),
        g ? text(pair(g)) : text(rule.id),
        note(g ? guardSummary(g) : conditionText(rule.condition)),
        ...(rule ? [
          note("Policy v" + policy.version + " · " + (rule.onWrite ? "Every write" : "Transition guard")),
          ...policy.guards?.filter(guard => guard.rule === rule.id || guard.unlessRule === rule.id).map(guard => note(pair(guard))) || [],
          ...fields.map(f => note((f.title || f.name) + " · " + f.type + (f.array ? "[]" : ""))),
        ] : []),
        nullable.size ? note("Leave a sample blank to omit it. Select Use null to send an explicit null in this simulation.") : null,
        samples.length ? controls(...samples) : null,
        g
          ? layout(
              routingStep,
              routing,
              needsPrior ? toggle(g.decision === "resubmit" ? "Previously returned from " + g.to :
                "Completed decision on this record", prior, v => (prior = v)) : null,
              toggle("Actor is the creator", creator, (v) => (creator = v)),
              toggle("Verified human reviewer", human, (v) => (human = v)),
              total
                ? block(
                    votes,
                    note(
                      "Change grants for each reviewer as needed. Editing the sample record or its entry time resets the votes.",
                    ),
                    controls(advance, reset),
                  )
                : null,
            )
          : null,
        more(
          "Simulation clock",
          layout(label("Decision time · UTC", at), g ? label("Entered status · UTC", entered) : null),
        ),
        result,
      ),
    ),
  );
  const dialog = modal(g ? "Simulate transition" : "Test rule", form);
  dialog.classList.add("domain-form", "domain-drawer", "wf-simulator");
  form.append(
    el(
      "footer",
      {},
      button("Close simulation", null, () => dialog.close()),
      run,
    ),
  );
  form.oninput = (event) => {
    result.replaceChildren();
    if (
      total &&
      (pending || complete) &&
      (event.target === entered || Object.values(inputs).includes(event.target))
    ) {
      clearVotes();
      result.append(text("The sample record changed. Start a new review."));
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (complete) return;
    try {
      const instant = (v) => {
        if (
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(v) ||
          !Number.isFinite(Date.parse(v)) ||
          new Date(v).toISOString().slice(0, 19) !== v.slice(0, 19)
        )
          throw Error("Use a valid UTC timestamp, such as 2026-10-08T10:30:00Z.");
        return new Date(v).toISOString();
      };
      const when = instant(at.value),
        start = instant(entered.value);
      if (g && start > when) throw Error("Decision time must follow entry into the status.");
      if (lastVote && when < lastVote)
        throw Error(
          "Decision time cannot precede the previous vote. Reset sample votes to test an earlier time.",
        );
      const record = {};
      for (const f of fields) {
        if (nulls.has(f.name)) {
          record[f.name] = null;
          continue;
        }
        const raw = inputs[f.name].value;
        if (!raw.trim()) continue;
        const value = (v) => {
          if (f.type === "boolean") {
            if (!["true", "false"].includes(v)) throw Error("Enter true or false for " + f.name + ".");
            return v === "true";
          }
          if (
            (numbers.includes(f.type) && !/^-?\d+(\.\d+)?$/.test(v)) ||
            (f.type === "integer" && !Number.isSafeInteger(Number(v)))
          )
            throw Error("Use a valid " + f.type + " value for " + f.name + ".");
          if (
            f.type === "dateOnly" &&
            (!/^\d{4}-\d\d-\d\d$/.test(v) ||
              !Number.isFinite(Date.parse(v)) ||
              new Date(v).toISOString().slice(0, 10) !== v)
          )
            throw Error("Use YYYY-MM-DD for " + f.name + ".");
          if (["date", "timestamp"].includes(f.type)) return instant(v);
          return v;
        };
        record[f.name] = f.array ? raw.split(",").map((v) => value(v.trim())) : value(raw);
      }
      const decision = rule
        ? evaluateRule(rule, types, record, when)
        : evaluateTransition(policy, types, {
            from: g.from,
            to: g.to,
            record,
            grants: chosenGrants().value.split(",").map((s) => s.trim()),
            reason: step === "vote" && !g.decision ? reason.value.trim() : reference.value.trim(),
            receipt: exampleReceipt(),
            reviewAction: step === "vote" ? undefined : step,
            actor: creator ? "maker" : coordinator() ? "coordinator" : actor(),
            pending,
            maker: "maker",
            editor: "maker",
            human,
            now: when,
            enteredAt: start,
          });
      if (total && decision.allowed) {
        pending = decision.pending;
        complete = !pending;
        lastVote = when;
        updateVotes();
      }
      result.replaceChildren(
        ...[
          text(decision.message),
          g?.afterMinutes
            ? note("Earliest decision · " + deadline(start, g.afterMinutes, policy.calendar))
            : null,
          g?.withinMinutes ? note("Deadline · " + deadline(start, g.withinMinutes, policy.calendar)) : null,
          g?.escalationMinutes ? note("Late review closes · " + extensionEnd(start, g, policy.calendar)) : null,
          g?.withinMinutes && Date.parse(when) >= Date.parse(start) ? note("Time left at this step · " +
            remainingMinutes(start, g.withinMinutes + (g.escalationMinutes || 0), policy.calendar, when) +
            " working minutes, rounded up" + (g.escalationMinutes ? " including the extension." : " to the original deadline.")) : null,
          ...decision.trace.map((step) =>
            controls(
              el("span", {}, factTitle(step.field) + (step.op ? " " + comparison[step.op].toLowerCase() : "")),
              tag(step.result === null ? "Unknown" : step.result ? "Yes" : "No", step.result ? "active" : ""),
            ),
          ),
        ].filter(Boolean),
      );
    } catch (error) {
      result.replaceChildren(text(error.message));
    }
    result.focus();
    result.scrollIntoView({ block: "nearest" });
  };
  (form.querySelector("input") || form.querySelector("[type=submit]"))?.focus();
}
function links(ctx, ui, states) {
  let source;
  const connect = button(
    "Configure transition",
    "plus",
    () => guardInspector(ctx, ui, states[0], states[1]),
    "primary",
  );
  const lane = el("div", { class: "wf-connections", role: "group", "aria-label": "Connect statuses" });
  const end = () => {
    source = undefined;
    lane.querySelectorAll(".wf-target").forEach((n) => n.classList.remove("wf-target"));
  };
  for (const state of states) {
    const node = button(state, "grip", () =>
      guardInspector(
        ctx,
        ui,
        state,
        states.find((s) => s !== state),
      ),
    );
    node.setAttribute("aria-label", "Connect from " + state);
    node.draggable = true;
    node.ondragstart = (event) => {
      source = state;
      event.dataTransfer.effectAllowed = "link";
      event.dataTransfer.setData("text/plain", state);
    };
    node.ondragover = (event) => {
      if (!source || source === state) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "link";
      node.classList.add("wf-target");
    };
    node.ondragleave = () => node.classList.remove("wf-target");
    node.ondragend = end;
    node.ondrop = (event) => {
      event.preventDefault();
      const start = source;
      end();
      if (start && start !== state && !ctx.signal.aborted) {
        node.focus();
        guardInspector(ctx, ui, start, state);
      }
    };
    lane.append(node);
  }
  return [
    connect,
    el(
      "div",
      { class: "wf-pad" },
      ui.note("Drag a status onto another, or select the starting status to choose a destination."),
      lane,
    ),
  ];
}
function scheduledChecks(ctx, ui) {
  const current = ctx.selected.behavior?.schedule;
  const timer = expiryCandidate(ctx.selected, { ...ctx.selected.behavior, schedule:undefined });
  const windowText = timer && (timer.from + " → expired after " + timer.afterMinutes + " minutes, up to " +
    timer.withinMinutes + " minutes from entering " + timer.from + ". Counts UTC working minutes on the policy calendar.");
  const saved = ctx.workspace?.design?.modules.find(m => m.name === ctx.selected.name &&
    m.service === ctx.selected.service)?.behavior?.schedule;
  const revision = ctx.workspace
    ? " If this service tracks schema revisions, review changes in Migrations & backfills before running checks."
    : "";
  function describe(s) {
    const timing = s.zone ? "Daily · " + s.zone : s.minutes ? "Every " + s.minutes + " minutes" : "Once";
    return s.first + " · " + timing + " · " + s.attempts + (s.attempts === 1 ? " attempt" : " attempts") +
      (s.expireFrom ? " · " + (windowText || "Review the expiry rule") : "");
  }
  const edit = (event) => {
    // WebKit leaves focus outside a button after a pointer click. Anchor
    // the native dialog's return target before opening it.
    event.currentTarget.focus({ preventScroll: true });
    const next = structuredClone(current || { first: "", minutes: 0, attempts: 3 });
    const minimum = Math.max(current?.version || 0, saved?.version || 0) + 1;
    next.version = minimum;
    let daily = !!next.zone, zone = next.zone || "UTC";
    const number = (name, key, fallback) => scalar(name, next[key] ?? fallback, value => {
      const amount = /^[0-9]+$/.test(value) ? Number(value) : NaN;
      if (key === "skipAfter" && amount === 0) delete next.skipAfter;
      else next[key] = amount;
    }, { inputmode: "numeric", pattern: "[0-9]+", required: "" });
    const local = scalar("Time zone", zone, v => zone = v.trim(), { placeholder: "Africa/Dar_es_Salaam" });
    const interval = number("Repeat every (minutes)", "minutes", 0);
    const localClock = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" });
    const inBrowser = ui.note("");
    inBrowser.id = "first-check-" + crypto.randomUUID();
    inBrowser.setAttribute("role", "status");
    const preview = ui.note("");
    const show = () => {
      const instant = validDeadlineInstant(next.first) ? new Date(next.first) : null;
      inBrowser.textContent = instant
        ? "Your time · " + localClock.format(instant) + " · " + localClock.resolvedOptions().timeZone
        : "Enter UTC as YYYY-MM-DD HH:mm or a full timestamp ending in Z.";
      local.hidden = !daily;
      interval.hidden = daily;
      interval.querySelector("input").disabled = daily;
      local.querySelector("input").disabled = !daily;
      preview.textContent = "Use 0 for one run. A recurring check runs once after a missed interval unless the late limit has passed.";
      if (!daily) return;
      let when;
      try {
        when = instant ? zone + " · " + new Intl.DateTimeFormat("en-GB",
          { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(instant) : "Enter a valid first check";
      } catch { when = "Enter a UTC start and a valid time zone"; }
      preview.textContent = when + ". The first check sets the local time on each working day. Clock changes skip missing times and run repeated times once. Workflow deadlines still count UTC minutes.";
    };
    // A short entry is always UTC, independent of browser or schedule zone.
    // Persist only the canonical timestamp accepted by both service CLIs.
    const first = scalar("First check in UTC", next.first, v => {
      next.first = v.trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d)$/, "$1T$2:00Z");
    }, { placeholder: "YYYY-MM-DD HH:mm", "aria-describedby": inBrowser.id });
    first.addEventListener("input", show);
    local.addEventListener("input", show);
    show();
    let notifyTeam = !!next.notification;
    const message = next.notification || { team: "", template: "overdue" };
    const templates = { overdue: "Deadline passed", "follow-up": "Follow-up needed" };
    const timed = ctx.selected.behavior.workflowPolicy.guards.filter(g => g.withinMinutes);
    const edgeLabel = g => g.from + " → " + g.to;
    const options = optional(Object.fromEntries(timed.map(g => [edgeLabel(g), edgeLabel(g)])), "Any overdue transition");
    let target = message.from ? edgeLabel(message) : "";
    const notice = block(
      label("Notify for", picker("Notify for", options, target, v => target = v)),
      controls(
        scalar("Responsible team", message.team, v => message.team = v.trim(), { maxlength: 40 }),
        label("Notification template", picker("Notification template", templates, message.template, v => message.template = v)),
      ),
      controls(
        scalar("Escalation team", message.escalation, v => message.escalation = v.trim(), { maxlength: 40 }),
        scalar("Escalate after minutes", message.after, v => message.after = /^\d+$/.test(v) ? Number(v) : 0,
          { inputmode: "numeric", maxlength: 5 }),
      ),
      ui.note("Use team aliases. Leave both escalation fields blank to skip escalation. Each run checks current status before contacting the signed webhook. The message omits record data."),
    );
    notice.hidden = !notifyTeam;
    let expire = !!next.expireFrom;
    const notices = toggle("Notify a team when work is overdue", notifyTeam, v => {
      notifyTeam = v;
      notice.hidden = !v;
      for (const part of expiry) part.hidden = v;
    });
    notices.hidden = expire;
    const expiry = timer ? [
      toggle("Expire eligible records", expire, v => { expire = v; notices.hidden = v; }),
      ui.note(windowText + " Only enable this for records that need no human decision. A private service credential and HTTPS endpoint are required in Jobs."),
    ] : [];
    for (const part of expiry) part.hidden = notifyTeam;
    ui.form(ctx, "Schedule checks", "Review schedule", () => [
      ui.note("Checks count overdue work by default. Approvals and review assignments always require people."),
      first, inBrowser, toggle("Daily in a time zone", daily, v => {daily = v; show();}),
      interval, local, preview,
      ...(ctx.workspace && !current ? [
        number("Schedule version", "version", minimum),
        ui.note("For a first schedule, use 1. To replace a removed check, choose a higher version than any previously activated for this module."),
      ] : []),
      controls(
        number("Maximum attempts", "attempts", 3),
        number("Initial retry delay (seconds)", "backoff", 1),
        number("Skip after (minutes)", "skipAfter", 0),
      ),
      notices,
      notice,
      ...(timer ? expiry : ctx.selected.statuses.includes("expired") ? [
        more("When can records expire automatically?", ui.note("Use a simple module with only an initial status such as open and one transition to expired. Set the permission to " +
          ctx.selected.name + ":expire, add a minimum wait and a later deadline. Keep protected fields, decision rules and human reviews separate.")),
      ] : []),
      ui.note("A zero late limit runs the overdue check. Retry delays double after each failure, up to one day. Only one worker can hold the lease."),
    ], (_, b) => {
      if (!validDeadlineInstant(next.first))
        throw Error("Enter a valid UTC start, for example 2027-01-04 09:00.");
      if (!Number.isInteger(next.version) || next.version < minimum || next.version > 2147483647)
        throw Error("Set a schedule version of at least " + minimum + " and at most 2147483647.");
      b.schedule = {...next};
      if (expire && timer) b.schedule.expireFrom = timer.from;
      else if (!expire) delete b.schedule.expireFrom;
      if (notifyTeam) {
        b.schedule.notification = { team: message.team, template: message.template };
        if (target) {
          const edge = timed.find(g => edgeLabel(g) === target);
          if (!edge) throw Error("Select a current transition with a deadline.");
          Object.assign(b.schedule.notification, { from: edge.from, to: edge.to });
        }
        if (message.escalation || message.after)
          Object.assign(b.schedule.notification, { escalation: message.escalation, after: message.after });
      } else delete b.schedule.notification;
      if (daily) Object.assign(b.schedule, {zone, minutes:0});
      else delete b.schedule.zone;
      return [text("Deadline checks · v" + b.schedule.version), ui.note(describe(b.schedule)),
        ...(expire && timer ? [ui.heading("Scheduled expiry", "The status route will only accept this timer. It requires " +
          timer.permission + " and " + ctx.selected.name + ":changeStatus. Review the endpoint and service credential in Jobs before running it.")] :
          current?.expireFrom ? [ui.note("Disabling expiry returns this transition to ordinary status permissions when applied.")] : []),
        ...(notifyTeam ? [ui.heading("Notify for", options[target]), ui.heading(templates[message.template], message.team +
          (message.escalation ? " → " + message.escalation + " after " + message.after + " minutes" : "")),
          ui.note("Set up the private gateway profile in Jobs before activation. For a separate worker, set KIMEPOP_DEADLINE_URL and KIMEPOP_DEADLINE_KEY. A gateway receipt confirms acceptance only.")] : []),
        ui.heading("Initial retry delay", (next.backoff || 1) + " seconds"),
        ui.heading("Missed checks", next.skipAfter ? "Skip after " + next.skipAfter + " minutes" : "Run once"),
        ui.note("Saving leaves this schedule inactive. Cancel the previous version before activating the new one." + revision)];
    }, {review:"Save schedule",wide:true});
  };
  const jobs = saved && !ctx.workspace.deployment && ctx.allowedView("jobs")
    ? button("Open Jobs", "timeOnly", () => ctx.go("jobs", ctx.selected.name))
    : null;
  if (jobs) jobs.dataset.returnKey = "workflow-deadlines";
  const hint = !ctx.workspace ? "Generate this project before activating checks in Jobs." :
    !ctx.persisted ? "Review and apply your changes before activating this schedule in Jobs." :
    jobs ? "Open Jobs to check activation." : "Manage checks in the dedicated service.";
  const status = ui.heading(current ? "Schedule v" + current.version : "No schedule",
    current ? describe(current) + ". " + hint + revision : saved ?
      "Pending removal. Jobs still shows the saved schedule until you apply the source changes." :
      "Save an overdue check here, then activate it in Jobs.");
  const message = el("small", { role: "status", hidden: true });
  status.append(message);
  const remove = current && button("Remove schedule", "trash", async () => {
    const name = ctx.selected.name;
    const changed = () => ctx.signal.aborted || !remove.isConnected ||
      ctx.selected.behavior?.schedule !== current || document.querySelector("dialog[open]");
    let effect = "Only this draft changes. The transition deadline stays in the policy.";
    if (saved) {
      remove.disabled = true;
      message.setAttribute("role", "status");
      message.textContent = "Checking the saved queue…";
      message.hidden = false;
      try {
        const result = await ctx.request("/operations", {
          action: "reviewDeadlineRemoval", revision: ctx.workspace.revision, module: name,
        });
        if (changed()) return;
        const check = result.checks[0];
        if (check?.module !== name || check.version !== saved.version)
          throw Error("The saved schedule changed. Reopen the service.");
        effect = result.connection + " · " + result.database + " · Saved v" + saved.version + " · " + check.state +
          ". Applying source changes checks this queue again. Stop other workers first. The deadline and queue history stay in place." + revision;
        message.hidden = true;
      } catch (error) {
        if (!changed()) {
          message.setAttribute("role", "alert");
          message.textContent = error.message;
        }
        return;
      } finally {
        remove.disabled = false;
        if (message.getAttribute("role") === "status") message.hidden = true;
      }
    }
    remove.focus({ preventScroll: true });
    if (current.expireFrom) effect += " Removing expiry returns this transition to ordinary status permissions when applied.";
    ui.remove(ctx, "schedule", "Remove 1 schedule for " + name + " v" + current.version + ". " + effect,
      behavior => { delete behavior.schedule; });
  });
  const actions = ui.group(jobs, button("Schedule checks", "sliders", edit), remove);
  actions.classList.add("wf-deadline-actions");
  return panel("Deadline checks", "workflow", actions, ui.list([ui.row(status)]));
}

// The shared library travels with the selected design. Neither service reads
// another module at runtime. A release is adopted as an ordinary local rule.
function definitionDetails(ui, rule) {
  const parts = rule.match
    ? [
        ui.note("Decision table · Default deny"),
        ...rule.condition.any.map((c, i) => ui.note(conditionText(c) + " → " + rule.outcomes[i])),
      ]
    : [ui.note(conditionText(rule.condition))];
  if (rule.start || rule.end) parts.push(ui.note("Effective " + (rule.start || "—") + " → " + (rule.end || "—")));
  return parts;
}

function publishVersion(ctx, ui, candidates) {
  const m = ctx.selected,
    service = m.service || ctx.design.name;
  const scope =
    "Only active modules in the “" +
    service +
    "” service" +
    " can use these public conditions, constants and field types. Records, write settings, permissions and tests stay here.";
  const body = layout();
  let current;
  function pick(id) {
    current = candidates.find((rule) => rule.id === id);
    const latest = m.behavior.ruleLibrary?.releases?.findLast((item) => item.rule.id === id);
    body.replaceChildren(
      text("Version " + ((latest?.version || 0) + 1)),
      ...definitionDetails(ui, current),
      ui.note("Public inputs · " + library.ruleInputs(current).join(", ")),
      ui.note("Saving adds a version to this design. Other modules keep their selected versions."),
    );
  }
  pick(candidates[0].id);
  ui.form(
    ctx,
    "Publish version",
    "Review publication",
    () => [
      layout(
        ui.note(scope),
        named("Rule to publish", choices(candidates.map((r) => r.id)), current.id, pick),
        body,
      ),
    ],
    (_next, b) => {
      b.ruleLibrary = library.publishRule(ctx.design, m, current.id);
      const item = b.ruleLibrary.releases.at(-1);
      return [
        text(m.name + " · " + item.rule.id + " · v" + item.version),
        ...definitionDetails(ui, item.rule),
        ...item.inputs.map((f) => ui.note(f.name + " · " + f.type + (f.array ? "[]" : ""))),
        ui.note(scope),
        ui.note("Saved versions keep their original inputs. Later edits require a new version."),
      ];
    },
    { review: "Save version", wide: candidates.some((c) => c.match) },
  );
}

function releaseLabel(item) {
  return item.module + " · " + item.rule.id + " · v" + item.version;
}

function useVersion(ctx, ui, items, pin, previous = {}) {
  const m = ctx.selected;
  const current = pin && m.behavior.workflowPolicy.rules.find((r) => r.id === pin.id);
  const drafts = new Map();
  const body = layout();
  let item, draft;
  function pick(index) {
    item = items[index];
    if (!drafts.has(item)) {
      const mapping = Object.fromEntries(
        item.inputs.map(({ name, choices }) => {
          const value = Object.hasOwn(previous, name) ? previous[name] : name;
          return [name, choices.includes(value) ? value : choices.length === 1 ? choices[0] : ""];
        }),
      );
      drafts.set(item, { id: pin?.id || item.rule.id, mapping });
    }
    draft = drafts.get(item);
    const fields = item.inputs.map(({ name, type, choices: targets }) =>
      targets.length
        ? named(
            "Map " + name,
            optional(choices(targets), "Choose a " + type + " field"),
            draft.mapping[name],
            (value) => (draft.mapping[name] = value),
          )
        : ui.note("Add a compatible public " + type + " field in " + m.name + " for " + name + "."),
    );
    body.replaceChildren(
      ...(current ? [text(current.id + " · v" + pin.version), ...definitionDetails(ui, current)] : []),
      ...(pin || items.length === 1 ? [text(releaseLabel(item))] : []),
      ...definitionDetails(ui, item.rule),
      ...(!pin
        ? [
            scalar("Local rule ID", draft.id, (value) => (draft.id = value.trim()), {
              required: "",
              maxlength: 63,
            }),
          ]
        : []),
      controls(...fields),
      ui.note(
        pin
          ? "Only the definition changes. Your write settings, permissions and tests stay in " + m.name + "."
          : "This copies a public definition into " +
              m.name +
              ". It stays on this version until you choose an update.",
      ),
    );
  }
  pick(0);
  const values = Object.fromEntries(items.map((item, i) => [String(i), releaseLabel(item)]));
  ui.form(
    ctx,
    pin ? "Update " + pin.id : "Use published rule",
    pin ? "Review update" : "Review import",
    () => [layout(pin || items.length === 1 ? null : named("Published version", values, "0", pick), body)],
    (_next, b) => {
      const adopted = library.adoptRelease(ctx.design, m, item, { ...draft, update: !!pin });
      const { rule } = adopted;
      b.ruleLibrary = adopted.library;
      const policy = writable(ctx, b);
      if (pin) policy.rules[policy.rules.findIndex((r) => r.id === pin.id)] = rule;
      else (policy.rules ??= []).push(rule);
      const guards = policy.guards?.filter((g) => g.rule === rule.id || g.unlessRule === rule.id).map(pair) || [];
      const tests = b.scenarios?.filter((s) => s.rule === rule.id).map((s) => s.id) || [];
      return [
        text(releaseLabel(item) + " → " + m.name + " · " + rule.id),
        ...Object.entries(draft.mapping).map(([from, to]) => ui.note(from + " → " + to)),
        ...(current ? [text("Current · v" + pin.version), ...definitionDetails(ui, current)] : []),
        text("Proposed · v" + item.version),
        ...definitionDetails(ui, rule),
        ...reviewAdvice(ctx, ui, rule),
        ui.note(rule.onWrite ? "Checks every write." : "Automatic write checks are off."),
        ui.note(
          guards.length ? "Transitions using this rule · " + guards.join(", ") : "No transitions use this rule.",
        ),
        ...(tests.length ? [ui.note("Rerun saved scenarios · " + tests.join(", "))] : []),
        changedVersion(ctx, policy, ui.note),
      ];
    },
    {
      review: pin ? "Apply version" : "Save import",
      wide: items.some((s) => s.inputs.length > 3 || s.rule.match),
    },
  );
}

function sharedRules(ctx, ui) {
  if (!library?.publicationCandidates) return null;
  const { design, selected: m } = ctx;
  const candidates = library.publicationCandidates(design, m);
  const versions = library.availableReleases(design, m);
  const { releases = [], pins = [] } = m.behavior?.ruleLibrary || {};
  if (!candidates.length && !versions.length && !releases.length && !pins.length) return null;
  const rows = [];
  const streams = new Map();
  for (const release of releases) {
    if (!streams.has(release.series)) streams.set(release.series, []);
    streams.get(release.series).unshift(release);
  }
  for (const history of streams.values()) {
    const latest = history[0];
    const id = latest.rule.id;
    const show = button("History", "checklist", () => {
      const entries = history.map((item) =>
        ui.row(
          layout(
            text(id + " · v" + item.version),
            ...definitionDetails(ui, item.rule),
            ui.note(
              "Inputs · " + item.inputs.map((f) => f.name + " · " + f.type + (f.array ? "[]" : "")).join(", "),
            ),
          ),
        ),
      );
      const dialog = modal(
        id + " versions",
        el(
          "div",
          {
            class: "body wf-version-history",
            tabindex: 0,
            role: "region",
            "aria-label": "Published versions",
          },
          ui.list(entries),
        ),
      );
      dialog.classList.add("domain-form", "domain-drawer");
      dialog.querySelector("header button").focus();
    });
    show.setAttribute("aria-label", "History for " + id);
    const active = m.behavior?.workflowPolicy?.rules?.some((r) => r.id === id);
    rows.push(
      ui.row(
        ui.heading(id + " · v" + latest.version, active ? "Published in this service" : "Local rule removed"),
        ui.group(show),
      ),
    );
  }
  for (const pin of pins) {
    const status = library.pinStatus(design, m, pin.id, versions);
    const statusText = {
      current: "Pinned to v" + pin.version,
      available: "Pinned to v" + pin.version + " · Version " + status.latest?.version + " available",
      edited: "Edited from v" + pin.version + ". Detach before importing another version.",
      incompatible: "Field mapping changed. Your local copy of v" + pin.version + " is unchanged.",
      unavailable: "Publisher unavailable. Your local copy of v" + pin.version + " is unchanged.",
    }[status.state];
    const update =
      status.state === "available"
        ? button("Review update", "checklist", () => useVersion(ctx, ui, [status.latest], pin, status.previous))
        : null;
    update?.setAttribute("aria-label", "Review update for " + pin.id);
    const detach = button("Detach", null, () =>
      ui.remove(
        ctx,
        "pin for " + pin.id,
        "Remove 1 version link in " +
          m.name +
          ". " +
          pin.id +
          " keeps its current definition, checks and tests. Update notices will stop.",
        (b) => {
          const next = library.detachRule(m, pin.id);
          if (next) b.ruleLibrary = next;
          else delete b.ruleLibrary;
        },
      ),
    );
    detach.setAttribute("aria-label", "Detach " + pin.id);
    rows.push(ui.row(ui.heading(pin.id, statusText), ui.group(update, detach)));
  }
  const explanation = versions.length
    ? "Choose a version from this service. Each module controls its own checks and updates."
    : "Publish a public rule so other modules in this service can choose a version.";
  return panel(
    "Shared rules",
    "layers",
    ui.group(
      candidates.length ? button("Publish version", "plus", () => publishVersion(ctx, ui, candidates)) : null,
      versions.length ? button("Use published rule", "copy", () => useVersion(ctx, ui, versions)) : null,
    ),
    ui.list(rows, explanation),
  );
}

function copyRule(ctx, ui, sources) {
  const { selected, design } = ctx;
  const body = layout();
  const drafts = new Map();
  let source, state;
  function pick(index) {
    source = sources[index];
    if (!drafts.has(source)) {
      const mapping = Object.fromEntries(
        source.inputs.map(({ name, choices }) => [
          name,
          choices.includes(name) ? name : choices.length === 1 ? choices[0] : "",
        ]),
      );
      drafts.set(source, { id: source.rule.id, mapping });
    }
    state = drafts.get(source);
    const { rule } = source;
    const fields = source.inputs.map(({ name, choices: targets, type }) =>
      targets.length
        ? named(
            "Map " + name,
            optional(choices(targets), "Choose a " + type + " field"),
            state.mapping[name],
            (v) => (state.mapping[name] = v),
          )
        : ui.note("Add a compatible public " + type + " field to " + selected.name + " to map " + name + "."),
    );
    body.replaceChildren(
      ...[
        ui.heading(source.module + " · " + rule.id + " · v" + source.version, conditionText(rule.condition)),
        rule.match ? ui.note("Decision table · " + rule.outcomes.join(", ") + " · Default deny") : null,
        rule.start || rule.end
          ? ui.note("Effective " + (rule.start || "—") + " → " + (rule.end || "—"))
          : null,
        scalar("New rule ID", state.id, (v) => (state.id = v.trim()), { required: "", maxlength: 63 }),
        controls(...fields),
        ui.note(
          "This creates an independent rule in " +
            selected.name +
            ". Tests and enforcement stay in " +
            source.module +
            ". Attach the copy to a transition or enable validation on every write when ready.",
        ),
      ].filter(Boolean),
    );
  }
  pick(0);
  const options = Object.fromEntries(sources.map((s, i) => [String(i), s.module + " · " + s.rule.id]));
  ui.form(
    ctx,
    "Copy rule",
    "Review copy",
    () => [layout(named("Source rule", options, "0", pick), body)],
    (_next, b) => {
      const rule = library.copyRule(design, selected, source, state);
      const policy = writable(ctx, b);
      (policy.rules ??= []).push(rule);
      return [
        text(source.module + " · " + source.rule.id + " → " + selected.name + " · " + rule.id),
        ...reviewAdvice(ctx, ui, rule),
        ...Object.entries(state.mapping).map(([from, to]) => ui.note(from + " → " + to)),
        ui.note(conditionText(rule.condition)),
        ui.note("Available for use. No write checks or transition guards will change."),
        changedVersion(ctx, policy, ui.note),
      ];
    },
    { review: "Save copy", wide: sources.some((s) => s.inputs.length > 3) },
  );
}

// A typed editor and the public JSON view share a single draft. If JSON is
// temporarily incomplete, never replace it with an older field snapshot.
function scenarioFacts(m, rules, draft, ui) {
  const fields = new Map(workflowFields(m).map((f) => [f.name, f]));
  const inputs = controls();
  const facts = el("textarea", {
    class: "wf-scenario-json",
    rows: 6,
    spellcheck: "false",
    "aria-label": "Fictional facts",
    maxlength: 32768,
  });
  facts.value = JSON.stringify(draft.facts, null, 2);
  const read = () => {
    let parsed;
    try {
      parsed = JSON.parse(facts.value);
    } catch {}
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw Error("Enter fictional facts as a JSON object of public fields.");
    return parsed;
  };
  function draw() {
    let values;
    try {
      values = read();
    } catch {
      inputs.replaceChildren(ui.note("Finish the JSON below to edit its fields."));
      return;
    }
    const rule = rules.find((r) => r.id === draft.rule);
    const names = library.ruleInputs(rule).filter((name) => fields.has(name));
    const controls = names.map((name) => {
      const field = fields.get(name);
      const write = (value) => {
        if (value === undefined) delete values[name];
        else values[name] = value;
        facts.value = JSON.stringify(values, null, 2);
      };
      const title = "Test " + name;
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      if (field.array) {
        const list = el("textarea", {
          class: "wf-list-fact",
          spellcheck: "false",
          rows: 2,
          maxlength: 32768,
          placeholder: value === null ? "Null" : "JSON list · up to 32 " + field.type + " values",
          "aria-label": title,
        });
        list.value = value == null ? "" : JSON.stringify(value);
        list.oninput = () => {
          if (!list.value.trim()) return write(undefined);
          try {
            write(JSON.parse(list.value));
          } catch {
            // Keep partial input visible and let Review identify this field.
            write(list.value);
          }
        };
        return label(title + " · " + field.type + " list", list);
      }
      if (field.type === "boolean")
        return named(
          title,
          { "": "Missing", true: "True", false: "False", null: "Null" },
          value === undefined ? "" : String(value),
          (v) => write(v === "" ? undefined : v === "null" ? null : v === "true"),
        );
      const numeric = ["integer", "number"].includes(field.type);
      return scalar(
        title,
        value,
        (v) => {
          if (!v) return write(undefined);
          if (numeric) {
            try {
              const n = JSON.parse(v);
              if (typeof n === "number" && Number.isFinite(n)) return write(n);
            } catch {}
          }
          write(v);
        },
        { placeholder: value === null ? "Null" : field.type, ...(numeric ? { inputmode: "decimal" } : {}) },
      );
    });
    inputs.replaceChildren(...controls);
    inputs.hidden = !controls.length;
  }
  facts.oninput = draw;
  draw();
  return {
    read,
    draw,
    body: layout(
      ui.note(
        "Use fictional public values only. The design, module spec and generated tests keep these values. Never enter credentials or personal data.",
      ),
      inputs,
      label("Fictional facts", facts),
      ui.note("Blank inputs omit a field. Use JSON for null, empty strings or additional public fields."),
    ),
  };
}

// The simulator visits leaf conditions in declaration order. A table can
// stop early, so display only the checks that actually ran.
function traceLabels(rule) {
  const labels = [];
  function visit(c, prefix) {
    if (c.not) return visit(c.not, prefix + "NOT · ");
    if (c.all || c.any) return (c.all || c.any).forEach((child) => visit(child, prefix));
    const name = c.calc === "sum" || c.calc === "count"
      ? calculations[c.calc] + " of " + c.field
      : c.calc ? calculations[c.calc] + "(" + c.field + ", " + c.withField + ")" : c.field;
    labels.push(prefix + name);
  }
  if (rule.match) rule.condition.any.forEach((row, i) => visit(row, "Case " + (i + 1) + " · "));
  else visit(rule.condition, "");
  return labels;
}

function requestEditor(ctx, ui, draft, changed) {
  const m = ctx.selected;
  const commands = scenarioCommands(m);
  const node = ctx.profile.runtime === "node";
  const database = node ? ctx.profile.nodeDatabase : ctx.profile.database;
  const eligible = ["postgres", "sqlite"].includes(database) && !m.name.includes("/") && !m.iam && m.domain !== "iam";
  if (!draft.requests && !commands.length) return null;
  if (!draft.requests && !eligible)
    return ui.note("HTTP checks need a top-level business module on SQLite or PostgreSQL. You can still test the rule.");
  const list = layout();
  function draw(focus) {
    const entries = draft.requests || [];
    const add = button("Add HTTP request", "plus", () => {
      (draft.requests ??= []).push({ actor: "", command: "", code: 0, status: "" });
      changed();
      draw(draft.requests.length - 1);
    });
    add.disabled = entries.length >= 16 || !commands.length || !eligible;
    list.replaceChildren(
      text("Generated HTTP test"),
      ui.note("The generated " + (node ? "Node.js" : "Go") + " test creates one record from your fictional facts and runs each command in order. It uses temporary SQLite and the service clock. The rule preview sends no requests."),
      ...(entries.length ? [ui.note(m.behavior?.recordScope === "assigned"
        ? "Reviewer gets this record’s assignment. Unassigned has module permissions without an assignment. Anonymous sends no identity."
        : "Creator and reviewer have module permissions. Unassigned has read access. Anonymous sends no identity.")] : []),
      ...entries.map((step, i) => {
        const n = i + 1;
        const remove = action("Remove HTTP request " + n, "trash", () => {
          entries.splice(i, 1);
          if (!entries.length) delete draft.requests;
          changed();
          draw(Math.min(i, entries.length - 1));
        });
        return el("div", { class: "wf-block wf-request" },
          el("div", { class: "domain-toolbar" }, text("Request " + n), remove),
          controls(
            named("Command " + n, choices(commands), step.command, v => step.command = v),
            named("Actor " + n, choices(scenarioActors), step.actor, v => step.actor = v),
            named("HTTP result " + n, choices(scenarioCodes.map(String)), step.code ? String(step.code) : "", v => step.code = Number(v)),
            named("Stored status " + n, choices(m.statuses), step.status, v => step.status = v),
          ),
        );
      }),
      add,
    );
    if (focus !== undefined) (list.querySelectorAll(".wf-block")[focus]?.querySelector(".picker") || add).focus();
  }
  draw();
  return list;
}

function scenarioCoverage(ctx, rules, entries) {
  const m = ctx.selected;
  const area = el("div", { class: "body", tabindex: 0, role: "region", "aria-label": "Coverage and tests" });
  const dialog = modal("Scenario coverage", area);
  dialog.classList.add("scenario-coverage","domain-form","domain-drawer");
  const ui = el("div", { class: "coverage-review" });
  const profile = ctx.profile;
  const runtime = profile.runtime === "node" ? "Node.js" : "Go";
  const countLabel = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
  const allowed =
    ["go", "node"].includes(profile.runtime) &&
    ctx.workspace &&
    ctx.persisted &&
    !ctx.workspace.deployment &&
    !ctx.workspace.isWorkspace &&
    !m.name.includes("/");
  const grouped = (...nodes) => el("div", { class: "coverage-rows" }, ...nodes);
  const pair = (title, value) => el("div", {}, el("strong", {}, title), el("span", {}, value));
  const actions = Object.keys(m.behavior?.customActions || {});
  const links = (ctx.design.architecture?.integrations || []).filter(
    (l) => l.sourceModule === m.name && l.source === (m.service || ctx.design.name),
  );
  const summarize = (list) => {
    const steps = list.flatMap((s) => s.requests || []);
    const created = list.filter((s) => s.requests?.length).length;
    const operations = [...new Set([...(created ? ["create"] : []), ...steps.map((r) => r.command)])];
    return { operations, requests: created + steps.length };
  };
  const { operations, requests } = summarize(entries);
  const coverage = grouped(
    ...rules.map((rule) => {
      const relevant = entries.filter((s) => s.rule === rule.id);
      const labels = library.scenarioPaths(rule);
      const paths = Object.keys(labels).filter((k) => relevant.some((s) => s.expectedPath === k));
      const missing = Object.keys(labels).filter((k) => !paths.includes(k));
      return pair(
        rule.id,
        countLabel(relevant.length, "scenario") + " · " +
          paths.length +
          " of " +
          Object.keys(labels).length +
          " reasons asserted" +
          (missing.length ? " · Unchecked: " + missing.map((k) => labels[k]).join(", ") : ""),
      );
    }),
    ...actions.map((command) => {
      const steps = entries.flatMap((s) => s.requests || []).filter((r) => r.command === command);
      const action = m.behavior.customActions[command];
      const edge = [action.from?.join(", "), action.to?.join(", ")].filter(Boolean).join(" → ");
      return pair(
        command + (edge ? " · " + edge : ""),
        steps.length
          ? [...new Set(steps.map((r) => r.actor + " · " + r.code + " → " + r.status))].join(", ")
          : "No command checks",
      );
    }),
  );
  const storage = m.behavior?.existingTable?.table || m.behavior?.storage?.table ||
    (profile.runtime === "node" ? profile.nodeDatabase : profile.database);
  area.append(
    el("strong", {}, (m.service || ctx.design.name) + " / " + m.name),
    el(
      "p",
      {},
      countLabel(entries.length, "scenario") + " · " +
        countLabel(operations.length, "unique operation") + " · " +
        countLabel(requests, "request") + " planned",
    ),
    el(
      "p",
      {},
      "Design coverage counts saved expectations. The request count includes one create per sequence. Repeated calls do not add operations.",
    ),
    grouped(
      pair("Storage", (storage === "sqlite" ? "SQLite" : storage === "postgres" ? "PostgreSQL" : String(storage)) +
        (requests ? " · Generated HTTP checks use temporary SQLite" : "")),
      pair(
        "Outgoing contracts",
        links.length
          ? links.map((l) => l.id + " v" + l.version).join(", ") + " · Verify separately"
          : "None declared",
      ),
    ),
    coverage,
    ui,
  );
  if (!allowed) {
    ui.append(
      el(
        "p",
        {},
        "Run scenarios here for a rule preview. Open the generated main service folder with saved changes to run " + runtime + " tests.",
      ),
    );
    return;
  }
  const settings = {
    ...(requests ? { all: "Rules and HTTP" } : {}),
    unit: "Rules only",
    ...(requests ? { http: "Local HTTP only" } : {}),
  };
  let target = requests ? "all" : "unit",
    controller;
  const run = button("Run generated tests", "checklist", review, "primary");
  const select = named("Test target", settings, target, (v) => {
    if (v === target) return;
    target = v;
    reviewArea.replaceChildren();
    output.replaceChildren();
  });
  const reviewArea = el("div", { class: "coverage-review" });
  const output = el("div", { class: "coverage-review" });
  const bar = el("div", { class: "coverage-actions" }, select, run);
  ui.append(bar, reviewArea, output);
  function review() {
    const start = button("Start tests", "arrow", execute, "primary");
    reviewArea.replaceChildren(
      el("p", {}, settings[target] + " · " + ctx.workspace.revision),
      el(
        "p",
        {},
        target === "unit"
          ? "Runs trusted " + runtime + " code on an isolated copy. No HTTP requests."
          : "Runs trusted " + runtime + " tests on an isolated copy. Creates records and runs " +
              (requests - entries.filter((s) => s.requests?.length).length) +
              " commands over loopback HTTP using temporary SQLite. No configured service is contacted.",
      ),
      start,
      button("Back", null, () => {
        reviewArea.replaceChildren();
        run.focus();
      }),
    );
    start.focus();
  }
  const stop = () => controller?.abort();
  dialog.addEventListener("close", stop);
  ctx.signal.addEventListener(
    "abort",
    () => {
      stop();
      dialog.close();
    },
    { once: true },
  );
  async function execute() {
    controller = new AbortController();
    bar.inert = true;
    output.replaceChildren();
    const cancel = button("Cancel run", null, stop);
    reviewArea.replaceChildren(el("p", { role: "status" }, "Running generated tests…"), cancel);
    cancel.focus();
    try {
      const evidence = await ctx.request(
        "/scenario-run",
        { module: m.name, target, revision: ctx.workspace.revision },
        controller.signal,
      );
      if (!dialog.open || ctx.signal.aborted) return;
      controller.signal.throwIfAborted();
      reviewArea.replaceChildren();
      results(evidence);
    } catch (err) {
      if (dialog.open)
        reviewArea.replaceChildren(
          el(
            "p",
            { role: controller.signal.aborted ? "status" : "alert" },
            controller.signal.aborted ? "Run cancelled. No results recorded." : err.message,
          ),
        );
    } finally {
      bar.inert = false;
      controller = null;
      if (dialog.open) {
        const target = output.querySelector('[role="status"]') || reviewArea.querySelector('[role]') || run;
        if (target !== run) target.tabIndex = -1;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:"start"});
      }
    }
  }
  function results(evidence) {
    let failedOnly = false;
    const checks = evidence.checks;
    const count = (state) => checks.filter((c) => c.result === state).length;
    const summary = el(
      "strong",
      { role: "status" },
      count("pass") + " passed · " + count("fail") + " failed · " + count("skip") + " skipped",
    );
    const filter = button("Failures only", null, () => {
      failedOnly = !failedOnly;
      draw();
    });
    const list = el("div", {});
    const download = button("Export results", "arrow", () => {
      const scoped = visible();
      const calls = scoped.flatMap(c=>c.calls||[]);
      const measured = scoped.every(c=>c.kind!=="http" || c.calls);
      const body = {
        ...evidence,
        checks: scoped,
        scope: failedOnly ? "failed" : "all",
        scenarios: new Set(scoped.map(c=>c.id)).size,
        requests: measured ? calls.length : null,
        assertions: measured ? scoped.reduce((sum,c)=>sum+(c.assertions||0),0) : null,
        operations: [...new Set(calls.map(c=>c.operation))],
        requestScope: "observed HTTP responses and completed assertions",
        retries: 0,
      };
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }),
      );
      el("a", { href: url, download: m.name + "-scenario-results.json" }).click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
    function visible() {
      return checks.filter((c) => !failedOnly || c.result === "fail");
    }
    function resultRow(check) {
      const measured = check.result + " · " + check.durationMs + " ms";
      if (check.kind === "http") {
        const diff = check.mismatch;
        return pair(
          check.id + " · Loopback HTTP",
          measured +
            (diff ? " · " + diff.command + " expected " + diff.expected + ", observed " + diff.observed : ""),
        );
      }
      const { trace } = check;
      const entry = entries.find((s) => s.id === check.id);
      const rule = rules.find((r) => r.id === entry?.rule);
      if (!trace || !entry || !rule)
        return pair(check.id + " · " + runtime + " unit", measured + " · No trace recorded");
      const names = library.scenarioPaths(rule);
      const describe = (outcome, path) =>
        (outcome === "allow" ? "Allow" : "Deny") +
        (!path
          ? ""
          : " · " + (path.startsWith("case:") ? "Case " + path.slice(5) : names[path] || "Ambiguous decision"));
      const label = el(
        "span",
        { class: "trace-name" },
        el("strong", {}, "Rule trace · " + check.id),
        el("span", {}, measured),
      );
      const values = { true: "True", false: "False", unknown: "Unknown", skipped: "Skipped" };
      const comparisons = el("ol", { role: "list", "aria-label": "Comparison outcomes" });
      const details = more(
        label,
        el(
          "div",
          { class: "trace-body" },
          el(
            "div",
            { class: "trace-result" },
            text(runtime + " unit · " + rule.id),
            el("span", {}, "Expected · " + describe(entry.expected, entry.expectedPath)),
            el("span", {}, "Observed · " + describe(trace.outcome, trace.path)),
          ),
          comparisons,
        ),
      );
      details.classList.add("coverage-trace");
      details.addEventListener("toggle", () => {
        if (!details.open || !details.isConnected) return comparisons.replaceChildren();
        comparisons.replaceChildren(
          ...trace.steps.map((step, i) => el("li", {}, "Condition " + (i + 1) + " · " + values[step])),
        );
        details.scrollIntoView({ block: details.offsetHeight > area.clientHeight ? "start" : "nearest" });
      });
      return details;
    }
    function draw() {
      const rows = visible();
      filter.setAttribute("aria-pressed", String(failedOnly));
      download.disabled = !rows.length;
      list.replaceChildren(
        rows.length
          ? grouped(...rows.map(resultRow))
          : el("p", { role: "status" }, "No failed checks"),
      );
    }
    output.replaceChildren(
      summary,
      el(
        "p",
        {},
        settings[evidence.target] +
          " · " +
          evidence.durationMs +
          " ms · Export includes visible checks and counts only observed requests. Older tests without metrics report unknown totals.",
      ),
      ...(checks.some(c => c.trace) ? [el("p", {},
        "Rule traces follow saved condition order before negation. Unknown means missing or invalid input. Skipped means the test did not evaluate that condition. Input values stay out of the report.")] : []),
      el("div", { class: "coverage-actions" }, filter, download),
      list,
    );
    draw();
  }
}

function scenarios(ctx, ui, rules) {
  const m = ctx.selected,
    entries = m.behavior?.scenarios || [];
  const results = el("div", { class: "wf-results", role: "status", "aria-live": "polite" });
  const ruleFor = (s) => rules.find((r) => r.id === s.rule);
  const reasons = (s) => library.scenarioPaths(ruleFor(s));
  const expectedLabel = (s) => s.expectedPath?.startsWith("case:")
    ? "Case " + s.expectedPath.slice(5)
    : reasons(s)[s.expectedPath];
  function reasonDetails(s, answer) {
    const labels = reasons(s);
    const expected = s.expectedPath?.startsWith("case:")
      ? expectedLabel(s) + (s.expected === "allow" ? " · Allow" : " · Deny")
      : expectedLabel(s);
    if (s.expectedPath && answer.matches) return [ui.note("Reason matched · " + expected)];
    return [
      ...(s.expectedPath ? [ui.note("Expected reason · " + expected)] : []),
      ui.note("Observed reason · " + (labels[answer.path] || "Ambiguous decision")),
    ];
  }
  function run() {
    if (ctx.signal.aborted) return;
    try {
      const checks = entries.map((s) => library.scenarioResult(m, s));
      const failed = checks.filter((r) => !r.matches).length;
      const lines = checks.map((answer, index) => {
        const s = entries[index];
        const labels = traceLabels(ruleFor(s));
        const detail = answer.trace.map(({ field, op, result }, i) =>
          ui.note((labels[i] || field) + " · " + comparison[op] + " · " + (result === null ? "Unknown" : String(result))),
        );
        const outcome = answer.actual === "allow" ? "allowed" : "denied";
        const explanation = "The rule " + outcome + " this case" +
          (answer.matches ? " as expected." : s.expected === answer.actual
            ? " for a different reason." : ". The expected result was " + s.expected + ".");
        detail.unshift(ui.note(explanation), ...reasonDetails(s, answer));
        if (s.requests) detail.push(ui.note("Rule preview only. Open Scenario coverage in the generated service to run " + s.requests.length + " command checks."));
        return more(
          s.id + " · " + (!answer.matches && s.expected === answer.actual
            ? "Reason mismatch" : "Expected " + s.expected + " · Observed " + answer.actual),
          layout(...detail),
          !answer.matches || checks.length === 1,
        );
      });
      results.replaceChildren(
        ui.group(
          ui.tag(entries.length - failed + " passed", failed ? "" : "active"),
          failed ? ui.tag(failed + (failed === 1 ? " mismatch" : " mismatches")) : null,
        ),
        ...lines,
      );
    } catch (err) {
      results.replaceChildren(ui.note(err.message));
    }
  }
  function edit(index) {
    const current = entries[index];
    const next = structuredClone(
      current || { id: "", rule: rules[0].id, expected: "deny", at: new Date().toISOString(), facts: {} },
    );
    const editor = scenarioFacts(m, rules, next, ui);
    // Keep a reason with its original rule. Case 1 on a different table can
    // mean something unrelated, even when the two outcomes are identical.
    const chosen = new Map();
    const reason = controls();
    function drawReason() {
      reason.replaceChildren(named(
        "Expected reason",
        optional(reasons(next), "Check outcome only"),
        next.expectedPath || "",
        (value) => optionalSet(next, "expectedPath", value),
      ));
    }
    drawReason();
    ui.form(
      ctx,
      current ? "Edit scenario" : "Add scenario",
      "Review scenario",
      (changed) => [
        layout(
          controls(
            scalar("Scenario ID", next.id, (v) => (next.id = v.trim()), { required: "", maxlength: 63 }),
            scalar("Test time in UTC", next.at, (v) => (next.at = v.trim())),
          ),
          controls(
            named("Business rule", choices(rules.map((r) => r.id)), next.rule, (v) => {
              chosen.set(next.rule, next.expectedPath);
              next.rule = v;
              optionalSet(next, "expectedPath", chosen.get(v));
              drawReason();
              editor.draw();
            }),
            named(
              "Expected outcome",
              { allow: "Allow", deny: "Deny" },
              next.expected,
              (v) => (next.expected = v),
            ),
          ),
          reason,
          editor.body,
          requestEditor(ctx, ui, next, changed),
        ),
      ],
      (_, b) => {
        next.facts = editor.read();
        const answer = library.scenarioResult(m, next);
        (b.scenarios ??= [])[index] = next;
        return [
          text(next.id + " · " + next.rule),
          ui.note("Expected " + next.expected + " · Observed " + answer.actual),
          ...reasonDetails(next, answer),
          ui.note(
            answer.matches
              ? "Matches the current rule."
              : "Mismatch. This case will fail its generated test until the rule or expectation changes.",
          ),
          ui.note("Test time · " + next.at),
          ...(next.requests ? [
            text(next.requests.length + " command requests · 1 create · temporary SQLite"),
            ...next.requests.map((step, i) => ui.note((i+1) + " · " + step.actor + " · " + step.command + " · HTTP " + step.code + " · Stored " + step.status)),
            ui.note(ctx.profile.runtime === "node"
              ? "Run npm test -- -t \"HTTP scenarios\" in the generated service." +
                (ctx.profile.nodeDatabase === "postgres" ? " PostgreSQL projects use better-sqlite3 as a test dependency." : "")
              : "Run go test -count=1 ./internal/modules/... -run TestHTTPScenarios in the generated service."),
          ] : []),
          ui.note(
            ctx.profile.runtime === "go"
              ? "After generation, run go test ./internal/modules/... -run TestBusinessScenarios."
              : "After generation, run npm test in this service.",
          ),
        ];
      },
      { review: "Save scenario", wide: true },
    );
  }
  return panel(
    "Rule scenarios",
    "checklist",
    ui.group(
      entries.length ? button("Scenario coverage", "grid", () => scenarioCoverage(ctx,rules,entries)) : null,
      entries.length ? button("Run scenarios", "checklist", run) : null,
      button("Add scenario", "plus", () => edit(entries.length)),
    ),
    el(
      "div",
      {},
      ui.list(
        entries.map((s, i) =>
          ui.row(
            ui.heading(s.id, s.rule + " · Expect " + s.expected +
              (s.expectedPath ? " · " + expectedLabel(s) : "") + " · " + s.at),
            ui.group(
              action("Edit scenario " + s.id, "pen", () => edit(i)),
              action("Remove scenario " + s.id, "trash", () =>
                ui.remove(
                  ctx,
                  "scenario " + s.id,
                  "Remove 1 scenario, " +
                    s.id +
                    ", from " +
                    m.name +
                    " and its generated tests. The " +
                    s.rule +
                    " rule will remain.",
                  (b) => {
                    b.scenarios.splice(i, 1);
                    if (!b.scenarios.length) delete b.scenarios;
                  },
                ),
              ),
            ),
          ),
        ),
        "Save fictional inputs and the result you expect. Run them here or in the generated project.",
      ),
      results,
    ),
    entries.length,
  );
}

export function workflowTools(ctx, ui) {
  const { remove, heading, note, group, row, list } = ui;
  const m = ctx.selected;
  const p = m.behavior?.workflowPolicy;
  const states = m.statuses.filter((s) => s !== "archived");
  const guards = p?.guards || [];
  const rules = p?.rules || [];
  const policy = p ? button("Policy v" + p.version, "sliders", () => policySettings(ctx, ui)) : null;
  if (ctx.view === "rules") {
    // WebKit does not focus buttons clicked with a pointer. Establish a
    // return target before a dialog or the draft-review guard takes focus.
    ctx.root.addEventListener("click", (event) => {
      event.target.closest("section button")?.focus({ preventScroll: true });
    }, {capture:true, signal:ctx.signal});
    const fields = workflowFields(m);
    const sources = library?.eligibleRules(ctx.design, m) || [];
    const check = entries => library?.ruleConflicts?.(m, entries, ctx.profile.runtime + ":");
    const writes = rules.filter(r => r.onWrite && !r.match);
    const joint = writes.length > 1 ? check(writes) : null;
    const conflicts = new Set(joint?.state === "conflict" ? joint.clauses.map(c => writes[c.rule]) : []);
    const rows = rules.map((r, i) => {
      const uses = guards.filter((g) => g.rule === r.id || g.unlessRule === r.id);
      const columns = tableColumns(r);
      const problem = !r.match && check([r]);
      return row(
        heading(
          r.id,
          columns
            ? "Decision table · " +
                columns.join(" + ") +
                " · " +
                r.condition.any.length +
                (r.condition.any.length === 1 ? " case" : " cases")
            : conditionText(r.condition),
        ),
        group(
          ui.tag(
            r.onWrite ? "Every write" : uses.length ? uses.length + " transitions" : "Available",
            r.onWrite ? "active" : "",
          ),
          problem?.state === "conflict" ? ui.tag("Cannot match")
            : conflicts.has(r) ? ui.tag("Write conflict")
            : problem?.state === "partial" ? ui.tag("Check conditions") : null,
          r.start || r.end ? ui.tag((r.start || "—") + " → " + (r.end || "—")) : null,
        ),
        group(
          button("Test rule " + r.id, "checklist", () => simulator(ctx, ui, null, r)),
          action("Edit rule " + r.id, "pen", () => ruleInspector(ctx, ui, r, !!columns)),
          columns && !r.outcomes?.includes("deny") ? action("Edit conditions " + r.id, "workflow", () => ruleInspector(ctx, ui, r)) : null,
          action("Remove rule " + r.id, "trash", () =>
            remove(
              ctx,
              "rule " + r.id,
              "Remove 1 rule from " +
                m.name +
                ". " +
                (r.onWrite ? "Future writes will skip its checks." : "No transitions use it."),
              (b) => {
                const tests = b.scenarios?.filter((s) => s.rule === r.id) || [];
                if (tests.length)
                  throw Error("Reassign or remove " + tests.map((s) => s.id).join(", ") +
                    " before removing " + r.id + ".");
                if (uses.length)
                  throw Error(
                    "Change the guards on " + uses.map(pair).join(", ") + " before removing this rule.",
                  );
                prune(ctx, b, "rules", i);
              },
            ),
          ),
        ),
      );
    });
    return [
      panel(
        "Rule library",
        "checklist",
        group(
          policy,
          button("Workflows", "workflow", () => ctx.go("workflow", m.name)),
          sources.length ? button("Copy rule", "copy", () => copyRule(ctx, ui, sources)) : null,
          fields.some((f) => !f.array)
            ? button("Add decision table", "table", () => ruleInspector(ctx, ui, null, true))
            : null,
          fields.length ? button("Add rule", "plus", () => ruleInspector(ctx, ui), "primary") : null,
        ),
        list(
          rows,
          fields.length
            ? "Create a rule to check records as they are saved or before a transition. Test it here on sample data."
            : "Add a public scalar field to configure a business rule.",
        ),
        rows.length,
      ),
      sharedRules(ctx, ui),
      rules.length && library ? scenarios(ctx, ui, rules) : null,
      !library ? note("Save your design and restart the local builder to copy rules or edit scenarios.") : null,
      rules.length
        ? note(
            "Tests run locally on fictional data. The generated service checks each real write independently.",
          )
        : null,
    ].filter(Boolean);
  }
  const [connect, lane] = states.length > 1 ? links(ctx, ui, states) : [null, null];
  const inbox = savedPolicy(ctx)?.guards?.some(g => g.claimMinutes || g.decision) &&
    !ctx.workspace.deployment && ctx.allowedView("records")
    ? button("Task inbox", "table", () => ctx.go("records", m.name, { queue: "inbox" }))
    : null;
  if (inbox) inbox.dataset.returnKey = "workflow-inbox";
  const items = guards.map((g, i) => {
    const target = "from " + g.from + " to " + g.to;
    return row(
      heading(pair(g), guardSummary(g)),
      group(
        button("Simulate " + g.from + " to " + g.to, "checklist", () => simulator(ctx, ui, g)),
        action("Edit guard " + target, "pen", (event) => {
          // WebKit doesn't focus pointer-activated buttons. Give the dialog a
          // stable return target even when several guards have similar labels.
          event.currentTarget.focus({ preventScroll: true });
          guardInspector(ctx, ui, g.from, g.to);
        }),
        recoveryKinds.includes(g.decision) ? null : action("Remove guard " + target, "trash", () =>
          remove(
            ctx,
            "guard " + target,
            "Remove 1 guard in " +
              m.name +
              ". The transition stays open to people with the endpoint permission. Removed checks include " +
              guardSummary(g) +
              ".",
            (b) => prune(ctx, b, "guards", i),
          ),
        ),
      ),
    );
  });
  return [
    panel(
      "Transition guards",
      "secret",
      group(
        policy,
        inbox,
        button("Business rules", "checklist", () => ctx.go("rules", m.name)),
        recoveryControl(ctx, ui, states, guards),
        connect,
      ),
      el(
        "div",
        { class: "wf-guard-list" },
        lane,
        items.length
          ? list(items)
          : !lane
            ? el("p", { class: "empty" }, "Add at least two non-archive statuses to configure transitions.")
            : null,
      ),
      items.length,
    ),
    ...(["postgres","sqlite"].includes(ctx.profile.runtime === "go" ? ctx.profile.database : ctx.profile.nodeDatabase) &&
      !ctx.design.enterprise && guards.some(g=>g.withinMinutes) ? [scheduledChecks(ctx,ui)] : []),
  ];
}
