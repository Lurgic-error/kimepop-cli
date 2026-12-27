import {
  responsiveChoices,
  focusChoice,
  el,
  icon,
  button,
  actionContext,
  describeControl,
  input,
  panel,
  modal,
  action,
  label,
  picker,
  issuerPicker,
  isHelpShortcut,
  keyboardHelp,
} from "./ui.js";

import {
  servicePlans,
  databases,
  nodeDatabases,
  issuerDefault,
  ownsIdentity,
  readDesign,
} from "./design.mjs";
const groups = [
  [
    "Data & schema",
    "db",
    [
      ["schema", "Schema designer", "workflow"],
      ["field-rules", "Field settings", "sliders"],
      ["indexes", "Indexes", "table"],
      ["privacy", "Privacy inventory", "checklist"],
      ["connections", "Database connections", "db"],
      ["migrations", "Migrations & backfills", "sequence"],
      ["backups", "Backups & restore", "save"],
    ],
  ],
  [
    "Business logic",
    "cube",
    [
      ["numbering", "Numbering", "sequence"],
      ["workflow", "Workflows", "workflow"],
      ["rules", "Business rules", "checklist"],
      ["formulas", "Computed fields", "integer"],
      ["actions", "Business actions", "cube"],
      ["endpoints", "API endpoints", "url"],
      ["permissions", "Module permissions", "secret"],
    ],
  ],
  [
    "Identity & access",
    "encrypted",
    [
      ["services", "Service architecture", "layers"],
      ["roles", "Roles & permissions", "secret"],
      ["users", "Users & authentication", "actor"],
      ["account-policy", "Account policy", "sliders"],
      ["api-keys", "API keys", "secret"],
      ["tenants", "Tenants", "layers"],
      ["audit", "Audit log", "document"],
    ],
  ],
  [
    "API & records",
    "terminal",
    [
      ["records", "Records", "table"],
      ["api", "API testing", "terminal"],
      ["docs", "API documentation", "book"],
      ["reports", "Reports", "quantity"],
    ],
  ],
  [
    "Service operations",
    "sliders",
    [
      ["server", "Server", "terminal"],
      ["jobs", "Jobs & schedules", "timeOnly"],
      ["events", "Events & notifications", "workflow"],
      ["files", "File storage", "folder"],
    ],
  ],
  [
    "Development",
    "layers",
    [
      ["environment", "Environment", "sliders"],
      ["plugins", "Extensions", "cube"],
      ["tests", "Automated tests", "check"],
      ["releases", "Releases & deployment", "layers"],
    ],
  ],
];
const tools = groups.flatMap((g) => g[2]);
const all = [["console", "Project console", "layers"], ["fields", "Fields", "table"], ...tools];
export const titleOf = (view) => (view === "setup" ? "Set up project" : all.find((t) => t[0] === view)?.[1]);
const catalog = ["field-rules", "numbering"];
const domain = ["workflow", "rules", "formulas", "actions", "endpoints", "indexes", "permissions"];
// Domain designers always edit one module. Catalogs also have a deliberate
// project-wide view, which must remain unscoped when the user switches pages.
export function moduleScope(view, named) {
  if (domain.includes(view)) return "module";
  if (catalog.includes(view)) return named ? "module" : "catalog";
  return null;
}
const data = ["connections", "backups", "environment", "account-policy", "migrations"];
const admin = ["roles", "users", "tenants", "audit", "api", "docs", "records", "reports"];
const identityTools = groups.find(([name]) => name === "Identity & access")[2];
const keywords = {
  services:
    "iam identity access management microservice microservices placement embedded standalone issuer examples templates",
  roles: "iam rbac grants access management",
  users:
    "iam create administrator invite user login sign in accounts mfa totp authenticator passkeys webauthn sessions recovery",
  "account-policy": "iam password rules history sessions timeout authenticator mfa enrollment passkeys",
  "api-keys": "service machine credentials sign issue revoke registry Go permissions",
  tenants: "iam tenants multi-tenancy isolation deployments",
  audit: "iam immutable history archive acknowledgments",
  permissions: "permission matrix module actions",
  schema: "er erd entity relationship diagram references advanced fields",
  migrations: "csv backfill revisions rollback correction numbering reservations gapless fiscal",
  backups: "recovery snapshots",
  setup: "first administrator account getting started start application",
  server: "start stop restart run health status logs",
  records: "see browse database data rows edit entries",
  docs: "openapi swagger",
  api: "studio requests collections suites assertions authentication profiles",
  connections: "db connect profile",
  privacy: "data inventory classification personal sensitive fields review fixtures generate sample test data discover processing register anonymize release categories pseudonymize JSON files",
  "create-module": "create new model resource",
  "create-service": "new microservice",
  "new-sibling": "new microservice",
  "project-settings": "configuration",
  "module-config": "configuration settings",
  environment: "variables configuration secrets policy",
  plugins: "plugins",
  workflow: "transitions statuses",
  rules: "rules conditions approvals policy validation",
  actions: "custom events",
  indexes: "unique composite",
  jobs: "background schedule timer",
  events: "notifications inbox",
  reports: "dashboard charts analytics",
  releases: "deployment packaging rollback",
  files: "storage s3 attachments",
  "field-rules":
    "field settings validators validation constraints rules default values defaults dynamic nested object properties min max unique",
  numbering:
    "number sequence counter format prefix prefixes fiscal scope reset gapless reservation reservations issue void backfill",
  fields: "data type arrays objects",
};
function matchesTool(id, text, query) {
  const haystack = [id, text, keywords[id]].join(" ").toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
export function identityMenu({ design, workspace, activeView, allowed, go, mobile, consoleButton }) {
  const id = mobile ? "menu-identity" : "rail-identity";
  const links = el("div", { id, role: "group", "aria-label": "IAM tools", class: "identity-tools" });
  const wrapper = el("div", { class: "identity-nav" });
  const trigger = button("IAM", "encrypted", () => expand(links.hidden), "identity-trigger");
  trigger.querySelector("span").setAttribute("aria-hidden", "true");
  trigger.append(actionContext("Identity & access (IAM)"));
  trigger.setAttribute("aria-controls", id);
  const owns = ownsIdentity(design, workspace);
  const mode = workspace?.membership?.invalid
    ? "Review"
    : workspace?.membership?.owner
      ? "Workspace"
      : owns
        ? "Embedded"
        : design.iam === "standalone"
          ? "Standalone"
          : "External";
  const badge = el("small", { id: id + "-mode" }, mode);
  describeControl(trigger, badge);
  trigger.append(badge, icon("down"));
  let current;
  for (const [view, name, glyph] of identityTools) {
    if (!allowed(view)) continue;
    const option = button(view === "tenants" && workspace?.deployment ? "Tenant settings" : name, glyph, () =>
      go(view),
    );
    option.dataset.returnKey = id + "-" + view;
    if (activeView === view) {
      current = option;
      consoleButton.removeAttribute("aria-current");
      option.setAttribute("aria-current", "page");
    }
    links.append(option);
  }
  function expand(open, remember = true) {
    trigger.setAttribute("aria-expanded", String(open));
    if (current && !open) trigger.setAttribute("aria-current", "location");
    else trigger.removeAttribute("aria-current");
    links.hidden = !open;
    if (remember) history.replaceState({ ...history.state, iamMenu: open }, "");
  }
  wrapper.onkeydown = (event) => {
    if (event.key === "Escape" && !links.hidden) {
      event.preventDefault();
      event.stopPropagation();
      expand(false);
      trigger.focus();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...links.querySelectorAll("button:enabled")];
    if (!items.length) return;
    const index = items.indexOf(event.target);
    if (index < 0 && event.target !== trigger) return;
    event.preventDefault();
    if (links.hidden) expand(true);
    const last = items.length - 1;
    const position = {
      ArrowDown: Math.min(index + 1, last),
      ArrowUp: index === -1 ? last : Math.max(index - 1, 0),
      Home: 0,
      End: last,
    };
    items[position[event.key]].focus();
  };
  expand(Boolean(history.state?.iamMenu), false);
  wrapper.append(trigger, links);
  return wrapper;
}

// The desktop tools expand over the editor. The mobile disclosure is part of
// the navigation dialog and stays open while the user explores that list.
function dismissIAM(event) {
  const trigger = document.querySelector('#rail .identity-trigger[aria-expanded="true"]');
  if (trigger && !trigger.closest(".identity-nav").contains(event.target)) trigger.click();
}
document.addEventListener("pointerdown", dismissIAM, true);
document.addEventListener("focusin", dismissIAM, true);
function directory(ctx) {
  const list = el("div", { class: "tool-directory" });
  const filter = input(history.state?.toolFilter || "", {
    placeholder: "Find a tool",
    "aria-label": "Find a tool",
  });
  const search = el(
    "div",
    { class: "module-filter" },
    icon("search"),
    filter,
    action("Clear search", "x", () => {
      filter.value = "";
      update();
      filter.focus();
    }),
  );
  const empty = el("p", { class: "empty", role: "status" }, "No tools match this search.");
  const sections = groups.map(([title, glyph, items]) => {
    const body = el("div", { class: "tool-links" });
    for (const [id, text, mark] of items) {
      if (!ctx.allowedView(id)) continue;
      const b = button(text, mark, () => ctx.go(id), "plain");
      b.append(icon("arrow"));
      b.dataset.view = id;
      body.append(b);
    }
    return panel(title, glyph, null, body, items === identityTools ? "IAM" : undefined);
  });
  function update() {
    history.replaceState({ ...history.state, toolFilter: filter.value }, "");
    const term = filter.value.trim().toLowerCase();
    search.lastChild.hidden = !term;
    for (const section of sections) {
      for (const b of section.querySelectorAll("button"))
        b.hidden = !matchesTool(
          b.dataset.view,
          section.querySelector("h2").textContent + " " + b.textContent,
          term,
        );
      section.hidden = !section.querySelector("button:not([hidden])");
    }
    empty.hidden = sections.some((s) => !s.hidden);
  }
  filter.oninput = update;
  filter.onkeydown = (e) => {
    if (e.key === "Enter") list.querySelector("button:not([hidden])")?.click();
    if (e.key === "Escape") search.lastChild.click();
  };
  list.append(...sections);
  ctx.root.append(search, list, empty);
  update();
}
// Use an independent slot and keep the link available if a popup is blocked.
// No current project capability or session fragment travels with the link.
export function openServiceDraft(container, draft, view = "") {
  const id = crypto.randomUUID();
  localStorage.setItem("kimepop.service." + id, JSON.stringify(draft));
  const link = el(
    "a",
    { href: "/?service=" + id + (view ? "&view=" + view : ""), target: "_blank", rel: "noopener noreferrer" },
    "Open " + draft.name + " in another tab",
  );
  container.replaceChildren(
    el(
      "div",
      { class: "body" },
      el("p", { role: "status" }, "Draft created in this browser. Save the design to keep a portable copy."),
      link,
    ),
  );
  link.click();
  link.focus();
}

export function serviceExamples() {
  const names = {
    "mixed-services": "Mixed services",
    "go-embedded": "Go with embedded IAM",
    "go-standalone": "Go with standalone IAM",
    "node-embedded": "Node.js with embedded IAM",
    "node-standalone": "Node.js with standalone IAM",
    "go-with-node-iam": "Go with Node.js IAM",
    "node-with-go-iam": "Node.js with Go IAM",
  };
  const container = el("div");
  const dialog = modal("Service examples", container);
  dialog.classList.add("domain-form", "service-examples");
  async function load() {
    container.replaceChildren(el("div", { class: "body", role: "status" }, "Loading examples…"));
    try {
      const response = await fetch("/service-examples.json");
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!dialog.open) return;
      const examples = new Map();
      for (const key of Object.keys(names)) {
        if (!Object.hasOwn(data, key)) continue;
        const draft = readDesign(JSON.stringify(data[key]));
        const database = draft.runtime === "go" ? draft.database : draft.nodeDatabase;
        examples.set(key, { draft, services: servicePlans({ ...draft, database }) });
      }
      if (!examples.size) throw Error();
      const choices = Object.fromEntries([...examples.keys()].map((key) => [key, names[key]]));
      const preview = el("div", { class: "service-list", "aria-live": "polite" });
      const error = el("p", { role: "alert", tabindex: -1 });
      let selected = examples.keys().next().value;
      function show(key) {
        selected = key;
        preview.replaceChildren();
        for (const service of examples.get(key).services) {
          const modules = service.modules.map((m) => m.name);
          if (service.iam === "embedded") modules.push("Users, roles & sessions");
          const runtime = service.runtime === "go" ? "Go" : "Node.js";
          preview.append(
            el(
              "div",
              { class: "service-row" },
              el(
                "div",
                { class: "service-summary" },
                el(
                  "span",
                  { class: "service-symbol" },
                  icon(service.iam === "embedded" ? "encrypted" : "cube"),
                ),
                el(
                  "div",
                  {},
                  el("strong", {}, service.name),
                  el(
                    "p",
                    {},
                    [runtime, databases[service.database], modules.join(", ")].filter(Boolean).join(" · "),
                  ),
                ),
              ),
            ),
          );
        }
      }
      show(selected);
      const select = picker("Example", choices, selected, show);
      function openCopy() {
        try {
          openServiceDraft(container, examples.get(selected).draft, "services");
        } catch {
          error.textContent =
            "Can’t save this copy. Check browser storage and try again. Your current project is unchanged.";
          error.focus();
        }
      }
      container.replaceChildren(
        el(
          "div",
          { class: "body" },
          label("Example", select),
          preview,
          el(
            "p",
            {},
            "Open a separate draft in a new tab. Your current project stays here. Examples contain no accounts or keys.",
          ),
          error,
        ),
        el(
          "footer",
          {},
          button("Cancel", null, () => dialog.close()),
          button("Open copy", "layers", openCopy, "primary"),
        ),
      );
      select.focus();
    } catch {
      if (!dialog.open) return;
      const retry = button("Retry", "refresh", load);
      container.replaceChildren(
        el(
          "div",
          { class: "body" },
          el("p", { role: "alert" }, "Couldn’t load the bundled service examples."),
          retry,
        ),
      );
      retry.focus();
    }
  }
  load();
}

function architecture(ctx, identityOnly = false) {
  const { root, workspace, design } = ctx;
  const go = design.runtime === "go";
  const database = go ? design.database : design.nodeDatabase;
  const embedded = ownsIdentity(design, workspace);
  const membership = workspace?.membership;
  const standalone = design.iam === "standalone";
  let issuerRuntime = workspace ? design.runtime : design.iamRuntime || design.runtime;
  let selectedDatabase = workspace ? undefined : design.iamDatabase;
  const mode = membership?.invalid
    ? "Check workspace"
    : membership?.owner
      ? "Workspace IAM"
      : embedded
        ? "Embedded IAM"
        : standalone
          ? "Standalone IAM"
          : "External identity";
  const canEmbed = !design.enterprise && Object.hasOwn(nodeDatabases, database);
  const choices = el("div", { class: "console-actions" });
  if (identityOnly) choices.append(button("Service architecture", "layers", () => ctx.go("services")));
  if (!workspace && !identityOnly) choices.append(button("Examples", "book", serviceExamples));
  if (!workspace) choices.append(button("Configure IAM", "sliders", () => ctx.configureIAM()));
  else if (membership && !embedded && !design.enterprise) {
    if (ctx.openWorkspace)
      choices.append(
        button(membership.owner ? "View IAM service" : "Open workspace", "layers", () =>
          ctx.openWorkspace(membership.owner),
        ),
      );
    choices.append(button("Sign-in settings", "sliders", () => ctx.go("environment")));
  } else if (!design.enterprise) {
    if (embedded)
      choices.append(
        button("Manage users", "actor", () => ctx.go("users")),
        button("Manage roles", "secret", () => ctx.go("roles")),
      );
    else if (canEmbed) choices.append(button("Add IAM module", "plus", () => ctx.review("add-iam")));
    if (!membership)
      choices.append(
        button(
          "Export standalone IAM",
          "download",
          () => ctx.exportIdentity(issuerRuntime, selectedDatabase),
          "primary",
        ),
      );
  } else choices.append(button("Environment", "sliders", () => ctx.go("environment")));
  const explanation = el(
    "p",
    {},
    embedded
      ? "Accounts, roles and sessions belong to " +
          design.name +
          "." +
          (workspace && !membership
            ? " Export creates a separate issuer with permission names only. Your accounts and sign-in settings stay here."
            : "")
      : standalone
        ? "A separate identity service issues tokens for applications and owns its own database."
        : design.enterprise
          ? "Enterprise projects require external identity."
          : workspace
            ? "Export a separate issuer with the saved permission names. No account data, credentials or grants are copied."
            : "Connect your own issuer. No local accounts will be created.",
  );
  if (membership && !design.enterprise) {
    if (membership.invalid)
      explanation.textContent =
        "Open the workspace folder and check services.json against this service before changing IAM.";
    else if (!embedded)
      explanation.textContent = membership.owner
        ? membership.owner +
          " manages workspace accounts. " +
          (ctx.openWorkspace ? "" : "Open the workspace folder containing services.json. ") +
          "Set up the first administrator there, then connect this service in Users & authentication."
        : "Use your external provider or open the workspace folder containing services.json and choose Set up IAM.";
  }
  const placement = el("div", {
    class: "views placement",
    role: "group",
    "aria-label": "Identity placement",
  });
  const error = el("p", { role: "alert" });
  if (!workspace && !design.enterprise) {
    const active = embedded ? "embedded" : standalone ? "standalone" : "none";
    if (!canEmbed) explanation.append(" Use PostgreSQL, SQLite, MongoDB or MySQL to embed IAM.");
    for (const [id, text] of [
      ["none", "External"],
      ["embedded", "Embedded"],
      ["standalone", "Standalone"],
    ]) {
      const choice = button(text, null, () => {
        const next = { ...design, database, iam: id };
        if (id !== "standalone") {
          delete next.iamRuntime;
          delete next.iamDatabase;
        }
        try {
          servicePlans(next);
        } catch (e) {
          error.textContent = e.message;
          return;
        }
        if (id !== "standalone") {
          delete design.iamRuntime;
          delete design.iamDatabase;
        }
        if (id === "none") delete design.iam;
        else design.iam = id;
        ctx.refresh();
        const group = document.querySelector(".placement");
        if (group) focusChoice(group);
      });
      choice.disabled = id === "embedded" && !canEmbed;
      choice.setAttribute("aria-pressed", active === id);
      choice.tabIndex = active === id ? 0 : -1;
      choice.onkeydown = (e) => {
        const buttons = [...placement.querySelectorAll("button[aria-pressed]:enabled")];
        const i = buttons.indexOf(choice);
        const n = buttons.length;
        const next = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 }[e.key];
        if (next !== undefined) {
          e.preventDefault();
          buttons[next].focus();
          buttons[next].click();
        }
      };
      placement.append(choice);
    }
  }
  const body = el(
    "div",
    { class: "body identity-mode" },
    placement.childElementCount ? responsiveChoices(placement) : el("strong", {}, mode),
    el("div", {}, explanation, error),
  );
  if (!design.enterprise && !membership && (workspace || standalone)) {
    const group = el("div", { class: "issuer-choice" });
    function renderIssuer() {
      const target = selectedDatabase || issuerDefault(issuerRuntime, database);
      const controls = [];
      controls.push(
        issuerPicker(issuerRuntime, (value) => {
          issuerRuntime = value;
          if (workspace) renderIssuer();
          else {
            if (value !== design.runtime) design.iamRuntime = value;
            else delete design.iamRuntime;
            ctx.refresh();
          }
          document
            .querySelector('.issuer-choice [aria-label^="IAM runtime"]')
            ?.focus({ preventScroll: true });
        }),
      );
      controls.push(
        label(
          "IAM database",
          picker("IAM database", nodeDatabases, target, (value) => {
            selectedDatabase = value;
            if (workspace) renderIssuer();
            else {
              design.iamDatabase = value;
              ctx.refresh();
            }
            document
              .querySelector('.issuer-choice [aria-label^="IAM database"]')
              ?.focus({ preventScroll: true });
          }),
        ),
      );
      const detail = [
        ...(target === "mongodb" ? ["Use a replica set for transactions."] : []),
        issuerRuntime === "node"
          ? "Enable account policy before starting the issuer."
          : "Match the issuer, audience and signing key on each connected service.",
      ].join(" ");
      group.replaceChildren(...controls, el("p", {}, detail));
    }
    renderIssuer();
    body.append(group);
  }
  root.append(panel("Identity & access", "encrypted", choices, body));
  if (identityOnly) return;
  let services;
  try {
    services = servicePlans({ ...design, database });
  } catch (error) {
    root.append(el("p", { role: "alert" }, error.message));
    return;
  }
  const list = el("div", { class: "service-list service-ownership" });
  for (const [i, service] of services.entries()) {
    const ownsIAM = service.iam === "embedded" || (i === 0 && embedded);
    const actions = el("div", { class: "console-actions" });
    if (!workspace && !design.enterprise && i > 0 && !ownsIAM) {
      const configure = button("Configure", "sliders", () => ctx.configureService(service.name));
      configure.setAttribute("aria-label", "Configure " + service.name);
      actions.append(configure);
    }
    const count = service.modules.length;
    const label = count + (count === 1 ? " module" : " modules");
    const modules = button(
      label,
      null,
      (event) => {
        event.currentTarget.focus({ preventScroll: true });
        ctx.go("service", null, { owner: service.name });
      },
      "plain service-count",
    );
    modules.append(icon("arrow"));
    modules.setAttribute("aria-label", label + " in " + service.name);
    modules.dataset.returnKey = "ownership:" + service.name;
    actions.append(modules);
    const meta = [service.runtime === "go" ? "Go" : "Node.js", databases[service.database]];
    if (!workspace && services.length > 1) meta.push("Port " + (3100 + i));
    const description = el("p", {}, meta.join(" · "));
    if (ownsIAM) description.append(" · ", el("span", {}, "Users, roles & sessions"));
    list.append(
      el(
        "div",
        { class: "service-row" },
        el(
          "div",
          { class: "service-summary" },
          el("span", { class: "service-symbol" }, icon(ownsIAM ? "encrypted" : "terminal")),
          el("div", {}, el("strong", {}, service.name), description),
        ),
        actions,
      ),
    );
  }
  root.append(
    panel(
      "Module ownership",
      "cube",
      el(
        "div",
        { class: "console-actions" },
        button("Add module", "plus", () => ctx.moduleDialog()),
        button("Create service", "layers", ctx.createService),
      ),
      list,
      services.length + (services.length === 1 ? " service" : " services"),
    ),
  );
  if (!workspace)
    root.append(
      el(
        "p",
        { class: "data-note" },
        "Select a count to view a service’s modules. Generate project includes every service. " +
          (services.length > 1 ? "The suggested local ports are saved in services.json." : ""),
      ),
    );
}
export async function renderConsole(ctx) {
  const { view, root, workspace, signal } = ctx;
  if (view === "console") return directory(ctx);
  if (view === "services") return architecture(ctx);
  if (view === "api-keys" && !ctx.allowedView(view))
    return root.append(el("p", { class: "empty", role: "status" }, "API keys require a saved standard Go service."));
  if (!titleOf(view))
    return root.append(
      panel(
        "Unknown page",
        "search",
        button("Console", null, () => ctx.go("console")),
        el("p", { class: "empty", role: "alert" }, "Check the address or choose another tool."),
      ),
    );
  if (!catalog.includes(view) && !domain.includes(view) && !workspace) {
    const identityView = ["roles", "users", "account-policy"].includes(view);
    if (identityView) architecture(ctx, true);
    return root.append(
      panel(
        "Open a project",
        "folder",
        null,
        el(
          "div",
          { class: "body" },
          el(
            "p",
            {},
            identityView
              ? "Open the project that owns the directory to manage users, roles and active sessions. For a new design, generate the ZIP, extract it and open the service that hosts IAM."
              : "This tool needs a trusted project folder. Generate your draft and extract the ZIP, or open an existing project.",
          ),
          el(
            "div",
            { class: "console-actions" },
            button("Choose project", "folder", ctx.openHelp),
            button("Generate ZIP", "download", ctx.generate, "primary"),
          ),
        ),
      ),
    );
  }
  root.append(el("p", { role: "status", class: "empty" }, "Opening " + titleOf(view) + "…"));
  try {
    const [file, fn] =
      view === "setup"
        ? ["setup-guide", "setupGuide"]
        : view === "privacy"
          ? ["privacy", "renderPrivacy"]
        : view === "api-keys"
          ? ["api-key-operator", "renderApiKeys"]
        : catalog.includes(view)
          ? ["field-catalog", "renderCatalog"]
          : domain.includes(view)
            ? ["domain", "renderDomain"]
            : data.includes(view)
              ? ["data", "renderData"]
              : admin.includes(view)
                ? ["admin", "renderAdmin"]
                : ["operations", "renderOperations"];
    const module = await import("./" + file + ".js");
    if (signal.aborted) return;
    root.replaceChildren();
    await module[fn](ctx);
  } catch (e) {
    if (signal.aborted) return;
    root.replaceChildren(
      el("p", { role: "alert" }, "Could not open this tool. Check the local builder and reload."),
      button("Reload", null, () => location.reload()),
    );
    console.error(e.name, "Could not open tool", view);
  }
}
export function shortcuts(go, allowed = () => true, resources = () => [], enabled = () => true) {
  function palette() {
    const field = input("", { "aria-label": "Search tools", placeholder: "Find tools, services or modules" });
    const list = el("div", { class: "tool-links" });
    const dialog = modal("Go to", el("div", { class: "body" }, field), list);
    dialog.className = "command-palette";
    const destinations = resources();
    function update() {
      list.replaceChildren();
      const sequenceQuery = /^(number|gapless|reserv|fiscal|prefix|sequence)/i.test(field.value.trim());
      const ordered = sequenceQuery
        ? [...all].sort(([a], [b]) => Number(b === "numbering") - Number(a === "numbering"))
        : all;
      for (const [id, text, glyph, name, params] of [...ordered, ...destinations]) {
        if (!allowed(id)) continue;
        if (!matchesTool(id, text, field.value)) continue;
        list.append(
          button(
            text,
            glyph,
            () => {
              dialog.close();
              // A second shortcut may fire before the queued close event.
              dialog.remove();
              go(id, name, params);
            },
            "plain",
          ),
        );
      }
      if (!list.childElementCount)
        list.append(el("p", { class: "empty", role: "status" }, "No matching tools"));
    }
    field.oninput = update;
    dialog.onkeydown = (e) => {
      const choices = [field, ...list.querySelectorAll("button")];
      if (e.key === "Enter" && e.target === field) choices[1]?.click();
      if (["ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        choices[
          (choices.indexOf(e.target) + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length
        ].focus();
      }
    };
    update();
    field.focus();
  }
  document.addEventListener("keydown", (e) => {
    if (!enabled() || e.defaultPrevented || document.querySelector("dialog[open],.options") || e.isComposing)
      return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      palette();
    } else if (isHelpShortcut(e)) {
      e.preventDefault();
      modal("Keyboard shortcuts", keyboardHelp());
    }
  });
  return palette;
}
