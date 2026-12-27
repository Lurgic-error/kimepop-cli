import { responsiveChoices, focusChoice, button, checkbox, el, icon, input, label, picker, issuerPicker, modal } from "./ui.js";
import {
  blank,
  databases,
  nodeDatabases,
  checkProject,
  projectRename,
  servicePlans,
  issuerDefault,
  checkModule,
  checkModuleGroup,
  moduleSpec,
} from "./design.mjs";
import { newDraft } from "./project-switcher.js";

const platform = (d) => (d.runtime === "go" ? "Go" : "Node.js");
const selectedDatabase = (d) => (d.runtime === "go" ? d.database : d.nodeDatabase);
const providers = {
  none: ["External", "Connect an existing identity provider. No accounts will be created here."],
  embedded: ["Embedded", "Keep users, roles and sign-in in this service."],
  standalone: ["Standalone", "Run identity as a separate service with its own database."],
};
const notes = {
  sqlite: "A local file. No database server is needed.",
  postgres: "A PostgreSQL server is required when you run the project.",
  mongodb: "Use a replica set for transactions.",
  mysql: "Use a MySQL database with InnoDB tables.",
  oracle: "Use a separate identity service or an external provider.",
  sqlserver: "Use a separate identity service or an external provider.",
};

export function projectForm(ctx) {
  const { root, signal, design, view, workspace } = ctx;
  const sibling = view === "new-sibling",
    fresh = view === "new-project" || sibling;
  if ((workspace && !fresh) || (!workspace && sibling)) {
    root.append(
      el(
        "p",
        { role: "alert" },
        sibling
          ? "Open a project folder to add an independent service."
          : "Use Project tools to manage an existing project.",
      ),
      button("Overview", "home", ctx.home),
    );
    return;
  }
  const draft = fresh ? { ...blank(), runtime: design.runtime } : structuredClone(design);
  if (sibling) {
    // Prefer the parent's engine even after a runtime switch, when both support it.
    const db = selectedDatabase(design);
    Object.assign(draft, {
      database: Object.hasOwn(databases, db) ? db : design.database,
      nodeDatabase: Object.hasOwn(nodeDatabases, db) ? db : design.nodeDatabase,
      enterprise: design.enterprise,
    });
  }
  let firstModule = "",
    step = 0,
    finished = false;
  const snapshot = () => JSON.stringify([draft, firstModule]);
  const initial = snapshot();
  const dirty = () => !finished && initial !== snapshot();
  ctx.guard(dirty, () => {
    finished = true;
  });
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (dirty()) e.preventDefault();
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        document.querySelector("dialog[open], .options, :popover-open") ||
        signal.aborted ||
        finished
      )
        return;
      e.preventDefault();
      ctx.cancel();
    },
    { signal },
  );
  const form = el("form", { class: "resource-create project-form", novalidate: "" });
  const feedback = el("p", {
    role: "alert",
    class: "project-feedback",
    tabindex: -1,
    id: "project-form-error",
  });
  const content = el("div", { class: "pf-body" });
  const projectName = input(draft.name, {
    required: "",
    placeholder: sibling ? "shipping" : "catalog-api",
    id: "pf-name",
    "aria-label": sibling ? "Service name" : "Project name",
    "aria-describedby": "pf-names",
    oninput: (e) => {
      draft.name = e.target.value;
      clearError();
    },
  });
  const first = input("", {
    required: "",
    placeholder: "shipment",
    id: "pf-module",
    oninput: (e) => {
      firstModule = e.target.value;
      clearError();
    },
  });
  function clearError() {
    feedback.textContent = "";
    for (const el of form.querySelectorAll("[aria-invalid]")) {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-errormessage");
    }
  }
  function error(message, target = feedback) {
    feedback.textContent = message;
    if (target !== feedback) {
      target.setAttribute("aria-invalid", "true");
      target.setAttribute("aria-errormessage", feedback.id);
    }
    target.focus();
    target.scrollIntoView({ block: "nearest" });
  }
  function refresh(selector) {
    render(false);
    const el = form.querySelector(selector);
    if (el?.matches(".choice-group")) focusChoice(el);
    else el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }
  function basics() {
    const runtime = ctx.runtimeSwitch(draft, () => {
      if (draft.runtime === "node") draft.enterprise = false;
      refresh(".pf-body .switch");
    });
    const db = selectedDatabase(draft);
    const databasesForRuntime =
      draft.runtime === "node"
        ? nodeDatabases
        : draft.enterprise
          ? { postgres: databases.postgres, sqlite: databases.sqlite }
          : databases;
    const select = picker("Database", databasesForRuntime, db, (value) => {
      draft[draft.runtime === "go" ? "database" : "nodeDatabase"] = value;
      refresh('[aria-label^="Database · "]');
    });
    const project = label(sibling ? "Service name" : "Project name", projectName);
    project.append(el("small", { id: "pf-names" }, "Use letters, numbers and hyphens. Start with a letter."));
    const runtimeChoice = el("div", { class: "control" }, "Runtime", runtime);
    const database = label("Database", select);
    database.append(el("small", {}, notes[db]));
    content.replaceChildren(
      ...(sibling
        ? [
            el(
              "p",
              { class: "wb-hint" },
              "This creates a separate draft. " + design.name + " and its database stay unchanged.",
            ),
          ]
        : []),
      el("div", { class: "pf-row" }, project, sibling ? label("First module", first) : null),
      el("div", { class: "pf-row" }, sibling && design.enterprise ? null : runtimeChoice, database),
    );
    if (draft.runtime === "go" && !(sibling && design.enterprise)) {
      const enterprise = checkbox(
        "Enterprise profile",
        draft.enterprise,
        (checked) => {
          if (checked && draft.iam) {
            enterprise.querySelector("input").checked = false;
            return error("Choose External under Identity before enabling enterprise access.");
          }
          draft.enterprise = checked;
          refresh('.pf-body input[type="checkbox"]');
        },
        true,
      );
      content.append(
        el(
          "div",
          { class: "pf-enterprise" },
          enterprise,
          el("p", { class: "wb-hint" }, "Requires PostgreSQL or SQLite, external identity and mutual TLS."),
        ),
      );
    }
  }
  function identity() {
    const chosen = draft.iam || "none";
    const choices = el("div", {
      class: "views placement pf-identity",
      role: "group",
      "aria-label": "Identity placement",
    });
    const canEmbed = !draft.enterprise && Object.hasOwn(nodeDatabases, selectedDatabase(draft));
    const incompatible =
      (chosen === "embedded" && !canEmbed) || (chosen === "standalone" && draft.enterprise);
    // A previous step may have changed the database. Keep the old choice
    // visible for correction and leave one enabled option in the tab order.
    const focusable = incompatible ? "none" : chosen;
    for (const [key, [title]] of Object.entries(providers)) {
      const b = button(title, null, () => {
        if (key !== "standalone") {
          delete draft.iamRuntime;
          delete draft.iamDatabase;
        }
        if (key === "none") delete draft.iam;
        else draft.iam = key;
        refresh(".pf-identity");
      });
      b.disabled = (key === "embedded" && !canEmbed) || (key === "standalone" && draft.enterprise);
      b.tabIndex = focusable === key ? 0 : -1;
      b.setAttribute("aria-pressed", String(chosen === key));
      b.onkeydown = (e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const options = [...choices.querySelectorAll("button[aria-pressed]:enabled")];
        const i = options.indexOf(b);
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? options.length - 1
              : (i + (["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1) + options.length) %
                options.length;
        options[next]?.click();
      };
      choices.append(b);
    }
    content.replaceChildren(
      el("div", { class: "control" }, "Identity and access management", responsiveChoices(choices)),
      el(
        "p",
        { class: "wb-hint" },
        incompatible
          ? "Choose another identity option or change your project settings."
          : providers[chosen][1],
        draft.enterprise
          ? " Enterprise projects use external identity."
          : !canEmbed
            ? " Embedded identity requires PostgreSQL, SQLite, MySQL or MongoDB."
            : "",
      ),
    );
    if (draft.iam === "standalone") {
      const runtime = draft.iamRuntime || draft.runtime;
      const engine = draft.iamDatabase || issuerDefault(runtime, selectedDatabase(draft));
      content.append(
        el(
          "div",
          { class: "pf-row" },
          issuerPicker(runtime, (value) => {
            if (value === draft.runtime) delete draft.iamRuntime;
            else draft.iamRuntime = value;
            refresh('[aria-label^="IAM runtime · "]');
          }),
          label(
            "IAM database",
            picker("IAM database", nodeDatabases, engine, (value) => {
              draft.iamDatabase = value;
              clearError();
            }),
          ),
        ),
      );
    }
    if (!incompatible && (draft.iam === "embedded" || draft.iam === "standalone"))
      content.append(
        el(
          "p",
          { class: "wb-hint" },
          "After generating the project, open the service that owns identity and choose Set up project to create the first administrator.",
        ),
      );
  }
  function candidate() {
    const next = { ...draft, name: draft.name.trim() };
    if (sibling) next.modules = [moduleSpec(firstModule.trim())];
    return next;
  }
  function review() {
    const d = candidate();
    const items = [
      [sibling ? "Service name" : "Project name", d.name],
      ...(sibling ? [["First module", d.modules[0].name]] : []),
      ["Runtime", platform(d)],
      ["Database", databases[selectedDatabase(d)]],
      ["Identity", providers[d.iam || "none"][0]],
    ];
    if (d.enterprise) items.push(["Profile", "Enterprise"]);
    if (d.iam === "standalone") {
      const runtime = d.iamRuntime || d.runtime;
      items.push(
        ["IAM runtime", platform({ runtime })],
        ["IAM database", databases[d.iamDatabase || issuerDefault(runtime, selectedDatabase(d))]],
      );
    }
    content.replaceChildren(
      el(
        "dl",
        { class: "wb-details" },
        ...items.map(([label, value]) => el("div", {}, el("dt", {}, label), el("dd", {}, value))),
      ),
      el(
        "p",
        { class: "wb-hint" },
        sibling
          ? "The new service will open in its own tab. Give it a separate database and port before starting it."
          : "This creates a separate draft in this browser. Generate the project when you’re ready to download the source code.",
      ),
    );
  }
  function reviewRename(next, revisions) {
    // Pointer activation does not focus the submitter in every browser.
    // Set the return target before the native dialog records it.
    form.querySelector('button[type="submit"]').focus({ preventScroll: true });
    const cancel = button("Cancel", null, () => dialog.close());
    const confirm = button("Rename service", null, () => {
      if (finished || signal.aborted || !dialog.open) return;
      dialog.close();
      ctx.applySettings(next);
      finished = true;
    }, "primary");
    const dialog = modal(
      "Review service rename",
      el("div", { class: "rename-preview", role: "region", "aria-label": "Contract changes", tabindex: 0 },
        el("p", { class: "rename-summary" }, "Renaming ", el("strong", {}, design.name), " to ", el("strong", {}, next.name),
          " updates " + revisions.length + (revisions.length === 1 ? " contract" : " contracts") +
          " in this draft. Regenerate the services to apply the change."),
        el("dl", { class: "wb-details" }, ...revisions.map(link =>
          el("div", {}, el("dt", {}, link.id), el("dd", {}, "v" + (link.version - 1) + " → v" + link.version)),
        )),
      ),
      el("footer", {}, cancel, confirm),
    );
    dialog.classList.add("project-rename");
    const close = () => dialog.close();
    signal.addEventListener("abort", close, { once: true });
    dialog.addEventListener("close", () => signal.removeEventListener("abort", close), { once: true });
    cancel.focus({ preventScroll: true });
  }
  function submit() {
    if (finished || signal.aborted) return;
    clearError();
    const next = candidate();
    try {
      checkProject(next);
      if (sibling) {
        if (next.name.toLowerCase() === design.name.toLowerCase())
          return error("Use a name distinct from " + design.name + ".", projectName);
        try {
          checkModule(next, next.modules[0], next.modules[0]);
        } catch (e) {
          return error(e.message, first);
        }
      }
      if (!fresh || step > 0) {
        servicePlans({ ...next, database: selectedDatabase(next) });
      }
      if (!fresh && (next.runtime !== design.runtime || selectedDatabase(next) !== selectedDatabase(design)))
        checkModuleGroup(next);
      if (fresh && step < 2) {
        step++;
        render();
        return;
      }
      if (!fresh) {
        const revisions = projectRename(design, next);
        if (revisions.length) return reviewRename(next, revisions);
        ctx.applySettings(next);
      } else if (sibling) {
        ctx.openSibling(form, next);
      } else {
        const target = newDraft(next);
        finished = true;
        location.replace(target);
      }
      finished = true;
    } catch (e) {
      const nameError = /project name/.test(e.message);
      if (nameError && step) {
        step = 0;
        render();
      }
      error(e.message, nameError ? projectName : feedback);
    }
  }
  function render(start = true) {
    clearError();
    const status = fresh
      ? el(
          "ol",
          { class: "rc-steps", "aria-label": "Project steps" },
          ...["Details", "Identity", "Review"].map((label, i) =>
            el(
              "li",
              { "aria-current": i === step ? "step" : undefined, class: i < step ? "done" : "" },
              el("span", {}, i < step ? icon("check") : i + 1),
              label,
            ),
          ),
        )
      : null;
    const title = el(
      "h2",
      { tabindex: -1 },
      step === 1
        ? "Identity & access"
        : step === 2
          ? "Review " + (sibling ? "service" : "project")
          : sibling
            ? "Service details"
            : "Project details",
    );
    const head = el(
      "header",
      {},
      el(
        "div",
        { class: "rc-heading" },
        title,
        fresh ? el("small", {}, "Step " + (step + 1) + " of 3") : null,
      ),
    );
    if (!step) basics();
    if (step === 1) identity();
    if (step === 2) review();
    if (!fresh) {
      const basics = [...content.children];
      identity();
      const identityFields = [...content.children];
      content.replaceChildren(...basics);
      content.append(el("div", { class: "pf-security" }, ...identityFields));
    }
    const apply = button(
      !fresh ? "Apply changes" : step !== 2 ? "Continue" : sibling ? "Open service draft" : "Create project",
      null,
      () => {},
      "primary",
    );
    apply.type = "submit";
    apply.append(icon(fresh && step !== 2 ? "arrow" : "check"));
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
      apply,
    );
    content.classList.toggle("pf-summary", step === 2);
    form.replaceChildren(...(status ? [status] : []), el("section", {}, head, content, feedback, footer));
    if (start) {
      root.closest("#editor").scrollTo(0, 0);
      title.focus({ preventScroll: true });
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    submit();
  };
  root.replaceChildren(form);
  render();
}
