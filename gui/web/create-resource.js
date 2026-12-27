import {
  canAddField,
  checkModule,
  checkPlacement,
  databases,
  field,
  moduleNaming,
  moduleSpec,
  parentChoices,
  nodeDatabases,
  plan,
  projectModel,
  pruneProfiles,
  serviceDesign,
  types,
} from "./design.mjs";
import { action, button, checkbox, el, icon, input, label, modal, picker } from "./ui.js";
import { pluralControl } from "./schema.js";

// Keep the first pass small. Types with nested settings, references or
// storage policies are configured in the full field editor after creation.
const simpleTypes = Object.fromEntries(
  [
    "string",
    "text",
    "number",
    "integer",
    "boolean",
    "email",
    "phone",
    "url",
    "date",
    "dateOnly",
    "timestamp",
    "uuid",
  ].map((type) => [type, type]),
);
const runtimes = { go: "Go", node: "Node.js" };
const databaseOf = (d) => databases[d.runtime === "node" ? d.nodeDatabase : d.database];

const pair = (...children) => el("div", { class: "rc-pair" }, ...children);
const hint = (text) => el("p", { class: "rc-hint" }, text);

export function createResource(ctx) {
  const { design, workspace, root, signal } = ctx;
  const service = ctx.view === "create-service";
  const resource = service ? "service" : "module";
  const params = new URLSearchParams(location.search);
  const owners = [...new Set(design.modules.map((m) => m.service).filter(Boolean))];

  const fixedOwner = params.get("owner");
  const fixedParent = params.get("parent");
  const parents = parentChoices(design, m => !(workspace && m.domain === "iam") &&
    (!fixedOwner || (m.service || design.name) === fixedOwner));
  const selectedParent = parents.get(fixedParent);
  const invalid =
    ["view", "owner", "parent"].some((key) => params.getAll(key).length > 1) ||
    params.has("module") ||
    (service && (fixedOwner !== null || fixedParent !== null)) ||
    fixedOwner === "" ||
    (fixedParent !== null && selectedParent?.name !== fixedParent) ||
    (fixedOwner !== null && fixedOwner !== design.name && (workspace || !owners.includes(fixedOwner))) ||
    (selectedParent && fixedOwner !== null && (selectedParent.service || design.name) !== fixedOwner) ||
    workspace?.deployment ||
    (service && workspace);
  if (invalid) {
    root.replaceChildren(
      el(
        "section",
        { class: "body" },
        el("p", { role: "alert" }, "Unknown or ambiguous service or parent module."),
        button("Go back", null, ctx.cancel),
      ),
    );
    return;
  }
  const draft = {
    name: "",
    singular: "",
    plural: "",
    domain: "",
    service: "",
    placement: service ? "new" : fixedOwner && fixedOwner !== design.name ? "in:" + fixedOwner : "primary",
    parent: fixedParent || "",
    runtime: "inherit",
    go: design.database,
    node: design.nodeDatabase,
    fields: [],
  };
  let step = 0,
    finished = false;
  const original = JSON.stringify(draft);
  const dirty = () => !finished && JSON.stringify(draft) !== original;
  ctx.guard(dirty, () => {
    finished = true;
  });
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (dirty()) event.preventDefault();
    },
    { signal },
  );
  const form = el("form", {
    class: "resource-create",
    novalidate: "",
    "aria-label": service ? "Create service" : "Add module",
    onsubmit: (event) => {
      event.preventDefault();
      forward();
    },
  });
  root.replaceChildren(form);
  form.onkeydown = (event) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !document.querySelector("dialog[open],.options")
    ) {
      event.preventDefault();
      ctx.cancel();
    }
  };

  const createsService = () => !draft.parent && draft.placement === "new";
  const owner = () =>
    draft.parent
      ? parents.get(draft.parent).service
      : createsService()
        ? draft.service.trim()
        : draft.placement.startsWith("in:")
          ? draft.placement.slice(3)
          : undefined;
  const status = el("span", { class: "rc-status" }, "Unsaved changes");
  const error = el("p", { id: "rc-error", role: "alert", tabindex: -1 });
  function clearError() {
    status.hidden = !dirty();
    error.textContent = "";
    for (const control of form.querySelectorAll("[aria-invalid]")) {
      control.removeAttribute("aria-invalid");
      control.removeAttribute("aria-errormessage");
    }
  }
  function invalidInput(message, key, at = 0) {
    throw Object.assign(Error(message), { key, at });
  }
  function candidate(includeFields) {
    const m = {
      ...moduleSpec((draft.parent ? parents.get(draft.parent).name + "/" : "") + draft.name.trim()),
      ...(draft.singular.trim() ? { singular: draft.singular.trim() } : {}),
      ...(draft.plural.trim() ? { plural: draft.plural.trim() } : {}),
      domain: draft.domain.trim(),
    };
    const next = { ...design, modules: [...design.modules] };
    if (createsService()) {
      const name = owner();
      if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(name) || name.toLowerCase() === design.name.toLowerCase())
        invalidInput(
          "Enter a distinct service name starting with a letter. Use letters, digits or hyphens.",
          "service",
        );
      if (owners.some((s) => s.toLowerCase() === name.toLowerCase()))
        invalidInput("This service already exists. Choose Add module to use it.", "service");
      if (design.iam === "standalone" && name.toLowerCase() === "identity")
        invalidInput("The standalone identity service reserves the name identity.", "service");
      if (draft.runtime !== "inherit") {
        next.serviceProfiles = [
          ...(design.serviceProfiles || []),
          { name, runtime: draft.runtime, database: draft[draft.runtime] },
        ];
      }
    }
    if (owner()) m.service = owner();
    if (!draft.name.trim())
      invalidInput(service ? "Name the first module for this service." : "Enter a module name.", "name");
    if (draft.name.includes("/")) invalidInput("Choose the parent separately.", "name");
    if (m.domain && (!/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(m.domain) || m.domain === "iam"))
      invalidInput(
        m.domain === "iam"
          ? "IAM manages its own modules. Choose another domain."
          : "Start the domain with a letter and use letters or digits.",
        "domain",
      );
    try {
      checkModule(next, m);
      if (!workspace) checkPlacement(next, null, m);
    } catch (e) {
      invalidInput(e.message, /plural/i.test(e.message) && (m.plural || m.singular) ? "plural" :
        /singular/i.test(e.message) && m.singular ? "singular" : "name");
    }
    next.modules.push(m);
    if (includeFields) {
      m.fields = draft.fields.map((f) => ({ ...f, name: f.name.trim() }));
      // Validate the proposed module with its own profile and parent, without
      // blocking creation on an unrelated in-progress module elsewhere.
      const local = {
        ...next,
        // The local plan needs each ancestor, in the same service.
        architecture: undefined,
        modules: [...next.modules.filter(p => p.service === m.service && m.name.startsWith(p.name + "/"))
          .map(p => ({ ...moduleSpec(p.name), service: m.service, singular: p.singular,
            generatedId:p.generatedId, plural:p.plural })), m],
      };
      pruneProfiles(local);
      try {
        plan(local);
      } catch (e) {
        const index = m.fields.indexOf(e.field);
        invalidInput(e.message, index < 0 ? "" : "field-" + index, 1);
      }
      if (next.architecture) {
        if (!projectModel) throw Error("Restart the local builder to load the project map.");
        next.architecture = projectModel.architectureFor(next);
        projectModel.validateArchitecture(next.architecture, projectModel.ownersOf(next), next.modules, moduleNaming);
      }
    }
    return { next, m };
  }
  function forward() {
    if (finished || signal.aborted) return;
    clearError();
    try {
      const { next, m } = candidate(step > 0);
      if (step < 2) {
        step++;
        render();
      } else {
        finished = true;
        ctx.complete(next, m);
      }
    } catch (e) {
      finished = false;
      if (e.at !== undefined && e.at !== step) {
        step = e.at;
        render();
      }
      const control = e.key && form.querySelector("#rc-" + e.key);
      if (control) {
        const disclosure = control.closest("details");
        if (disclosure) disclosure.open = true;
        control.parentElement.after(error);
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-errormessage", error.id);
      } else form.querySelector("footer").before(error);
      error.textContent = e.message;
      (control || error).focus({ preventScroll: true });
      (control || error).scrollIntoView({ block: "center" });
    }
  }
  const textField = (name, key, placeholder, optional = false) => {
    const control = input(draft[key], {
      id: "rc-" + key,
      placeholder,
      required: optional ? undefined : "",
      "aria-label": name,
      oninput: (e) => {
        draft[key] = e.target.value;
        clearError();
      },
    });
    return label(name, control);
  };
  function choose(name, key, options) {
    const control = picker(name, options, draft[key], (value) => {
      draft[key] = value;
      render(key);
    });
    control.id = "rc-" + key;
    return label(name, control);
  }
  function profile() {
    if (design.enterprise) return hint("Enterprise services use the project runtime and database.");
    const runtime = choose("Service runtime", "runtime", {
      inherit: "Project default (" + runtimes[design.runtime] + ")",
      ...runtimes,
    });
    const selected = draft.runtime === "inherit" ? design.runtime : draft.runtime;
    const database = picker(
      "Service database",
      {
        ...(selected === design.runtime ? { inherit: "Project default (" + databaseOf(design) + ")" } : {}),
        ...(selected === "go" ? databases : nodeDatabases),
      },
      draft.runtime === "inherit" ? "inherit" : draft[selected],
      (value) => {
        if (value === "inherit") draft.runtime = "inherit";
        else {
          draft.runtime = selected;
          draft[selected] = value;
        }
        render("database");
      },
    );
    database.id = "rc-database";
    return pair(runtime, label("Service database", database));
  }
  function details() {
    const name = textField(service ? "First module" : "Module name", "name", "e.g. invoice");
    const plural = pluralControl(name.querySelector("input"), {
      value: draft.plural,
      singular: draft.singular,
      change: (value, singular) => {
        draft.plural = value;
        draft.singular = singular;
        clearError();
      },
    });
    const domain = textField("Domain (optional)", "domain", "e.g. sales", true);
    const serviceName = () => textField("Service name", "service", "e.g. billing");
    const body = el("div", { class: "rc-body" });
    if (service) {
      body.append(
        hint("Each service has its own database and port."),
        pair(serviceName(), name),
        plural.box,
        profile(),
        domain,
      );
    } else {
      const parent =
        !fixedParent && parents.size
          ? choose("Parent module", "parent", {
              "": "None",
              ...Object.fromEntries([...parents.keys()].map(key => [key, key])),
            })
          : null;
      const placement =
        !fixedOwner && !workspace && !draft.parent
          ? choose("Placement", "placement", {
              primary: "Module in " + design.name,
              ...Object.fromEntries(owners.map((s) => ["in:" + s, "Module in " + s])),
              new: "Independent service",
            })
          : null;
      const text = draft.parent
        ? "This child belongs to " + (owner() || design.name) + " with its parent " + draft.parent + "."
        : createsService()
          ? "Create an independent service with this module."
          : "This module belongs to " + (owner() || design.name) + ".";
      body.append(hint(text), pair(name, domain), plural.box);
      if (parent || placement) body.append(pair(placement, parent));
      if (createsService()) body.append(serviceName(), profile());
    }
    return body;
  }
  function addField() {
    draft.fields.push(field());
    render("field-" + (draft.fields.length - 1));
  }
  function removeField(index) {
    const current = draft.fields[index];
    const remove = () => {
      draft.fields.splice(index, 1);
      render(draft.fields.length ? "field-" + Math.min(index, draft.fields.length - 1) : "add");
    };
    if (JSON.stringify(current) === JSON.stringify(field())) return remove();
    const dialog = modal(
      "Remove starter field?",
      el(
        "p",
        { class: "body" },
        "Remove 1 field from " +
          draft.name.trim() +
          " · " +
          (current.name.trim() || "Field " + (index + 1)) +
          " (" +
          current.type +
          ").",
      ),
    );
    dialog.append(
      el(
        "footer",
        {},
        button("Keep field", null, () => dialog.close()),
        button(
          "Remove field",
          null,
          () => {
            dialog.close();
            remove();
          },
          "danger",
        ),
      ),
    );
  }
  function fields() {
    const body = el("div", { class: "rc-fields" });
    const intro = hint(
      "Add fields to " +
        draft.name.trim() +
        " in " +
        (owner() || design.name) +
        ", or skip this step. The field editor supports all " +
        types.length +
        " types, including objects and relationships. Each module can have 256 fields including nested properties.",
    );
    body.append(intro);
    draft.fields.forEach((f, i) => {
      const n = i + 1;
      const name = "Field name " + n;
      const type = picker("Type " + n, simpleTypes, f.type, (v) => {
        f.type = v;
        clearError();
      });
      const check = (key, text) => {
        const box = checkbox(text + " " + n, f[key], (v) => {
          f[key] = v;
          clearError();
        });
        box.append(el("span", {}, text));
        return box;
      };
      body.append(
        el(
          "div",
          { class: "rc-field", role: "group", "aria-label": "Field " + n },
          pair(
            label(
              name,
              input(f.name, {
                id: "rc-field-" + i,
                placeholder: "e.g. title",
                "aria-label": name,
                required: "",
                oninput: (e) => {
                  f.name = e.target.value;
                  clearError();
                },
              }),
            ),
            label("Type", type),
          ),
          el(
            "div",
            { class: "rc-flags" },
            check("required", "Required"),
            check("array", "Array"),
            action("Remove field " + n, "trash", () => removeField(i), "remove"),
          ),
        ),
      );
    });
    return body;
  }
  function review() {
    const { next, m } = candidate(true);
    const profile = serviceDesign(next, m);
    const list = el("dl", { class: "rc-list" });
    const row = (name, value) => list.append(el("div", {}, el("dt", {}, name), el("dd", {}, value)));
    row("Project", design.name);
    row(createsService() ? "New service" : "Service", m.service || design.name);
    row("Runtime", runtimes[profile.runtime]);
    row("Database", databaseOf(profile));
    if (m.name.includes("/")) row("Parent module", draft.parent);
    row(service ? "First module" : "Module", m.name);
    const { override } = moduleNaming(m);
    if (m.singular) {
      const { key, path } = moduleNaming(m);
      row("Singular name", m.singular);
      row("Record ID", key);
      row("Default read grant", key.slice(0, -2) + ":read");
      row("Collection", "/" + path);
    }
    if (override) row("Plural name", override);
    if (m.domain) row("Domain", m.domain);
    row("Starter fields", m.fields.length);
    for (const f of m.fields)
      row(f.name, f.type + (f.array ? "[]" : "") + " · " + (f.required ? "Required" : "Optional"));
    return el(
      "div",
      {},
      list,
      hint(
        workspace
          ? "Review changes separately to write this module to the project."
          : "This updates your design. Generate the project when you’re ready.",
      ),
    );
  }
  function render(focus) {
    clearError();
    const progress = el("ol", { class: "rc-steps", "aria-label": "Creation steps" });
    ["Details", "Starter fields", "Review"].forEach((name, i) => {
      progress.append(
        el(
          "li",
          { "aria-current": step === i ? "step" : undefined, class: i < step ? "done" : "" },
          el("span", {}, i < step ? icon("check") : i + 1),
          name,
        ),
      );
    });
    const title = el(
      "h2",
      { tabindex: -1 },
      step === 0
        ? service
          ? "Service details"
          : "Module details"
        : step === 1
          ? "Starter fields"
          : "Review " + resource,
    );
    const add = button("Add field", "plus", addField);
    add.id = "rc-add";
    add.disabled = !canAddField(draft.fields);
    const header = el(
      "header",
      {},
      el("div", { class: "rc-heading" }, title, status, el("small", {}, "Step " + (step + 1) + " of 3")),
      step === 1 ? add : null,
    );
    const commit = service ? "Create service" : createsService() ? "Add module and service" : "Add module";
    const submit = el(
      "button",
      { type: "submit", class: "primary" },
      el("span", {}, ["Continue", "Review " + resource, commit][step]),
      icon(step === 2 ? "check" : "arrow"),
    );
    const footer = el(
      "footer",
      {},
      button("Cancel", null, ctx.cancel, "plain lead"),
      step
        ? button("Back", null, () => {
            step--;
            render();
          })
        : null,
      submit,
    );
    form.replaceChildren(
      progress,
      el("section", {}, header, step === 0 ? details() : step === 1 ? fields() : review(), error, footer),
    );
    if (focus) {
      form.querySelector("#rc-" + focus)?.focus({ preventScroll: true });
      form.querySelector("#rc-" + focus)?.scrollIntoView({ block: "nearest" });
    } else {
      root.closest("#editor")?.scrollTo(0, 0);
      title.focus({ preventScroll: true });
    }
  }
  render();
}
