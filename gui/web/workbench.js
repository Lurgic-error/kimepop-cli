import { responsiveChoices, focusChoice, action, button, el, icon, input, modal, panel, typeSymbol, keyboardHelp, actionContext, describeControl, downloadFile } from "./ui.js";
import { plan, servicePlans, databases, starter, ownsIdentity } from "./design.mjs";
import { projectsPage } from "./project-switcher.js";

export const pages = {
  overview: "Overview",
  architecture: "Architecture",
  impact: "Impact",
  projects: "Projects",
  modules: "Modules",
  module: "Module",
  "module-config": "Module configuration",
  "service-list": "Services",
  service: "Service",
  "project-settings": "Project settings",
  "new-project": "New project",
  "new-sibling": "Create service",
  "create-module": "Add module",
  "create-service": "Create service",
};
const runtime = (s) => (s.runtime === "go" ? "Go" : "Node.js");
const dataSource = (d) => (d.runtime === "go" ? d.database : d.nodeDatabase);
const count = (items, unit) => items.length + " " + unit + (items.length === 1 ? "" : "s");
const actions = (...items) => el("div", { class: "wb-actions" }, ...items);
const tag = (value) => el("span", { class: "wb-tag" }, value);
const symbol = (glyph, style = "") => el("span", { class: "wb-symbol " + style }, icon(glyph));
const pair = (title, note) =>
  el("span", { class: "wb-row-name" }, el("strong", {}, title), note ? el("small", {}, note) : null);
const hint = (text) => el("p", { class: "wb-hint" }, text);
function row(name, glyph, detail, data, open, cls = "") {
  const b = button(
    name,
    null,
    () => {
      // WebKit does not focus buttons on pointer activation. Remember the
      // actual row before the route changes so Back can restore it.
      if (document.activeElement !== b) b.focus({ preventScroll: true });
      open();
    },
    "wb-row plain " + cls,
  );
  b.dataset.returnKey = name;
  b.replaceChildren(glyph, detail, ...(data ? [data] : []), icon("forward"));
  const heading = detail.querySelector("strong").textContent;
  const prefix = name.endsWith(heading) ? name.slice(0, -heading.length) : name + " · ";
  if (prefix) b.prepend(actionContext(prefix));
  describeControl(b, ...[detail.querySelector("small"), data].filter(Boolean));
  return b;
}
function groupTitle(title, info) {
  const head = el("div", { class: "wb-heading" }, el("h1", { tabindex: -1 }, title));
  if (info) head.append(info);
  return head;
}
function meta(...pairs) {
  return el(
    "div",
    { class: "wb-meta" },
    ...pairs.filter(Boolean).map(([glyph, text]) => el("span", {}, icon(glyph), text)),
  );
}
function details(items) {
  return el(
    "dl",
    { class: "wb-details" },
    ...items.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v ?? "—"))),
  );
}
const ownerOf = (m, design) => m.service || design.name;
const managed = (m) => m.domain === "iam" && ["users", "roles", "sessions"].includes(m.name);
// Names in the source remain the navigation keys. The catalogue is optional
// and a sibling service can have a module with the very same name.
function projectLabels(design) {
  const services = new Map(design.architecture?.services.map(s => [s.name, s]));
  const archived = new Set(design.architecture?.resources.filter(m => m.archived)
    .map(m => m.service + "/" + m.name));
  return {
    service: name => services.get(name),
    archived: m => archived.has(ownerOf(m, design) + "/" + m.name),
    terms(name) {
      const s = services.get(name);
      return s ? [s.label, s.unit, s.owner, ...s.domains, s.archived && "Archived"].filter(Boolean).join(" ") : "";
    },
  };
}
function moduleRow(ctx, m, includeOwner = false) {
  const info = [includeOwner ? ownerOf(m, ctx.design) : "", m.domain, ctx.labels.archived(m) && "Archived"].filter(Boolean);
  const entry = row(
    "View module " + m.name,
    symbol(managed(m) ? "encrypted" : "cube", "module"),
    pair(m.name, info.join(" · ")),
    tag(count(m.fields, "field")),
    () => ctx.go("module", m.name, ctx.moduleParams?.(m)),
  );
  entry.dataset.returnKey = "module:" + ownerOf(m,ctx.design) + ":" + m.name;
  return entry;
}
function serviceRow(ctx, s) {
  const primary = s.iam === "embedded" || s.name === ctx.design.name;
  const record = ctx.labels.service(s.name);
  const label = record?.label !== s.name ? record?.label : null;
  const note = [label, runtime(s), databases[s.database], primary && count(s.modules, "module"), record?.archived && "Archived"]
    .filter(Boolean).join(" · ");
  const role =
    s.iam === "embedded"
      ? "IAM owner"
      : s.name === ctx.design.name
        ? "Main service"
        : count(s.modules, "module");
  return row(
    "View service " + s.name,
    symbol(s.iam === "embedded" ? "encrypted" : "server"),
    pair(s.name, note),
    tag(role),
    () => ctx.go("service", null, { owner: s.name }),
    "wb-owner",
  );
}
function identity(ctx) {
  const { design, workspace } = ctx;
  const membership = workspace?.membership;
  if (membership?.invalid)
    return {
      label: "Check workspace",
      summary: "Open the workspace to verify which service manages accounts.",
      link: "Check workspace",
      setup: "Check the service list in the workspace before configuring sign-in.",
    };
  if (membership?.owner) {
    const owner = membership.owner === design.name;
    const issuer = "IAM service · " + membership.owner;
    return {
      label: "Workspace IAM",
      summary: owner ? "This service manages accounts and roles for the workspace." : issuer,
      link: owner ? null : issuer,
      setup: owner ? null : "Check the database and server. Set up sign-in with " + membership.owner + ".",
    };
  }
  if (design.iam === "standalone")
    return { label: "Standalone", summary: "A separate service owns accounts and sessions." };
  if (ownsIdentity(design, workspace))
    return { label: "Embedded", summary: "Users and roles belong to the main service." };
  return {
    label: "External",
    summary: membership
      ? "Use an external issuer or set up IAM in the workspace."
      : "Connect an issuer or add user accounts to this project.",
    setup: membership ? "Check the database, server and sign-in settings." : null,
  };
}
// Recycle groups of adjacent rows in the existing editor scroller. Measure
// each group after layout so wrapped names, zoom and mobile rows keep their
// height. A focused group stays mounted even when scrolled out of sight.
function directory(ctx, list, items, render, restore = true, anchorIndex) {
  const editor = ctx.root.closest("#editor");
  const size = 12;
  if (items.length <= 72 || !editor) {
    list.replaceChildren(...items.map(render));
    return () => {};
  }
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  ctx.signal?.addEventListener("abort", stop, { once: true });
  const prior = restore && history.state?.directoryWindow;
  const saved = prior && prior.view === ctx.view && prior.count === items.length &&
    Number.isInteger(prior.page) && prior.page >= 0 && prior.page * size < items.length &&
    Array.isArray(prior.heights) && prior.heights.length === Math.ceil(items.length / size) &&
    prior.heights.every(h => Number.isFinite(h) && h > 0) ? prior : null;
  let returning = anchorIndex === undefined ? saved?.page : Math.floor(anchorIndex / size);
  const pages = [];
  list.setAttribute("role", "list");
  list.classList.add("wb-window");
  for (let start = 0; start < items.length; start += size) {
    const group = el("div", { class: "wb-page", role: "presentation" });
    const count = Math.min(size, items.length - start);
    const height = saved?.width === editor.clientWidth ? saved.heights[pages.length] : count * 80 - 1;
    group.style.height = height + "px";
    pages.push(group);
  }
  list.replaceChildren(...pages);
  function mount(page) {
    const group = pages[page];
    if (!group || group.childElementCount) return;
    const start = page * size;
    group.style.height = "";
    for (let i = start; i < Math.min(items.length, start + size); i++) {
      const row = render(items[i], i);
      group.append(el("div", {
        role: "listitem", "aria-posinset": i + 1, "aria-setsize": items.length,
      }, row));
    }
  }
  function focus(index) {
    const page = Math.floor(index / size);
    // Materialize the adjacent rows before scrolling. Their measured height
    // may differ substantially from the estimate after text enlargement.
    mount(page - 1);
    mount(page);
    mount(page + 1);
    const row = pages[page].children[index % size].querySelector("button");
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  list.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const item = event.target.closest('[role="listitem"]');
    if (!item) return;
    const index = Number(item.getAttribute("aria-posinset")) - 1;
    const step = Math.max(1, Math.floor(editor.clientHeight / item.offsetHeight) - 1);
    const key = event.key;
    const next = { Home: 0, End: items.length - 1, ArrowUp: index - 1,
      ArrowDown: index + 1, PageUp: index - step, PageDown: index + step };
    if (!Object.hasOwn(next, key)) return;
    event.preventDefault();
    focus(Math.max(0, Math.min(next[key], items.length - 1)));
  }, { signal });
  list.addEventListener("click", (event) => {
    const page = pages.indexOf(event.target.closest(".wb-page"));
    if (page < 0) return;
    const directoryWindow = { view: ctx.view, count: items.length, page,
      width: editor.clientWidth, heights: pages.map(group => group.getBoundingClientRect().height) };
    history.replaceState({ ...history.state, directoryWindow }, "");
  }, { capture: true, signal });
  let frame;
  function update() {
    frame = 0;
    if (signal.aborted || !list.isConnected) return;
    const view = editor.getBoundingClientRect();
    const margin = Math.min(900, view.height);
    const end = editor.scrollHeight - editor.scrollTop - editor.clientHeight < 2;
    const bounds = pages.map(group => group.getBoundingClientRect());
    const anchor = bounds.findIndex(rect => rect.bottom > view.top && rect.top < view.bottom);
    const current = pages.indexOf(document.activeElement?.closest(".wb-page"));
    for (const [i, rect] of bounds.entries()) {
      if ((rect.bottom >= view.top - margin && rect.top <= view.bottom + margin) ||
          i === returning || (current >= 0 && Math.abs(i - current) <= 1)) mount(i);
      else if (pages[i].childElementCount) {
        pages[i].style.height = rect.height + "px";
        pages[i].replaceChildren();
      }
    }
    if (end) editor.scrollTop = editor.scrollHeight;
    else if (anchor > 0) {
      // Preserve the group's screen position even on engines without native
      // scroll anchoring or when replacing a much taller preceding group.
      const offset = pages[anchor].getBoundingClientRect().top - bounds[anchor].top;
      if (Math.abs(offset) >= 0.5) editor.scrollTop += offset;
    }
    returning = undefined;
  }
  function sync() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  mount(0);
  if (returning !== undefined) {
    mount(returning - 1);
    mount(returning);
    mount(returning + 1);
  }
  editor.addEventListener("scroll", sync, { signal });
  list.addEventListener("focusin", sync, { signal });
  const sizes = new ResizeObserver(sync);
  sizes.observe(editor);
  sizes.observe(list);
  signal.addEventListener("abort", () => {
    ctx.signal?.removeEventListener("abort", stop);
    sizes.disconnect();
    cancelAnimationFrame(frame);
    list.removeAttribute("role");
    list.classList.remove("wb-window");
  }, { once: true });
  sync();
  return stop;
}

function resourceList(ctx, title, items, render, verb, create, empty, options = {}) {
  const placeholder = "Search " + title.toLowerCase();
  const list = el("div", { class: "wb-list" });
  const key = ctx.view + "Filter";
  const query = input(history.state?.[key] || "", { "aria-label": placeholder, placeholder, maxlength: 127 });
  const clear = action("Clear search", "x", () => {
    query.value = "";
    update();
    query.focus();
  });
  const filter = el("div", { class: "wb-filter" }, icon("search"), query, clear);
  const total = el("span", { class: "wb-total", "aria-live": "polite" });
  let stop;
  const indexed = items.map(item => ({
    item, words: [item.name, item.service, item.domain, options.search?.(item)].filter(Boolean).join("\n").toLowerCase()
  }));
  function update() {
    const q = query.value.trim().toLowerCase();
    history.replaceState({ ...history.state, [key]: query.value }, "");
    clear.hidden = !query.value;
    const results = q ? indexed.filter(row => row.words.includes(q)).map(row => row.item) : items;
    stop?.();
    stop = directory(ctx, list, results, render, !stop);
    total.textContent = q ? results.length + " of " + items.length : items.length;
    if (!results.length)
      list.append(
        el(
          "p",
          { class: "empty", role: "status" },
          q ? "No " + title.toLowerCase() + " match this search." : empty,
        ),
      );
  }
  query.oninput = update;
  query.onkeydown = (e) => {
    if (e.isComposing || !["Enter", "ArrowDown", "Escape"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Escape") {
      clear.click();
      return;
    }
    if (e.key === "Enter") list.querySelector("button")?.click();
    if (e.key === "ArrowDown") list.querySelector("button")?.focus();
  };
  const add = button(verb, "plus", create, "primary");
  add.dataset.returnKey = "wb-create-" + ctx.view;
  const block = panel(
    options.heading || title,
    title === "Modules" ? "cube" : "server",
    options.extra ? actions(options.extra, add) : add,
    el("div", {}, items.length ? filter : null, list),
    total,
  );
  ctx.root.append(block);
  update();
  return query;
}
async function workspaceServices(ctx) {
  const { root, design, signal, heading } = ctx;
  root.append(el("p", { class: "wb-hint", role: "status" }, "Loading workspace services…"));
  let data;
  try {
    data = await ctx.loadMembers();
  } catch {
    if (signal.aborted) return;
    root.replaceChildren(
      el(
        "p",
        { role: "alert" },
        "Could not load workspace services. Check your connection or reopen the workspace folder.",
      ),
      actions(
        button("Open project", "folder", ctx.openHelp),
        button("Retry", "refresh", ctx.refresh, "primary"),
      ),
    );
    return;
  }
  if (signal.aborted) return;
  root.replaceChildren();
  const open = button("Open workspace", "layers", () => ctx.openWorkspace());
  open.dataset.returnKey = "workspace-home";
  heading.append(
    actions(
      open,
      button("Service architecture", "workflow", () => ctx.go("services")),
    ),
  );
  const modules = (s) => (s.identity ? [...s.owns, "users", "roles", "sessions"] : s.owns);
  const draft = button("New service draft", "file", ctx.siblingService);
  draft.dataset.returnKey = "service-draft";
  const search = resourceList(
    ctx,
    "Services",
    data.services,
    (s) => {
      const current = s.name === design.name;
      return row(
        "View service " + s.name,
        symbol(s.identity ? "encrypted" : "server"),
        pair(s.name, [runtime(s), databases[s.database], count(modules(s), "module")].join(" · ")),
        current
          ? tag(s.identity ? "Current · IAM owner" : "Current service")
          : s.identity
            ? tag("IAM owner")
            : null,
        () => (current ? ctx.go("service", null, { owner: s.name }) : ctx.openWorkspace(s.name)),
        "wb-owner",
      );
    },
    "Create service",
    ctx.createService,
    "No services available.",
    {
      heading: "Workspace services",
      extra: draft,
      search: (s) => [runtime(s), databases[s.database], ...modules(s), s.identity ? "IAM" : ""].join(" "),
    },
  );
  root.append(hint("Review a new service before adding it to this workspace. Drafts stay separate."));
  // The member setup and creation pages live in the parent document.
  // Restore the original filtered row only after re-reading membership.
  const { serviceReturn, top, ...state } = history.state || {};
  if (!serviceReturn) return;
  history.replaceState({ ...state, top }, "");
  const editor = root.closest("#editor");
  const target = [...editor.querySelectorAll("[data-return-key]")].find(
    (b) => b.dataset.returnKey === serviceReturn,
  );
  editor.scrollTop = top || 0;
  if (target && !target.disabled) target.focus({ preventScroll: true });
  else {
    ctx.notify("The previous service is no longer in this list.");
    search.focus();
  }
}
// Only navigation state belongs in history. Folding a service must never
// change what gets saved, generated, or displayed for another project.
function projectStructure(ctx, services) {
  const tree = el("div", { class: "wb-list wb-tree" });
  const project = ctx.design.architecture?.project?.id || ctx.design.name;
  const branches = new Set();
  const group = (key, label, link, children) => {
    if (!children.length) return { link };
    branches.add(key);
    return { key, label, link, children };
  };
  const roots = services.map(s => {
    const nested = new Map();
    const names = new Set(s.modules.map(m => m.name));
    const parents = [];
    for (const m of s.modules) {
      const parent = m.name.slice(0, Math.max(0, m.name.lastIndexOf("/")));
      if (!parent || !names.has(parent)) parents.push(m);
      else {
        if (!nested.has(parent)) nested.set(parent, []);
        nested.get(parent).push(m);
      }
    }
    const branch = m => group(
      s.name + "/" + m.name, "Submodules of " + s.name + " / " + m.name,
      () => moduleRow(ctx, m), (nested.get(m.name) || []).map(child => ({...branch(child), child: true})),
    );
    const nodes = parents.map(branch);
    if (!nodes.length && s.iam === "embedded") {
      nodes.push({ link: () => row(
        "Configure IAM",
        symbol("encrypted", "module"),
        pair("Users, roles & sessions", "Managed by the identity service"),
        null,
        () => ctx.go("services"),
      ) });
    }
    return group(s.name, "Modules in " + s.name, () => serviceRow(ctx, s), nodes);
  });
  const saved = history.state?.structure;
  let folded = new Set(saved?.project === project && Array.isArray(saved.folded)
    ? saved.folded.filter(key => branches.has(key)) : []);
  let stop;
  const all = branches.size > 1 ? button("", null, () => {
    folded = folded.size === branches.size ? new Set() : new Set(branches);
    refresh();
    all.focus({ preventScroll: true });
  }) : null;

  function render(node) {
    const link = node.link();
    if (node.child) link.classList.add("wb-child");
    if (!node.children) return link;
    const expanded = !folded.has(node.key);
    const toggle = action(node.label, "down", () => change(!expanded), "wb-fold");
    toggle.dataset.branch = node.key;
    toggle.setAttribute("aria-expanded", expanded);
    function change(open) {
      if (open === expanded) return;
      if (open) folded.delete(node.key);
      else folded.add(node.key);
      refresh(node, toggle.getBoundingClientRect().top);
    }
    toggle.addEventListener("keydown", event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      change(event.key === "ArrowRight");
    });
    // The named row opens the detail. Only the disclosure has a chevron.
    link.querySelector(":scope > svg")?.remove();
    return el("div", { class: "wb-branch" }, link, toggle);
  }

  function refresh(anchor, top) {
    const entries = [];
    function append(node) {
      entries.push(node);
      if (node.children && !folded.has(node.key)) node.children.forEach(append);
    }
    roots.forEach(append);
    if (all) {
      const label = folded.size === branches.size ? "Expand all" : "Collapse all";
      all.setAttribute("aria-label", label);
      all.querySelector("span").textContent = label;
    }
    if (stop) {
      stop();
      history.replaceState({ ...history.state, directoryWindow: null,
        structure: { project, folded: [...folded] } }, "");
    }
    stop = directory(ctx, tree, entries, render, !stop, anchor && entries.indexOf(anchor));
    if (anchor) {
      const next = [...tree.querySelectorAll(".wb-fold")].find(b => b.dataset.branch === anchor.key);
      const editor = tree.closest("#editor");
      next.focus({ preventScroll: true });
      editor.scrollTop += next.getBoundingClientRect().top - top;
      next.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }
  refresh();
  return { tree, all };
}

function projectSummary(ctx, services) {
  const { design, workspace, signal, archiveJob } = ctx;
  const title = el("summary", {}, icon("checklist"), el("strong", {}, "Project summary"),
    el("span", {}, [count(services, "service"), count(design.modules, "module")].join(" · ")), icon("down"));
  const body = el("div", { class: "wb-summary-content" });
  const disclosure = el("details", { class: "wb-summary" }, title, body);
  const revision = workspace?.revision;
  const current = () => !signal.aborted && disclosure.open;
  const waiting = () => el("span", { role: "status" }, "Checking…");
  const value = text => el("span", {}, text);
  const quantity = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
  const date = stamp => new Date(stamp).toLocaleString();
  let requestId = 0;
  let validPlan, generation;
  let generationId = 0;
  async function showGeneration() {
    if (!generation || !current() || workspace) return;
    const id = ++generationId;
    const result = await archiveJob?.summary(validPlan);
    if (!current() || id !== generationId) return;
    generation.textContent = result === "Project generated" ? "Archive generated in this tab"
      : result || "No archive recorded for this design in this tab";
  }
  archiveJob?.changes.addEventListener("change", showGeneration, { signal });

  async function show() {
    const id = ++requestId;
    const latest = () => current() && id === requestId;
    const message = el("p", { class: "wb-hint", role: "status" }, "Reading this design…");
    const refresh = button("Refresh project summary", "refresh", show, "icon", true);
    refresh.disabled = true;
    const toolbar = el("div", { class: "wb-summary-tools" }, message, refresh);
    const restoreRefresh = !!body.querySelector(".wb-summary-tools button:focus");
    body.replaceChildren(toolbar);
    const notice = text => {
      message.setAttribute("role", "alert");
      message.replaceChildren(value(text));
    };
    try {
      const { designCounts } = await import("./project-report.mjs");
      if (!latest()) return;
      const data = designCounts(design);
      const databasesUsed = [...new Set(services.map(s => databases[s.database] || s.database))];
      const integrations = design.architecture?.integrations || [];
      const relations = design.architecture?.relations || [];
      const proposed = relations.filter(edge => edge.contract && edge.proposal).length;
      const unresolved = relations.filter(edge => !edge.contract).length;
      const documented = relations.length - proposed - unresolved;
      let validation = value("Passed");
      validPlan = null;
      try {
        validPlan = plan(design);
      } catch (error) {
        const problem = value("Check " + (error.message || "the design before generating."));
        problem.className = "wb-issue";
        validation = problem;
        const module = error.module, parents = error.ancestors || [];
        const index = (parents.at(-1)?.properties || module?.fields)?.indexOf(error.field);
        if (ctx.openField && design.modules.includes(module) && index >= 0) {
          const target = ownerOf(module, design) + " / " + module.name;
          const edit = button("Edit " + target, "pen", () => ctx.openField(module, parents, index), "small");
          validation = el("div", { class: "wb-summary-fix" }, problem, edit);
        }
      }
      const tests = waiting(), migrations = waiting();
      generation = value(workspace ? (ctx.persisted ? "Saved source" : "Review local changes") : "Checking this tab…");
      const history = !workspace && validPlan && archiveJob?.history
        ? button("Generation history", "timestamp", ({currentTarget}) => archiveJob.history(validPlan, currentTarget, signal), "small")
        : null;
      const facts = [
        ["Services", String(services.length)],
        ["Modules", design.modules.length + " total · " + quantity(data.children, "submodule")],
        ["Fields", String(data.fields)],
        ["Relationships", String(data.refs)],
        ["Workflows", quantity(data.workflows, "module") + " · " + quantity(data.transitions, "transition")],
        ["Business rules", String(data.rules)],
        ["API operations", String(data.operations)],
        ["Permission coverage", data.explicit + " explicit · " + data.defaults + " default · " +
          data.unresolved + " unresolved"],
        ["Databases", databasesUsed.join(", ") || "—"],
        ["Integrations", integrations.filter(link => link.enabled).length + " enabled of " + integrations.length],
      ];
      if (relations.length) facts.push(["Service relationships",
        documented + " documented · " + proposed + " proposed · " + unresolved + " unresolved"]);
      const content = details([
        ["Validation", validation],
        ["Generation", history ? el("div", { class: "wb-summary-fix" }, generation, history) : generation],
        ["Pending migrations", migrations],
        ["Automated tests", tests],
        ...facts,
      ]);
      content.classList.add("wb-summary-facts");
      body.append(content);
      message.textContent = "Counts include nested fields, parent links and each reference target. Permissions show how operations are configured.";
      if (!workspace) {
        migrations.textContent = tests.textContent = "Open a saved project to check";
        await showGeneration();
      } else {
        message.textContent += " Results are for the saved source of " + design.name + ".";
        try {
          const result = await ctx.request("/operations", { action: "projectOverview", revision }, signal);
          if (!latest()) return;
          if (result.revision !== revision) throw Error();
          const run = result.tests;
          const review = result.migration;
          tests.textContent = run ? [run.status,
            ...["passed", "failed", "skipped"].filter(key => Number.isSafeInteger(run[key])).map(key => run[key] + " " + key),
            run.started ? date(run.started) : null].filter(Boolean).join(" · ") : "No run for this folder";
          if (!review) migrations.textContent = "No current review";
          else {
            const status = {
              compared: Number.isSafeInteger(review.pending) ? review.pending + " pending" : "Count unavailable",
              stale: "Review expired", failed: "Review failed", incompatible: "Incompatible schema",
              applied: "Applied · review again", "rolled-back": "Rolled back · review again",
            };
            migrations.textContent = (status[review.state] || "Review required") + " · " + date(review.at);
          }
        } catch (error) {
          if (!latest()) return;
          migrations.textContent = tests.textContent = "Unavailable";
          notice(error.httpStatus === 422 ? "The project changed or is unavailable. Reopen it to refresh the results."
            : "Could not read saved results. Refresh this summary or reopen the project.");
        }
      }
    } catch {
      if (latest()) notice("Could not summarize this design. Check the modules and refresh.");
    } finally {
      if (latest()) {
        refresh.disabled = false;
        if (restoreRefresh && document.activeElement === document.body) refresh.focus({ preventScroll: true });
      }
    }
  }
  disclosure.addEventListener("toggle", () => {
    if (disclosure.open) show();
    else {
      requestId++;
      validPlan = generation = null;
      body.replaceChildren();
    }
    history.replaceState({ ...history.state, summaryOpen: disclosure.open }, "");
  }, { signal });
  if (history.state?.summaryOpen === true) disclosure.open = true;
  return disclosure;
}

function dashboard(ctx, services, example) {
  const { root, workspace, design, go } = ctx;
  const current = identity(ctx);
  const make = () => ctx.moduleDialog();
  if (example) {
    root.append(
      el(
        "section",
        { class: "wb-intro" },
        symbol("layers"),
        el(
          "div",
          {},
          el("h2", {}, "Explore a sample project"),
          el("p", {}, "Open a module below to edit its fields, or start with your own project."),
        ),
        actions(
          button("Open project", "folder", ctx.openHelp),
          button("New project", "plus", ctx.createProject, "primary"),
        ),
      ),
    );
  } else if (workspace) {
    root.append(
      el(
        "section",
        { class: "wb-intro" },
        symbol("checklist"),
        el(
          "div",
          {},
          el("h2", {}, "Project setup"),
          el(
            "p",
            {},
            current.setup || "Check the database, start the server and set up administrator access.",
          ),
        ),
        actions(button("Check setup", "arrow", () => go("setup"))),
      ),
    );
  }
  root.append(projectSummary(ctx, services));
  const { tree, all } = projectStructure(ctx, services);
  const total = design.modules.length;
  if (!total)
    tree.append(
      el(
        "div",
        { class: "wb-empty" },
        el("h3", {}, "Add your first module"),
        el("p", {}, "A module groups the fields and rules for one resource, such as a product or an order."),
      ),
    );
  const add = button("Add module", "plus", make, example ? "" : "primary");
  root.append(
    panel(
      "Project structure",
      "workflow",
      actions(all, button("Create service", "server", ctx.createService), add),
      tree,
    ),
  );
  const info = pair("Identity & access", current.summary);
  info.querySelector("small").id = "iam-summary";
  const access = row("Identity & access", symbol("encrypted"), info, tag(current.label), () =>
    go("services"),
  );
  root.append(el("section", {}, access));
}
function moduleDetail(ctx, m) {
  const { root, design, go } = ctx;
  const current = ownerOf(m, design);
  const system = managed(m);
  const basics = [
    ["Service", button(current, "server", () => go("service", null, { owner: current }), "plain wb-inline")],
    ...(ctx.labels.archived(m) ? [["Catalogue", "Archived in catalogue. Generation still includes this module."]] : []),
    ["Domain", m.domain || "Module default"],
    ["Parent module", m.name.includes("/") ? m.name.slice(0, m.name.lastIndexOf("/")) : "—"],
    ["Statuses", m.statuses.join(", ") || "—"],
  ];
  let regenerate;
  if (!system && m.domain !== "iam" && ctx.workspace && !ctx.workspace.deployment && !ctx.workspace.workspaceTarget &&
      !design.enterprise && ctx.workspace.design.modules.some(saved => saved.name === m.name)) {
    const children = design.modules.filter(child => child.name.startsWith(m.name + "/")).length;
    const help = el("span", { id: "regenerate-scope" }, ctx.persisted
      ? "Review generated files for this module" +
        (children ? " and " + count(children, "submodule") : "") +
        (design.runtime === "go" ? ", including shared API docs and the handbook. " : ". ") +
        "Authored files stay unchanged."
      : "Apply or undo unsaved changes before regenerating from the saved module.");
    basics.push(["Source files", help]);
    regenerate = button("Regenerate module", "refresh", () => ctx.review("regenerate-module", regenerate, undefined, m));
    regenerate.dataset.returnKey = "regenerate-module";
    regenerate.disabled = !ctx.persisted;
    regenerate.setAttribute("aria-describedby", help.id);
  }
  root.append(
    panel(
      "Module settings",
      "sliders",
      system ? null : actions(
        regenerate || null,
        !ctx.workspace && !m.name.includes("/") && ctx.transfer
          ? button("Move or copy", "copy", () => ctx.transfer(current, m.name))
          : null,
        button("Edit module", "pen", () => ctx.moduleDialog(m)),
      ),
      details(basics),
    ),
  );
  if (system) {
    root.append(
      panel(
        "Identity & access",
        "encrypted",
        button("Manage " + m.name, "arrow", () => go(m.name === "roles" ? "roles" : "users")),
        el("p", { class: "empty" }, "Kimepop manages the fields and permissions for this module."),
      ),
    );
    return;
  }
  const fields = el("div", { class: "wb-list" });
  m.fields.forEach((f, i) => {
    const kind = f.type + (f.array ? "[]" : "");
    const show = () => ctx.openField(m, [], i);
    const detail = tag(kind + (f.required ? " · Required" : ""));
    detail.id = "field-type-" + i;
    const field = row(
      "Edit field " + (f.name || i + 1),
      typeSymbol(f.type),
      pair(f.name || "Unnamed field " + (i + 1)),
      detail,
      show,
      "module-field",
    );
    field.setAttribute("aria-describedby", detail.id);
    field.dataset.returnKey = "field-" + i + "-" + f.name;
    fields.append(field);
  });
  if (!m.fields.length)
    fields.append(el("p", { class: "empty" }, "No fields yet. Choose Edit fields to add the first one."));
  root.append(
    panel(
      "Fields",
      "table",
      button("Edit fields", "pen", () => go("fields", m.name, ctx.moduleParams?.(m)), "primary"),
      fields,
      m.fields.length,
    ),
  );
}
function moduleViews(ctx, m) {
  const options = [
    ["module", "Details"],
    ["module-config", "Configure"],
  ];
  const group = el("div", { class: "views module-views", role: "group", "aria-label": "Module view" });
  function open(id) {
    if (id === ctx.view) return;
    ctx.go(id, m.name, ctx.moduleParams?.(m));
    const current = ctx.heading.querySelector(".module-views");
    if (current) focusChoice(current);
  }
  for (const [id, label] of options) {
    const choice = button(label, null, () => open(id));
    choice.setAttribute("aria-pressed", String(id === ctx.view));
    choice.tabIndex = id === ctx.view ? 0 : -1;
    choice.dataset.returnKey = "module-" + label;
    choice.onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      open(
        event.key === "Home"
          ? "module"
          : event.key === "End"
            ? "module-config"
            : id === "module"
              ? "module-config"
              : "module",
      );
    };
    group.append(choice);
  }
  return responsiveChoices(group);
}
function moduleConfiguration(ctx, m) {
  const group = (title, glyph, tools) =>
    panel(
      title,
      glyph,
      null,
      el(
        "div",
        { class: "wb-list wb-tools" },
        ...tools.map(([id, label, symbol, help]) =>
          row(label, icon(symbol), pair(label, help), null, () => ctx.go(id, m.name, ctx.moduleParams?.(m))),
        ),
      ),
    );
  ctx.root.append(
    el(
      "div",
      { class: "module-configuration" },
      group("Data", "db", [
        ["field-rules", "Field settings", "sliders", "Set defaults, validation rules and formats."],
        ["indexes", "Indexes", "table", "Choose unique fields and composite keys."],
        ["numbering", "Numbering", "sequence", "Set prefixes, resets and reservations."],
        ["formulas", "Computed fields", "integer", "Calculate values from other fields."],
      ]),
      group("Behavior & access", "workflow", [
        ["workflow", "Workflows", "workflow", "Choose how records move between statuses."],
        ["rules", "Business rules", "checklist", "Define and test conditions for decisions."],
        ["actions", "Business actions", "cube", "Define operations and their effects."],
        ["endpoints", "API endpoints", "url", "Choose routes and the data they return."],
        ["permissions", "Module permissions", "secret", "Review access rules for each operation."],
      ]),
    ),
  );
}
function serviceDetail(ctx, s) {
  const { root, design, go } = ctx;
  const record = ctx.labels.service(s.name);
  const isOwner = s.name === design.name;
  const issuer = s.iam === "embedded" && !isOwner;
  const current = identity(ctx);
  const settings = issuer
    ? () => go("services")
    : isOwner
      ? () => ctx.settings()
      : () => ctx.configureService(s.name);
  root.append(
    panel(
      "Service settings",
      "server",
      actions(
        !ctx.workspace && !issuer && s.modules.length && ctx.transfer
          ? button("Duplicate service", "copy", () => ctx.transfer(s.name))
          : null,
        button("Configure service", "sliders", settings),
      ),
      details([
        ...(record && record.label !== s.name ? [["Display name", record.label]] : []),
        ...(record?.archived ? [["Catalogue", "Archived in catalogue. Generation still includes this service."]] : []),
        ...(record?.owner ? [["Owner", record.owner]] : []),
        ...(record && record.unit !== s.name ? [["Deployment unit", record.unit]] : []),
        ...(record?.domains.length ? [["Domains", record.domains.join(", ")]] : []),
        ["Runtime", runtime(s)],
        ["Database", databases[s.database]],
        [
          "Identity",
          current.link
            ? button(current.link, "encrypted", () => go("services"), "plain wb-inline")
            : s.iam === "embedded"
              ? "Owns accounts and roles"
              : current.label === "External"
                ? "External issuer"
                : "IAM service · " + (current.label === "Embedded" ? design.name : "identity"),
        ],
      ]),
    ),
  );
  if (issuer) {
    root.append(
      panel(
        "Identity & access",
        "encrypted",
        button("Service architecture", "arrow", settings),
        el(
          "p",
          { class: "empty" },
          "Generate the project and open this identity service to manage users and roles.",
        ),
      ),
    );
  } else if (s.modules.length > 12) {
    resourceList(ctx, "Modules", s.modules, m => moduleRow(ctx, m), "Add module",
      () => ctx.moduleDialog(undefined, isOwner ? undefined : s.name), "This service has no modules yet.");
  } else {
    const modules = el("div", { class: "wb-list" }, ...s.modules.map((m) => moduleRow(ctx, m)));
    if (!s.modules.length) modules.append(el("p", { class: "empty" }, "This service has no modules yet."));
    root.append(
      panel(
        "Modules",
        "cube",
        button(
          "Add module",
          "plus",
          () => ctx.moduleDialog(undefined, isOwner ? undefined : s.name),
          "primary",
        ),
        modules,
        s.modules.length,
      ),
    );
  }
  if (ctx.workspace)
    root.append(
      panel(
        "Manage service",
        "sliders",
        null,
        el(
          "div",
          { class: "wb-list wb-tools" },
          ...[
            ["setup", "Set up project", "checklist"],
            ["connections", "Database connections", "db"],
            ["server", "Server", "terminal"],
            ["records", "Records", "table"],
          ].map(([v, title, g]) => row(title, icon(g), pair(title), null, () => go(v))),
        ),
      ),
    );
}

function projectSettings(ctx) {
  const { root, design, go } = ctx;
  const list = (...items) =>
    el(
      "div",
      { class: "wb-list wb-tools" },
      ...items.map(([view, title, glyph, description]) =>
        row(title, icon(glyph), pair(title, description), null, () => go(view)),
      ),
    );
  root.append(
    panel(
      "Project setup",
      "checklist",
      button("Project tools", "terminal", ctx.projectTools),
      list(
        [
          "setup",
          "Set up project",
          "checklist",
          identity(ctx).setup || "Check the database, server and first administrator.",
        ],
        ["environment", "Environment", "sliders", "Manage private settings and signing keys."],
        ["server", "Server", "terminal", "Start or stop " + design.name + " and review run history."],
      ),
    ),
    panel(
      "Identity & access",
      "encrypted",
      null,
      list(
        ["services", "Service architecture", "layers", "Choose who owns users and sessions."],
        ["account-policy", "Account policy", "sliders", "Set sign-in rules and session limits."],
        ["roles", "Roles & permissions", "secret", "Review what each role can do."],
        ["users", "Users & authentication", "actor", "Manage administrator and user access."],
      ),
    ),
    panel(
      "Data & storage",
      "db",
      null,
      list(
        ["connections", "Database connections", "db", "Test or change a connection profile."],
        ["migrations", "Migrations & backfills", "sequence", "Preview how changes affect existing records."],
        ["backups", "Backups & restore", "save", "Create and inspect recovery copies."],
        ["files", "File storage", "folder", "Configure storage for uploads."],
      ),
    ),
  );
}
export function projectPage(ctx) {
  const { view, design, workspace, root, heading, go } = ctx;
  const args = new URLSearchParams(location.search);
  const owner = args.getAll("owner"),
    module = args.getAll("module");
  if (view === "projects") {
    heading.replaceChildren(groupTitle(pages[view]));
    projectsPage(ctx);
    return;
  }
  const example = !workspace && JSON.stringify(design) === JSON.stringify(starter());
  let services;
  try {
    services = servicePlans({ ...design, database: dataSource(design) });
  } catch (error) {
    if (workspace) throw error;
    heading.replaceChildren(groupTitle(design.name));
    root.append(
      el("p", { role: "alert" }, error.message),
      actions(
        button("Edit project settings", "sliders", ctx.settings),
        button("All projects", "folder", ctx.projects),
      ),
    );
    return;
  }
  if (workspace && ownsIdentity(design, workspace)) services[0].iam = "embedded";
  ctx = { ...ctx, labels: projectLabels(design) };
  const project = design.architecture?.project;
  const projectName = project?.name || design.name;
  const service = services.find((s) => s.name === owner[0]),
    current = design.modules.find((m) => m.name === module[0] && m === ctx.selected);
  const isModule = view === "module" || view === "module-config";
  const bad =
    (view === "service" && (!service || owner.length !== 1 || module.length)) ||
    (isModule && (!current || module.length !== 1 || owner.length));
  if (bad) {
    heading.replaceChildren(groupTitle("Item unavailable"));
    root.append(
      el(
        "p",
        { role: "alert" },
        "Check this link. A single existing " + (isModule ? "module" : "service") + " is required.",
      ),
      button("Back to overview", "arrow", () => go("overview")),
    );
    return;
  }
  const title =
    view === "overview"
      ? projectName
      : view === "service"
        ? service.name
        : isModule
          ? current.name
          : pages[view];
  document.title = [
    title,
    view === "module-config" ? "Configuration" : null,
    view === "overview" ? null : projectName,
    "Kimepop",
  ]
    .filter(Boolean)
    .join(" · ");
  const info =
    view === "overview"
      ? meta(
          project?.version && ["layers", "Version " + project.version],
          ["terminal", runtime(design)],
          ["db", databases[dataSource(design)]],
          [workspace ? "folder" : "file", workspace ? "Project folder" : example ? "Example" : "Draft"],
        )
      : isModule
        ? meta(["cube", "Module"], ["server", ownerOf(current, design)])
        : view === "service"
          ? meta(["server", "Service"], ["terminal", runtime(service)])
          : meta(["folder", projectName]);
  heading.replaceChildren(groupTitle(title, info));
  if (view === "overview") {
    heading.append(
      actions(
        button("View schema", "workflow", () => go("schema")),
        button(workspace ? "Manage project" : "Configure project", "sliders", () => ctx.settings()),
      ),
    );
    dashboard(ctx, services, example);
  } else if (view === "project-settings") projectSettings(ctx);
  else if (isModule) {
    const all = button("All modules", "cube", () => go("modules"));
    if (managed(current)) heading.append(all);
    else heading.append(el("div", { class: "module-controls" }, moduleViews(ctx, current), all));
    if (view === "module-config" && !managed(current)) moduleConfiguration(ctx, current);
    else moduleDetail(ctx, current);
  } else if (view === "service") {
    heading.append(
      button(workspace ? "Project services" : "All services", "server", () => go("service-list")),
    );
    serviceDetail(ctx, service);
  } else if (view === "modules") {
    resourceList(
      ctx,
      "Modules",
      design.modules,
      (m) => moduleRow(ctx, m, true),
      "Add module",
      () => ctx.moduleDialog(),
      "Add a module to describe your first resource.",
      { search: m => [ctx.labels.service(ownerOf(m, design))?.label, ctx.labels.archived(m) && "Archived"]
        .filter(Boolean).join(" ") },
    );
  } else if (view === "service-list") {
    if (ctx.loadMembers) return workspaceServices(ctx);
    heading.append(button("Service architecture", "workflow", () => go("services")));
    resourceList(
      ctx,
      "Services",
      services,
      (s) => serviceRow(ctx, s),
      "Create service",
      ctx.createService,
      "No services available.",
      { search: s => ctx.labels.terms(s.name) },
    );
    root.append(
      hint(
        workspace
          ? "This page shows the open project. Open its workspace folder to see sibling services."
          : "A service has its own runtime and database. Add a module to share an existing service.",
      ),
    );
  }
}

// A short route into the task, tailored to what can be done at this stage.
// Actions use the same draft and permission guards as the shell navigation.
function inspectionGuide(service) {
  const command = service.runtime === "go" ? "kimepop-go" : "kimepop";
  const items = [
    ["inspect", "Show the database, identity setup and modules."],
    ["validate", "Check declarations and references."],
    ["graph --dot", "Print relationships in Graphviz format."],
    ["routes", "List API routes and required permissions."],
    ["permissions matrix", "Compare route grants for the roles in the seed file."],
    ["permissions explain --help", "Check synthetic actor and record facts. Verify live access in API testing."],
  ];
  if (service.workflow && /^[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z][A-Za-z0-9]*)*$/.test(service.workflow))
    items.push(["workflow show " + service.workflow, "Show statuses and transitions for this module."]);
  return el(
    "details",
    { class: "guide-help" },
    el("summary", {}, "Inspect a generated service", icon("down")),
    el("p", {}, "Run these read-only commands in the generated ", el("strong", {}, service.name),
      " folder. They read saved specs, so draft edits won’t appear."),
    el("div", { class: "key-help" }, ...items.map(([args, hint]) =>
      el("div", {}, el("code", {}, command + " " + args), el("small", {}, hint)))),
  );
}

function commandReference(dialog, runtime, read) {
  const summary = el("summary", {}, "CLI reference and downloads", icon("down"));
  const content = el("div", { class: "guide-files" });
  const details = el("details", { class: "guide-help" }, summary, content);
  const name = runtime === "go" ? "kimepop-go" : "kimepop";
  let current;
  const stop = () => {
    current?.abort();
    current = undefined;
    content.replaceChildren();
  };
  async function readFiles() {
    stop();
    const controller = new AbortController();
    current = controller;
    const notice = el("p", { role: "status" }, "Reading the local CLI reference…");
    content.append(notice);
    try {
      const files = await read(runtime, controller.signal);
      if (controller.signal.aborted || !details.open || !dialog.open) return;
      if (files.runtime !== runtime || !files.version) throw Error();
      const rows = el("div", { class: "wb-list" });
      const add = (label, file, source, type = "text/plain") => {
        if (!source || typeof source !== "string") throw Error();
        const save = button(label, "download", () => downloadFile(file, type, source), "wb-row plain");
        rows.append(save);
      };
      add("Download field types", name + "-fields.txt", files.fields);
      if (runtime === "go") {
        add("Download module schema", name + ".schema.json", files.schema, "application/json");
        for (const shell of ["Bash", "Zsh", "Fish"])
          add("Download " + shell + " completion", name + "." + shell.toLowerCase() + ".txt", files[shell.toLowerCase()]);
      }
      notice.replaceChildren(el("code", {}, name + " " + files.version));
      if (runtime === "go")
        notice.append(el("span", {}, "Shell completions download as text. Review the file before installing it."));
      content.append(rows);
    } catch (error) {
      if (controller.signal.aborted || !details.open || !dialog.open) return;
      const retry = button("Try again", "refresh", () => {
        summary.focus({ preventScroll: true });
        readFiles();
      });
      content.replaceChildren(
        el("p", { role: "alert" }, error.httpStatus === 422 ? error.message.trim() : "Could not read the CLI reference."),
        el("div", { class: "guide-retry" }, retry),
      );
    }
  }
  details.addEventListener("toggle", () => details.open ? readFiles() : stop());
  dialog.addEventListener("close", stop, { once: true });
  return details;
}

export function projectGuide({ name, service, folder, directory, go, projects, examples, reference }) {
  const list = el("div", { class: "wb-list" });
  const context = directory ? "Service workspace" : folder ? "Project folder" : "Browser design";
  const body = el("div", { class: "guide-body" }, meta(["folder", name], ["file", context]), list);
  const dialog = modal("Project builder guide", body);
  dialog.classList.add("builder-guide");
  let navigating = false;
  dialog.addEventListener("close", () => {
    if (navigating || document.querySelector("dialog[open]")) return;
    const active = document.activeElement;
    if (active !== document.body && active?.getClientRects().length) return;
    // The trigger can disappear when the rail changes into a phone menu.
    const mobile = document.querySelector("#top .mobile");
    const trigger = mobile?.getClientRects().length ? mobile : document.querySelector('#rail button[aria-label="Guide"]');
    trigger?.focus({ preventScroll: true });
  }, { once: true });
  function task(label, glyph, description, visit) {
    const info = pair(label, description);
    const hint = info.querySelector("small");
    hint.id = "guide-task-" + list.childElementCount;
    const button = row(label, symbol(glyph), info, null, () => {
      navigating = true;
      dialog.close();
      visit();
    });
    button.setAttribute("aria-describedby", hint.id);
    list.append(button);
  }
  if (directory) {
    task(
      "Find service",
      "search",
      "Find a service by name or module. Open it to edit fields, set up its database or start its server.",
      directory.find,
    );
    task(
      "Workspace guide",
      "layers",
      "Learn how services share sign-in and keep their data separate.",
      directory.explain,
    );
  } else if (folder) {
    task(
      "Set up project",
      "checklist",
      "Check the database, set up the first administrator and start the server.",
      () => go("setup"),
    );
    task("Modules", "cube", "Edit fields and rules. Review the file changes before applying them.", () =>
      go("modules"),
    );
    task(
      "Migrations & backfills",
      "sequence",
      "Preview how a change will affect stored records. Take a backup before applying it.",
      () => go("migrations"),
    );
    task("Identity & access", "encrypted", "See where accounts live and choose how people sign in.", () =>
      go("services"),
    );
    task("Project console", "grid", "Manage records, explore the API and run tests.", () => go("console"));
  } else {
    task("New project", "plus", "Choose Go or Node.js, a database and how people sign in.", projects.create);
    task("Add module", "cube", "Group the fields and rules for one resource, such as an order.", () =>
      go("create-module"),
    );
    task("Schema designer", "workflow", "Connect modules and select a field to edit its rules.", () =>
      go("schema"),
    );
    task(
      "Set up IAM",
      "encrypted",
      "Manage accounts in this app, in a separate service or with your own provider.",
      () => go("services"),
    );
    task(
      "Open project",
      "folder",
      "Use Generate project to download a ZIP. Extract it and open the folder here to run the app.",
      projects.open,
    );
  }
  task(
    "All projects",
    "layers",
    "Switch projects or import a saved design as a new copy.",
    projects.projects,
  );
  task("Service examples", "book", "Compare identity and service layouts in a separate draft.", examples);
  body.append(
    el(
      "details",
      { class: "guide-help" },
      el("summary", {}, "Keyboard shortcuts", icon("down")),
      keyboardHelp(!!directory),
    ),
  );
  if (!directory) {
    body.append(
      inspectionGuide(service),
      el(
        "details",
        { class: "guide-help" },
        el("summary", {}, "Field types and CLI notation", icon("down")),
        el(
          "p",
          {},
          "Go and Node.js share 42 field types. Search by name or purpose. Use object for nested properties, Array for a list, ref for a link and enum for allowed values.",
        ),
        el(
          "p",
          {},
          "The CLI uses ! for required fields and [] for arrays. The first status is the starting state unless you choose another in Workflows.",
        ),
      ),
    );
  }
  if (!directory && reference) body.append(commandReference(dialog, service.runtime, reference));
  if (!folder && !directory)
    body.append(
      el(
        "p",
        { class: "guide-note" },
        "Save design downloads an editable JSON copy. It stays separate from the generated source code.",
      ),
    );
}
