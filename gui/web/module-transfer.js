import { el, modal, button, label, input, picker, guardDialog, icon } from "./ui.js";
import { databases, projectModel } from "./design.mjs";
import { reviewTransfer } from "./module-transfer.mjs";

const note = (value) => el("p", {}, value);
const text = (value) => el("strong", {}, value);
const details = (label, content) =>
  el(
    "details",
    { class: "wf-details" },
    el("summary", {}, label, icon("down")),
    el("div", { class: "wf-layout" }, ...content),
  );
const stack = (...children) => el("div", { class: "wf-layout" }, ...children);
const service = (s) =>
  s.name + " · " + (s.runtime === "go" ? "Go" : "Node.js") + " · " + databases[s.database];
const count = (n, word) => n + " " + word + (n === 1 ? "" : "s");

export function transferGuide(plan) {
  const { source, destination, names, copy, contracts = [], internal = [], kept = [] } = plan;
  return stack(
    plan.rollback
      ? note(
          "Restore the previous source files and module ownership from the verified backup. Review any database changes separately before restarting either service.",
        )
      : null,
    el(
      "div",
      { class: "wf-block" },
      text(copy ? "Original service" : "Current owner"),
      note(service(source)),
      text(copy ? "Copy to" : "New owner"),
      note(service(destination)),
      text(count(names.length, "module") + (plan.counts ? " · " + count(plan.counts.fields, "field") : "")),
      note(names.join(", ")),
    ),
    plan.create
      ? note("The new service uses the source service’s runtime and database type. It has its own storage.")
      : null,
    plan.removesService ? note("The empty service " + source.name + " will leave the next export.") : null,
    source.runtime !== destination.runtime || source.database !== destination.database
      ? note(
          "The runtime or database changes. Verify validation, storage and permissions with the destination’s generated tests before cutover.",
        )
      : null,
    internal.length ? note("Relationships to keep · " + internal.join(", ")) : null,
    kept.length ? note("References staying in " + source.name + " · " + kept.join(", ")) : null,
    contracts.length ? note("Bindings staying with the original · " + contracts.join(", ")) : null,
    note(
      copy
        ? "Only business module definitions are copied. Accounts, grants, service connections and records stay with the original."
        : "Review callers and permission assignments separately. No stored records, credentials or access grants move.",
    ),
    details("Data and rollback plan", [
      text("Before switching callers"),
      note(
        "Back up " +
          source.name +
          " and " +
          destination.name +
          ". Inspect both migration plans. Prepare the destination schema and indexes first.",
      ),
      text("Verify the data"),
      note(
        "Pause writes. Transfer only approved records through the owning services. Keep IDs, tenant scope, versions and parent links. Reconcile counts, required values and sequence counters before changing callers.",
      ),
      text("Rollback"),
      note(
        "Retain the original source and backups. If checks fail, stop destination writes, reconcile any new records and restore callers to " +
          source.name +
          ". Restore the previous design or source backup before regenerating.",
      ),
    ]),
  );
}

// Keep an immutable, scoped snapshot from review to confirmation. A delayed
// render or another editor must not retarget a decision to a new project.
export function transferDialog({ design, source, module, active, apply }) {
  const all = !module;
  const targetChoices = projectModel
    .ownersOf(design)
    .filter((s) => s.name !== source && !(design.iam === "standalone" && s.name === "identity"));
  const create = ":new";
  const current = JSON.stringify(design);
  let copy = all,
    target = all ? create : targetChoices[0]?.name || create;
  let reviewed;
  const newService = input("", { maxlength: 63, placeholder: "e.g. purchasing" });
  const prefix = input("", { maxlength: 62, placeholder: "Optional, e.g. billing" });
  const destination = label(
    "Destination",
    picker(
      "Destination",
      { ...Object.fromEntries(targetChoices.map((s) => [s.name, s.name])), [create]: "New service" },
      target,
      (v) => {
        target = v;
        refresh();
      },
    ),
  );
  const operation = label(
    "Action",
    picker("Action", { move: "Move", copy: "Copy" }, copy ? "copy" : "move", (v) => {
      copy = v === "copy";
      refresh();
    }),
  );
  const serviceName = label("New service name", newService);
  const prefixLabel = label("Name prefix", prefix);
  const explain = note("");
  const body = el("div", { class: "body" });
  const error = el("p", { role: "alert", tabindex: -1 });
  const action = el("button", { type: "submit", class: "primary" });
  const back = button("Back", null, () => {
    reviewed = null;
    settings();
  });
  const cancel = button("Cancel", null, () => leave());
  const form = el("form", {}, body, el("footer", {}, cancel, back, action));
  const dialog = modal(all ? "Duplicate service" : "Move or copy", form);
  dialog.classList.add("domain-form", "domain-drawer");
  const state = () => JSON.stringify([copy, target, newService.value, prefix.value]);
  const opened = state();
  const leave = guardDialog(
    dialog,
    () => (all ? source : module + " in " + source),
    () => state() !== opened,
  );
  function refresh() {
    prefixLabel.hidden = !copy;
    serviceName.hidden = target !== create;
    action.textContent = copy ? "Review copy" : "Review move";
    explain.textContent = copy
      ? "Create independent definitions. Use a prefix to give the copies distinct module and permission names."
      : "Child modules move with their parent. The next step checks references and service compatibility.";
    error.textContent = "";
  }
  function settings() {
    refresh();
    cancel.hidden = false;
    back.hidden = true;
    body.replaceChildren(
      stack(
        text((all ? "Business modules in " : "") + source + (all ? "" : " / " + module)),
        all ? null : operation,
        all || !targetChoices.length ? null : destination,
        serviceName,
        prefixLabel,
        explain,
        note("Draft only. This does not change existing source files or database records."),
        error,
      ),
    );
    (target === create ? newService : operation.querySelector("button")).focus();
  }
  function stillCurrent() {
    if (!active() || JSON.stringify(design) !== current)
      throw Error("This design changed. Close the review and reopen the module from the current project.");
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      stillCurrent();
      if (reviewed) {
        apply(reviewed);
        dialog.close();
        return;
      }
      reviewed = reviewTransfer(design, {
        source,
        target: target === create ? newService.value.trim() : target,
        module,
        copy,
        create: target === create,
        prefix: copy ? prefix.value.trim() : "",
      });
      cancel.hidden = true;
      back.hidden = false;
      action.textContent = (copy ? "Copy " : "Move ") + count(reviewed.names.length, "module");
      const heading = el("strong", { tabindex: -1 }, "Review " + (copy ? "copy" : "move"));
      error.textContent = "";
      body.replaceChildren(stack(heading, transferGuide(reviewed), error));
      body.scrollTop = 0;
      heading.focus({ preventScroll: true });
    } catch (e) {
      error.textContent = e.message;
      error.focus();
    }
  };
  settings();
}

export function sourceTransferDialog({ source, targets, previous, review }) {
  let module = previous?.module || source.owns.find((name) => !name.includes("/"));
  let target = previous?.target || targets[0].name;
  const choose = (name, options, selected, change) =>
    label(name, picker(name, Object.fromEntries(options.map((n) => [n, n])), selected, change));
  const message = el("p", { role: "status", tabindex: -1 });
  const error = el("p", { role: "alert", tabindex: -1 });
  const form = el(
    "form",
    {},
    el(
      "div",
      { class: "body" },
      stack(
        text(service(source)),
        choose(
          "Module",
          source.owns.filter((n) => !n.includes("/")),
          module,
          (v) => (module = v),
        ),
        choose(
          "Destination",
          targets.map((t) => t.name),
          target,
          (v) => (target = v),
        ),
        note(
          "Move the selected module and its children between compatible services. Review a private copy of both projects before changing any files.",
        ),
        note(
          "Existing database records stay in place. A separate migration and rollback plan is required before deployment.",
        ),
        error,
      ),
    ),
    el(
      "footer",
      {},
      button("Cancel", null, () => leave()),
      el("button", { type: "submit", class: "primary" }, "Review transfer"),
    ),
  );
  const dialog = modal("Move module", form, message);
  dialog.classList.add("domain-form", "workspace-prompt");
  const initial = { module, target };
  const leave = guardDialog(
    dialog,
    () => source.name + " module transfer",
    () => initial.module !== module || initial.target !== target,
    () => form.inert,
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    error.textContent = "";
    message.hidden = false;
    message.className = "body";
    message.textContent = "Checking both services, references and authored files…";
    message.focus();
    try {
      await review(
        { operation: "move-module", source: source.name, target, module },
        form,
        error,
        transferGuide,
      );
    } finally {
      message.hidden = true;
      if (dialog.open && error.textContent) error.focus();
    }
  };
  message.hidden = true;
  form.querySelector(".picker")?.focus();
}
