import { el, modal, button, action, label, input, icon, guardDialog } from "./ui.js";
import { designBytes, databases } from "./design.mjs";
import { stageImport, combineDesigns, maxDesigns } from "./design-import.mjs";
import { setupEnvironments, setupTasks } from "./project-model.mjs";

const text = (value) => el("strong", {}, value);
const hint = (value) => el("p", { class: "domain-note" }, value);
const block = (...rows) => el("div", { class: "wf-block" }, ...rows);
const stack = (...rows) => el("div", { class: "wf-layout" }, ...rows);
const count = (number, word) => number + " " + word + (number === 1 ? "" : "s");
const summary = (service) =>
  (service.runtime === "go" ? "Go" : "Node.js") +
  " · " +
  databases[service.database] +
  " · " +
  count(service.modules.length, "module");
const disclosure = (name, ...rows) =>
  el("details", { class: "wf-details" }, el("summary", {}, name, icon("down")), stack(...rows));

export function importDialog({ signal, save }) {
  const entries = [];
  const aliases = new Map();
  let primary,
    proposal,
    step = 0,
    busy = false,
    finished = false;
  const choices = el("input", { type: "file", multiple: "", accept: ".json,application/json", hidden: "" });
  const add = button("Choose designs", "folder", () => choices.click());
  const title = input("", { maxlength: 120, required: "" });
  const content = stack();
  const progress = el("p", { role: "status", tabindex: "-1", hidden: "" });
  const error = el("p", { role: "alert", tabindex: "-1", hidden: "" });
  const body = el("div", { class: "body" }, stack(content, progress, error));
  const next = el("button", { type: "submit", class: "primary" });
  const back = button("Back", null, () => show(step - 1));
  const cancel = button("Cancel", null, () => leave());
  const form = el("form", {}, body, choices, el("footer", {}, cancel, back, next));
  const dialog = modal("Combine designs", form);
  dialog.classList.add("domain-form", "domain-drawer");
  const active = () => dialog.open && !signal.aborted;
  const leave = guardDialog(
    dialog,
    () => "the combined workspace",
    () => !finished && entries.length > 0,
    () => busy,
  );
  const close = () => dialog.close();
  signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener("close", () => signal.removeEventListener("abort", close), { once: true });
  const focus = (node) => {
    if (active()) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "nearest" });
    }
  };
  const report = (message = "") => {
    error.textContent = message;
    error.hidden = !message;
    if (message) focus(error);
  };
  const loading = (message = "") => {
    busy = !!message;
    form.setAttribute("aria-busy", String(busy));
    for (const element of [cancel, back, dialog.querySelector("header button")]) element.disabled = busy;
    content.inert = busy;
    next.disabled = busy || (step === 0 && entries.length < 2);
    progress.textContent = message;
    progress.hidden = !message;
    if (message) focus(progress);
  };
  function primaryDesign(entry) {
    primary = entry;
    if (!title.dataset.edited)
      title.value =
        (primary?.design.architecture.project.name || "").slice(0, 110) + (primary ? " workspace" : "");
  }
  title.oninput = () => {
    title.dataset.edited = "true";
  };
  function file(entry, index) {
    const main = entry === primary;
    const select = button("Use as primary", null, () => {
      primaryDesign(entry);
      show(0);
    });
    select.setAttribute("aria-label", "Use " + entry.filename + " as primary");
    const remove = action("Remove " + entry.filename, "trash", () => {
      entries.splice(index, 1);
      for (const owner of entry.services) aliases.delete(owner.id);
      if (main) primaryDesign(entries[0]);
      show(0);
      focus(add);
    });
    return block(
      el("div", { class: "wf-controls" }, text(entry.filename), remove),
      hint(entry.design.architecture.project.name + " · JSON · " + entry.bytes.toLocaleString() + " bytes"),
      ...entry.defaults.map(value => hint("Default · " + value)),
      hint(
        count(entry.services.length, "service") +
          " · " +
          count(entry.design.modules.length, "module") +
          (entry.services.some((s) => s.identity) ? " · Owns identity" : ""),
      ),
      main ? text("Primary design") : select,
    );
  }
  function choose() {
    content.replaceChildren(
      text("1 of 3 · Select designs"),
      hint(
        "Choose two or more Kimepop design files in JSON format, up to 16 MiB in total. Files stay in this browser.",
      ),
      add,
      entries.length
        ? hint(
            "The primary design supplies the main service, version and description. If one project manages identity, choose that project as primary.",
          )
        : hint("Your original files, drafts and source folders stay unchanged."),
      ...entries.map(file),
    );
    next.textContent = "Continue";
    proposal = undefined;
    focus(add);
  }
  function names() {
    content.replaceChildren(
      text("2 of 3 · Name the workspace"),
      label("Workspace name", title),
      hint(
        "Choose unique service names. Keep names used by a contract. Each service keeps its runtime, database and module identities.",
      ),
    );
    for (const entry of entries)
      for (const service of entry.services) {
        const name = input(aliases.get(service.id) ?? service.name, {
          required: "",
          "aria-label": "Service name for " + service.name + " in " + entry.filename,
        });
        name.oninput = () => aliases.set(service.id, name.value);
        const note = summary(service) + (service.identity ? " · Owns identity" : "");
        content.append(
          block(
            text(entry.filename),
            hint(note),
            service.dedicated
              ? hint("Reserved service · identity")
              : label("Service name · " + service.name, name),
          ),
        );
      }
    next.textContent = "Review import";
    proposal = undefined;
    focus(title);
  }
  function review() {
    const data = combineDesigns(entries, {
      primary: primary.design.architecture.project.id,
      name: title.value.trim(),
      names: Object.fromEntries([...aliases].map(([key, value]) => [key, value.trim()])),
    });
    const { services, duplicates, design } = data;
    const owner = services.find((s) => s.identity);
    const a = design.architecture;
    const byId = new Map(a.services.map(entry => [entry.id, entry]));
    const setup = s => {
      const plan = byId.get(s.id)?.setup;
      if (!plan) return [];
      return [disclosure(
        "Portable setup for " + s.name,
        hint("Generator · " + plan.generator + " · " + databases[plan.database]),
        ...plan.environments.map(p => hint([setupEnvironments[p.name],...p.settings,...p.checks.map(task => setupTasks[task])].join(" · "))),
        hint("Setting names and test tasks only. Configure values and run tests separately."),
      )];
    };
    const summaryTitle = el("strong", { tabindex: "-1" }, "3 of 3 · Review " + a.project.name);
    content.replaceChildren(
      summaryTitle,
      text(
        count(entries.length, "design") +
          " → " +
          count(services.length, "service") +
          " · " +
          count(design.modules.length, "module"),
      ),
      hint(
        "Identity · " +
          (owner
            ? owner.name + " (" + (design.iam === "standalone" ? "standalone" : "embedded") + ")"
            : "External provider"),
      ),
      hint(
        "Each service gets a unique local port on generation. This draft does not start servers or connect to databases.",
      ),
      ...entries.flatMap(entry => entry.defaults.map(value => hint(entry.filename + " · Default · " + value))),
      ...(a.requirements.some(r=>r.test)
        ? [hint("Saved API tests stay in their original library. Review the links and rerun tests after import.")]
        : []),
      ...services.map((s) =>
        block(
          text(
            (s.name === s.original ? "" : s.original + " → ") +
              s.name +
              (byId.get(s.id)?.archived ? " · Archived" : ""),
          ),
          hint(summary(s)),
          hint("Local port · " + (s.oldPort && s.oldPort !== s.port ? s.oldPort + " → " : "") + s.port),
          ...setup(s),
          s.modules.length
            ? disclosure("Modules in " + s.name, hint(s.modules.join(", ")))
            : hint("Identity service"),
        ),
      ),
      ...(duplicates.length
        ? [
            disclosure(
              "Same module name in different services",
              ...duplicates.map(([name, services]) => hint(name + " · " + services.join(", "))),
            ),
          ]
        : []),
      disclosure(
        "What the new draft includes",
        hint("Main folder · " + design.name + " · Version " + a.project.version),
        hint(
          count(a.requirements.length, "requirement") +
            " · " +
            count(a.relations?.length || 0, "documented relationship") +
            " · " +
            count(a.integrations.length, "contract"),
        ),
        ...a.integrations.map((link) =>
          hint(
            link.id +
              " v" +
              link.version +
              " · " +
              link.source +
              " → " +
              link.target +
              " · " +
              (link.enabled ? "Enabled" : "Disabled"),
          ),
        ),
        hint(
          "The draft keeps service labels, owners, module IDs, field IDs and lifecycle settings. Imported diagrams are stacked below the primary layout.",
        ),
        hint(
          "Only the primary project's version and description carry over. Original files remain unchanged. Source code, records, accounts and credentials stay outside the draft.",
        ),
      ),
      hint("This creates one browser draft. To undo the import, delete that draft in Projects."),
    );
    next.textContent = "Create draft";
    proposal = data.design;
    focus(summaryTitle);
  }
  function show(number) {
    if (busy || !active()) return;
    report();
    [choose, names, review][number]();
    step = number;
    back.hidden = step === 0;
    body.scrollTop = 0;
    loading();
  }
  choices.onchange = async () => {
    const incoming = Array.from(choices.files);
    choices.value = "";
    if (!incoming.length || busy || !active() || step !== 0) return;
    const issues = [];
    report();
    loading("Checking files in this browser…");
    try {
      let bytes = entries.reduce((n, r) => n + r.bytes, 0);
      if (incoming.length + entries.length > maxDesigns)
        issues.push("There are not enough local ports for these services.");
      else
        for (const file of incoming) {
          try {
            if (!/\.json$/i.test(file.name)) throw Error("Choose a JSON design file.");
            if (entries.some((r) => r.filename === file.name))
              throw Error("Use a distinct file name for each design.");
            if (bytes + file.size > designBytes) throw Error("Choose design files up to 16 MiB in total.");
            const entry = stageImport(await file.text());
            if (!active()) return;
            if (
              entries.some((r) => r.design.architecture.project.id === entry.design.architecture.project.id)
            )
              throw Error("This project is already selected.");
            bytes += file.size;
            entries.push({ ...entry, filename: file.name, bytes: file.size });
            if (!primary) primaryDesign(entries[0]);
          } catch (error) {
            issues.push(
              file.name +
                " · " +
                (error instanceof TypeError
                  ? "Could not read this design. Check its saved format."
                  : error.message),
            );
          }
        }
    } finally {
      if (active()) {
        loading();
        show(0);
        report(issues.join(" "));
      }
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!active() || busy) return;
    try {
      if (step < 2) return show(step + 1);
      report();
      loading("Saving the reviewed draft…");
      const url = await save(proposal);
      if (!active()) return;
      finished = true;
      dialog.close();
      location.assign(url);
    } catch (error) {
      if (active()) {
        loading();
        report(error.message);
      }
    }
  };
  show(0);
}
