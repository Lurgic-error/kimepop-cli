import { button, checkbox, el, icon, input, label } from "./ui.js";

export const maintenance = new Map([
  ["maintain", "Statistics refresh"],
  ["repair", "Database repair"],
  ["backfill", "Default backfill"],
]);

const number = (value) => value.toLocaleString();
const units = (n, unit) => number(n) + " " + unit + (n === 1 ? "" : "s");
const note = (text) => el("p", { class: "care-note" }, text);
const text = (value) => el("strong", {}, value);
const list = (...rows) => el("ul", { class: "care-list" }, ...rows);
const fact = (name, value) => el("div", {}, el("dt", {}, name), el("dd", {}, number(value)));
const counts = (...values) => el("dl", { class: "receipt-counts" }, ...values);

function plans(data) {
  if (!data.plans.length) return null;
  const strategy = { index: "Index lookup", scan: "Table scan", other: "Other plan" };
  return el(
    "details",
    { class: "care-plans" },
    el("summary", {}, "Lookup plans (" + number(data.plans.length) + ")", icon("down")),
    note("These plans check a sample ID. Consider an index only for fields you filter often."),
    list(
      ...data.plans.map((p) =>
        el(
          "li",
          {},
          el(
            "div",
            {},
            text(p.module),
            note(strategy[p.lookup]),
            p.candidates.length ? note("Index candidates · " + p.candidates.join(", ")) : null,
          ),
        ),
      ),
    ),
  );
}

// The inspector never receives a private approval code. Both previews and
// writes use the migration session and the selected connection's revision.
export function databaseCare({
  persisted,
  mode,
  show,
  guard,
  cancel,
  request,
  revision,
  dialog,
  scope,
  message,
  write,
  edit,
  actor,
}) {
  let turn = 0;
  async function check(kind, target) {
    if (!persisted || !mode?.settings) {
      show(
        "Save changes first",
        [message("Apply project changes before inspecting the saved database.")],
        [cancel],
      );
      return;
    }
    const current = ++turn;
    show(
      "Inspecting database",
      [scope(mode.connection), message("Reading the current schema and revision…")],
      [cancel],
    );
    try {
      const plan = await request("/fields/revision", {
        wholeProject: true,
        revision,
        settings: mode.settings,
        maintenance: kind,
        ...(target && { target }),
      });
      if (!dialog.open || turn !== current) return;
      if (plan?.kind !== kind || (target && plan.target !== target))
        throw Error("No matching maintenance preview was returned.");
      if (kind === "inspect") return browse(plan);
      confirm(plan);
    } catch (e) {
      if (dialog.open && turn === current)
        show(
          "Review unavailable",
          [scope(mode.connection), message(e.message, "alert")],
          [cancel, button("Check again", null, () => check(kind, target))],
        );
    }
  }
  const inspect = () => check("inspect");
  function browse(data) {
    const { repairs, backfills, restricted, pending } = data;
    const task = (kind, target) => {
      const control = button("Review " + kind, null, () => check(kind, target));
      control.setAttribute("aria-label", "Review " + kind + " for " + target);
      return el(
        "li",
        {},
        el(
          "div",
          {},
          text(target),
          note(
            kind === "backfill"
              ? "Fill missing defaults"
              : target.includes(".")
                ? "Clear missing links"
                : "Rebuild projection",
          ),
        ),
        control,
      );
    };
    show(
      "Database maintenance",
      [
        scope(data.database),
        pending
          ? note("One revision is pending. Review missing defaults before applying it.")
          : counts(fact("Database bytes", data.databaseBytes), fact("Modules", data.plans.length)),
        plans(data),
        restricted
          ? note("This connection is read-only. Use a database owner connection to make changes.")
          : repairs.length || backfills.length
            ? list(
                ...repairs.map((name) => task("repair", name)),
                ...backfills.map((name) => task("backfill", name)),
              )
            : note("No eligible repairs or default backfills for this revision."),
      ],
      [
        cancel,
        ...(pending || restricted
          ? []
          : [button("Review statistics", null, () => check("maintain"), "primary")]),
      ],
    );
  }
  function confirm(plan) {
    const { kind, target, count, existing, tables, batch } = plan;
    const stats = kind === "maintain";
    const projection = kind === "repair" && !target.includes(".");
    const backfill = kind === "backfill";
    const heading = stats
      ? "Refresh database statistics"
      : projection
        ? "Rebuild projection"
        : backfill
          ? "Backfill missing values"
          : "Repair missing links";
    const consequence = stats
      ? "Update query statistics and refresh any listed summary views. Business records stay unchanged."
      : projection
        ? "Replace the derived rows with the current source view. The source records stay unchanged."
        : backfill
          ? "Fill missing keys with the declared default. Existing values and explicit nulls stay unchanged."
          : "Clear optional links whose target is missing. The records remain in place. Each change is audited.";
    const description = [
      scope(plan.database),
      el("p", { class: "care-target" }, text(target)),
      stats
        ? list(...tables.map((name) => el("li", {}, el("code", {}, name))))
        : projection
          ? counts(fact("Current rows", existing), fact("Replacement rows", count))
          : counts(fact("Affected records", count), fact("Batch limit", batch)),
      note(consequence),
    ];
    const back = button("Back", null, () =>
      guard(() => {
        edit("", false);
        inspect();
      }),
    );
    if (!plan.id)
      return show(
        heading,
        [
          ...description,
          note(
            plan.restricted ? "This connection does not allow changes." : "Nothing to change in this batch.",
          ),
        ],
        [back, cancel],
      );
    const original = actor();
    const operator = input(original, { maxlength: 128, required: "", autocomplete: "off", oninput: update });
    const hint = el("p", { class: "care-note", id: "db-care-operator-hint", role: "status" });
    operator.setAttribute("aria-describedby", hint.id);
    const backup = checkbox("I have a backup and paused writes", false, update, true);
    const verb = stats
      ? "Refresh statistics"
      : projection
        ? "Rebuild projection"
        : backfill
          ? "Fill " + units(count, "value")
          : "Clear " + units(count, "link");
    const submit = button(
      verb,
      null,
      () => {
        if (submit.disabled) return;
        edit(operator.value, false);
        write(plan.id, kind, null, count, plan);
      },
      kind === "repair" ? "danger" : "primary",
    );
    function update() {
      const confirmed = backup.querySelector("input").checked;
      edit(operator.value, operator.value !== original || confirmed);
      const invalid = !/^[a-z0-9_.@-]{1,128}$/i.test(operator.value);
      const warn = !!operator.value && invalid;
      if (warn) operator.setAttribute("aria-invalid", "true");
      else operator.removeAttribute("aria-invalid");
      hint.textContent = warn ? "Use letters, digits, periods, underscores, @ or hyphens." : "";
      submit.disabled = invalid || !confirmed;
    }
    submit.disabled = true;
    show(heading, [...description, label("Operator ID", operator), hint, backup], [back, submit]);
  }
  return inspect;
}
