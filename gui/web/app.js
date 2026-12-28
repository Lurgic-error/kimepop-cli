const startup = document.querySelector("#startup");
startup.querySelector("button").onclick = () => location.reload();
const [
  {
    databases,
    projectModel,
    canAddField,
    servicePlans,
    serviceDesign,
    pruneProfiles,
    issuerDefault,
    relatedModules,
    referenceTitle,
    checkPlacement,
    moduleImpact,
    checkFieldChange,
    statusUse,
    revisedFieldMap,
    checkModuleGroup,
    nodeDatabases,
    available,
    exact,
    managed,
    scalarOnly,
    field,
    moduleSpec,
    parentModule,
    namingAvailable,
    starter,
    blank,
    plan,
    commands,
    readDesign,
    checkPortableValues,
    designBytes,
    checkProject,
    checkModule,
    checkDesignModules,
    checkNumbering,
    numberingOptions,
  },
  {
    el,
    workflowState,
    responsiveChoices,
    focusChoice,
    sourceDestination,
    sourceCopyResult,
    copyPending,
    copyLocation,
    icon,
    button,
    describeControl,
    action,
    label,
    input,
    checkbox,
    picker,
    issuerPicker,
    panel,
    modal,
    guardEditor,
    editorReturn,
    guardDialog,
    notify,
  },
  { projectPage, projectGuide, pages },
  { rememberFolder, forgetFolder, projectSwitcher, newDraft, rememberSource, sourceDesign },
  { draftStore, packDraft, fileDetails, recoveryPage, showConflict },
  { validateOptions, scopeChoices, scopeError },
  { renderConsole, shortcuts, titleOf, identityMenu, serviceExamples, openServiceDraft, moduleScope },
  { viewPicker, historyFor, fieldDialog, relationshipDialog, diagram, stopDiagram, settingsSummary, pluralControl },
] = await Promise.all([
  import("./design.mjs"),
  import("./ui.js"),
  import("./workbench.js"),
  import("./project-switcher.js"),
  import("./drafts.js"),
  import("./field-options.mjs"),
  import("./console.js"),
  import("./schema.js"),
]).catch((error) => {
  startup.setAttribute("aria-busy","false");
  startup.setAttribute("role","alert");
  startup.classList.replace("state-loading","state-error");
  startup.querySelector("h2 span").textContent = "The builder couldn’t load";
  startup.querySelector("p").textContent =
    "Reload the builder. If this continues, restart the local GUI to load the current editor files.";
  startup.querySelector("button").hidden = false;
  throw error;
});

let activeView, schemaView, pageController, consoleReady;
function syncRoute() {
  const params = new URLSearchParams(location.search);
  const view =
    params.getAll("view").length > 1
      ? "ambiguous"
      : params.get("view") || (params.has("module") ? "fields" : "overview");
  schemaView = view === "schema";
  activeView = view && view !== "schema" && view !== "fields" ? view : "";
}
syncRoute();
const $ = (selector) => document.querySelector(selector);
const fragments = new URLSearchParams(location.hash.slice(1)).getAll("project");
const projectFragment = location.hash;
const serviceKeys = new URLSearchParams(location.search).getAll("service");
const session = fragments[0];
const serviceKey = serviceKeys[0];
const storageKey = serviceKey ? "kimepop.service." + serviceKey : "kimepop.design.1";
// Hosts predating projectScope cannot safely identify a reopened folder.
// Never persist the browser's private folder access token as a preference.
const layoutFallback = crypto.randomUUID();
let unavailable =
  fragments.length > 1 ||
  serviceKeys.length > 1 ||
  (fragments.length && (!session || serviceKey)) ||
  (serviceKeys.length && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(serviceKey));
let workspace, workspaceDirectory;
const store = !session && !unavailable ? await draftStore(storageKey) : null;
let design = store?.data || starter();
// A legacy service may have no portable project definition yet. Keep its
// temporary selections stable without turning a page visit into a source edit.
const provisionalMaps = new WeakMap();
function rememberMemberMap(map) {
  // A legacy service has no authored map. Across document loads (Back or
  // reload), keep the temporary IDs only for the exact unchanged source.
  // Never place a grant, design or field values in the history entry.
  if (!workspace?.membership || workspace.deployment || !workspace.projectScope || !workspace.revision ||
      JSON.stringify(design) !== JSON.stringify(workspace.design)) return;
  const { projectScope, revision } = workspace;
  const saved = history.state?.memberMap;
  const items = [map.project, ...map.services, ...map.resources];
  if (saved?.projectScope === projectScope && saved.revision === revision &&
      Array.isArray(saved.ids) && saved.ids.length === items.length &&
      new Set(saved.ids).size === items.length &&
      saved.ids.every(id => typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))) {
    items.forEach((item, index) => { item.id = saved.ids[index]; });
  } else {
    const memberMap = { projectScope, revision, ids: items.map(item => item.id) };
    history.replaceState({ ...history.state, memberMap }, "");
  }
}
let recoverDraft;
if (serviceKey && !store?.data && !store?.invalid) unavailable = true;
let selected = design.modules[0];
let cliText, draftGuard, resumeNavigation;
const editorGuards = new WeakMap();
let cursor = history.state?.cursor ?? 0;
history.replaceState({ ...history.state, cursor }, "");
history.scrollRestoration = "manual";
function guard(dirty, discard, editor) {
  draftGuard = { dirty, discard, resume: editor && editorReturn(editor) };
}
function leaveDraft(next) {
  if (!draftGuard?.dirty()) return next();
  const prompt = modal(
    "Unsaved changes",
    el(
      "div",
      { class: "body" },
      el("p", {}, "Leaving this page will discard the unsaved settings for " + design.name + "."),
    ),
  );
  prompt.append(
    el(
      "footer",
      {},
      button("Keep editing", null, () => {
        prompt.close();
        draftGuard?.resume?.();
      }),
      button(
        "Discard changes",
        null,
        () => {
          draftGuard.discard();
          prompt.close();
          next();
        },
        "danger",
      ),
    ),
  );
}
function resolveModule(names) {
  const ids=new URLSearchParams(location.search).getAll("memberId");
  if(names.length!==1||ids.length>1)return;
  const matches=design.modules.filter(m=>m.name===names[0]&&(!ids.length||design.architecture?.services.some(s=>s.id===ids[0]&&s.name===(m.service||design.name))));
  return matches.length===1?matches[0]:undefined;
}
function moduleParams(module) {
  if(!module || !design.architecture) return {};
  const owner = design.architecture.services.find(s=>s.name===(module.service||design.name));
  if(!owner) return {};
  const scoped = new URLSearchParams(location.search).has("memberId") ||
    design.modules.some(m=>m!==module && m.name===module.name);
  return scoped ? {memberId:owner.id} : {};
}
function moduleChoices(){
  const seen=new Set(), repeated=new Set();
  for(const m of design.modules){
    if(seen.has(m.name))repeated.add(m.name);
    seen.add(m.name);
  }
  const ids=new Map(design.architecture?.services.map(s=>[s.name,s.id]));
  return design.modules.map(m=>{
    const owner=m.service||design.name;
    return {m,title:repeated.has(m.name)?m.name+" · "+owner:m.name,
      params:repeated.has(m.name) || (schemaView && (repeated.size || new URLSearchParams(location.search).has("memberId")))
        ? {memberId:ids.get(owner)}:{}};
  });
}
async function transfer(source,module) {
  if (workspace) return;
  const draft=design;
  const {signal}=pageController;
  const active=()=>!signal.aborted && draft===design && !workspace;
  try {
    const {transferDialog}=await import("./module-transfer.js");
    if(!active())return;
    transferDialog({design,source,module,active,apply(reviewed){
      const owner=reviewed.destination.name;
      design=reviewed.next;
      moduleFilter="";
      selected=design.modules.find(m=>(m.service||design.name)===owner&&m.name===reviewed.names[0]);
      if(module)openView("module",selected.name,moduleParams(selected),true);
      else openView("service",null,{owner},true);
      notify((reviewed.copy?"Copied to ":"Moved to ")+owner+" in this design.");
    }});
  }catch(error){
    if(active())notify(error instanceof TypeError?"Restart the local builder to load module transfers.":error.message);
  }
}
function schemaOwners(invalidFocus, invalidOwner) {
  const modules = new Map();
  for (const m of design.modules) {
    const name = m.service || design.name;
    if (!modules.has(name)) modules.set(name, []);
    modules.get(name).push(m);
  }
  const owners = projectModel.ownersOf(design).filter((s) => modules.has(s.name));
  const query = input(history.state?.schemaSearch || "", {
    type: "text",
    role: "searchbox",
    "aria-label": "Find a service or module",
    placeholder: "Find a service or module",
    maxlength: 128,
  });
  const results = el("div", { class: "schema-owner-results" });
  query.onkeydown = (event) => {
    if (event.key === "Escape" && query.value) {
      event.preventDefault();
      event.stopPropagation();
      query.value = "";
      query.oninput();
    }
  };
  const message = invalidFocus
    ? "That field is unavailable. Open its service to find the current field."
    : invalidOwner
      ? "This link doesn’t identify one service. Choose a service below."
      : "";
  const box = panel(
    "Service schemas",
    "server",
    el(
      "label",
      { class: "schema-owner-search" },
      el("span", {}, "Find a service or module"),
      icon("search"),
      query,
    ),
    el(
      "div",
      {},
      message ? el("p", { role: "alert", class: "schema-owner-alert" }, icon("attention"), message) : null,
      results,
    ),
    owners.length,
  );
  box.classList.add("schema-owners");
  const count = box.querySelector("h2 small");
  count.setAttribute("aria-live", "polite");
  const choices = owners.map((s, i) => {
    const owned = modules.get(s.name);
    const fields = owned.reduce((n, m) => n + m.fields.length, 0);
    const profile = [s.runtime === "go" ? "Go" : "Node.js", databases[s.database] || s.database].join(" · ");
    const description = el("span", { class: "schema-owner-meta", id: "schema-meta-" + i }, profile);
    const names = owned.map((m) => m.name);
    const detail = el("span", { class: "schema-owner-modules", id: "schema-modules-" + i });
    const fieldCount = el(
      "span",
      { class: "schema-owner-total", id: "schema-fields-" + i },
      String(fields),
      el("span", {}, fields === 1 ? " field" : " fields"),
    );
    const row = el(
      "button",
      {
        type: "button",
        class: "schema-owner-row",
        "aria-label": "Schema · " + s.name,
        "aria-describedby": [description.id, detail.id, fieldCount.id].join(" "),
        "data-return-key": "schema-owner-" + s.name,
        onclick() {
          row.focus({ preventScroll: true });
          design.architecture ??= projectModel.architectureFor(design);
          const owner = design.architecture.services.find((v) => v.name === s.name);
          if (!owner) {
            notify("This service is unavailable. Reopen the project.");
            return;
          }
          navigate("schema", null, { memberId: owner.id });
        },
      },
      el(
        "span",
        { class: "schema-owner-name" },
        el("span", { class: "schema-owner-icon" }, icon("server")),
        el("span", {}, el("strong", {}, s.name), description),
      ),
      detail,
      fieldCount,
      icon("arrow"),
    );
    return { row, names, detail, search: [s.name, profile].join(" ").toLowerCase() };
  });
  const refresh = () => {
    const term = query.value.trim().toLowerCase();
    const matches = [];
    for (const { row, names, detail, search } of choices) {
      const hits =
        term && !search.includes(term) ? names.filter((n) => n.toLowerCase().includes(term)) : names;
      if (!hits.length) continue;
      const shown = hits.slice(0, 3);
      detail.replaceChildren(
        ...shown.map((n) => el("code", {}, n)),
        ...(names.length > shown.length
          ? [el("small", {}, "+" + (names.length - shown.length) + " more")]
          : []),
      );
      matches.push(row);
    }
    count.textContent = term ? matches.length + " of " + owners.length : String(owners.length);
    if (!matches.length) {
      results.replaceChildren(
        el(
          "div",
          { class: "schema-owner-empty" },
          el("p", { role: "status" }, "No matching services or modules."),
          button("Clear search", "x", () => {
            query.value = "";
            query.oninput();
            query.focus();
          }),
        ),
      );
      return;
    }
    results.replaceChildren(
      el(
        "div",
        { class: "schema-owner-head", "aria-hidden": "true" },
        ...["Service", "Modules", "Fields", ""].map((name) => el("span", {}, name)),
      ),
      ...matches,
    );
  };
  query.oninput = () => {
    history.replaceState({ ...history.state, schemaSearch: query.value }, "");
    refresh();
  };
  refresh();
  return box;
}

function selectRouteModule() {
  const params = new URLSearchParams(location.search);
  const names = params.getAll("module");
  if (names.length) selected=resolveModule(names);
  else if (schemaView && params.has("memberId")) {
    // A schema may name only a service. Its default module and subsequent
    // edits must stay with that owner on direct visits and history traversal.
    const ids = params.getAll("memberId");
    const owner = ids.length === 1 && design.architecture?.services.find(s => s.id === ids[0]);
    selected = owner ? design.modules.find(m => (m.service || design.name) === owner.name) : undefined;
  }
  else if (!activeView) selected = design.modules[0];
}
if (!session) selectRouteModule();
function navigate(view, name, params) {
  if (view === "create-service" && workspaceParent()) return workspaceLink("create-service")();
  if (view === "schema" && !name && !params?.memberId && !schemaView && selected &&
      new URLSearchParams(location.search).has("module") &&
      design.architecture && new Set(design.modules.map(m=>m.name)).size!==design.modules.length) {
    const owner = design.architecture.services.find(s=>s.name===(selected.service||design.name));
    if (owner) params={...params,memberId:owner.id};
  }
  if(name && selected?.name===name)params={...moduleParams(selected),...params};
  leaveDraft(() => openView(view, name, params));
}
function projectURL(view, name, params = {}) {
  const url = new URL(location.href);
  url.search = "";
  if (serviceKey) url.searchParams.set("service", serviceKey);
  if (view !== "fields" || !name) url.searchParams.set("view", view);
  if (name) url.searchParams.set("module", name);
  if (view === "api" && params.endpoint) url.searchParams.set("endpoint", params.endpoint);
  if (name && ["actions", "endpoints"].includes(view) && params.focusOperation)
    url.searchParams.set("focusOperation", params.focusOperation);
  if (view === "records" && name && params.queue === "inbox") url.searchParams.set("queue", "inbox");
  for (const [key, value] of Object.entries(params))
    if (value && ["parent","owner","node","edge","projectId","resource","property","memberId","focusField","catalogue","lens","deliveries"].includes(key)) url.searchParams.set(key, value);
  return url;
}
function commitView(view, name, params, replaceRoute) {
  const url = projectURL(view, name, params);
  const settings = view === "project-settings";
  const owners = settings ? new URLSearchParams(location.search).getAll("owner") : [];
  const returnKey = document.activeElement?.closest("[data-return-key]")?.dataset.returnKey;
  history.replaceState({ ...history.state, top: $("#editor").scrollTop, returnKey }, "");
  const graph = ["impact","architecture"].includes(view)&&["impact","architecture"].includes(activeView)
    ? history.state?.graph : undefined;
  if (replaceRoute) history.replaceState({ cursor, graph }, "", url);
  else
    history.pushState(
      {
        cursor: ++cursor,
        graph,
        fromView: activeView || (schemaView ? "schema" : "fields"),
        fromModule: selected?.name,
        fromMemberId: settings ? moduleParams(selected).memberId : undefined,
        fromOwner: owners.length === 1 ? owners[0] : undefined,
      },
      "",
      url,
    );
  syncRoute();
  if (name) selected = resolveModule([name]);
  else if (schemaView && params.memberId) selectRouteModule();
  ancestors = [];
}
function openView(view, name, params = {}, replaceRoute = false, mapSignal) {
  commitView(view, name, params, replaceRoute);
  render(mapSignal);
  $("#editor").scrollTo(0, 0);
  $("h1")?.focus({ preventScroll: true });
  if (view === "schema" && name && selected && !params.focusField) {
    const panel = $("#module .schema-panel");
    const module = selected;
    const heading = document.activeElement;
    const mode = $("#heading .views");
    requestAnimationFrame(() => {
      // The view switch can focus its own toggle after openView returns.
      // A subsequent keyboard or pointer target takes precedence over the
      // deferred camera move, which would also focus the module title.
      if (!panel?.isConnected || (document.activeElement !== heading && !mode?.contains(document.activeElement))) return;
      panel.dispatchEvent(new CustomEvent("reveal-module", { detail: module }));
    });
  }
}
const tenantViews = new Set([
  "console",
  "setup",
  "tenants",
  "environment",
  "account-policy",
  "connections",
  "migrations",
  "indexes",
  "backups",
  "server",
  "users",
  "roles",
  "records",
  "reports",
  "api",
  "docs",
  "audit",
  "jobs",
  "events",
  "files",
  "tests",
]);
const allowedView = (view) => {
  if (view === "api-keys")
    return !!workspace && !workspace.deployment && workspace.design?.runtime === "go" && !workspace.design.enterprise;
  return !workspace?.deployment || tenantViews.has(view);
};
function workspaceParent() {
  if (!workspace?.membership || workspace.deployment) return;
  const parent = sessionStorage.getItem("kimepop.workspace-entry." + session);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parent)) return;
  return parent;
}
async function returnToWorkspace(parent, trigger, map) {
  // A saved member URL may be opened after a completely different project.
  // Only traverse a known parent entry, preserving its filters, scroll and focus.
  const nav = window.navigation;
  const prior = nav?.currentEntry && nav.entries()[nav.currentEntry.index - cursor - 1];
  const url = prior?.url && new URL(prior.url);
  if (!map && url && url.origin === location.origin && url.pathname === "/" &&
      url.hash === "#project=" + parent && parent === workspaceParent())
    return leaveDraft(() => nav.traverseTo(prior.key));

  // For direct links (and browsers without navigation entries), verify the
  // remembered parent and this exact service before offering to leave a draft.
  const { signal } = pageController;
  const source = location.href;
  const name = workspace.design.name;
  trigger.disabled = true;
  trigger.setAttribute("aria-busy", "true");
  try {
    const { services } = await requestFor(parent, "/service", { action: "directory", name, member: session }, signal);
    if (signal.aborted || source !== location.href || document.querySelector("dialog[open]")) return;
    if (parent !== workspaceParent() || !services.some((s) => s.name === name))
      throw Error("Workspace changed");
    const openParent = workspaceLink(undefined, map);
    openParent();
  } catch {
    if (!signal.aborted && source === location.href)
      notify("Could not verify this service’s workspace. Reopen it from the project directory.");
  } finally {
    trigger.disabled = false;
    trigger.removeAttribute("aria-busy");
  }
}
// Only a workspace navigation can grant sibling API discovery. Load the
// selected operation under its own private session without transferring the
// previous service's request draft, bearer, or query and header values.
function workspaceEndpoints(signal) {
  const parent = workspaceParent();
  if (!parent || activeView !== "api") return;
  const load = () => requestFor(parent, "/service", {
    action: "endpoints", member: session, name: workspace.design.name,
  });
  async function open(entry, revision, current) {
    const { session: target } = await requestFor(parent, "/service", {
      name: entry.service, revision,
    });
    signal.throwIfAborted();
    const result = await requestFor(target, "/admin", {
      action: "studio-endpoint", revision: entry.revision, route: entry.id, module: entry.module,
    });
    signal.throwIfAborted();
    if (!current()) return;
    if (target === session) return result;
    leaveDraft(() => {
      if (signal.aborted || !current() || parent !== workspaceParent()) return;
      const search = new URLSearchParams({ view: "api", module: result.module, endpoint: result.route });
      sessionStorage.setItem("kimepop.workspace-entry." + target, parent);
      location.assign("/?" + search + "#project=" + target);
    });
  }
  return { load, open };
}
// A member may inspect only its own saved transition in its parent map.
// Keep the actual draft, review and write in the workspace's normal flow.
async function workflowDeliveries(ctx) {
  const source = ctx.selected;
  const owner = source.service || ctx.design.name;
  const parent = workspaceParent();
  const current = () => !ctx.signal.aborted && source === selected && ctx.design === design &&
    ctx.workspace === workspace && parent === workspaceParent();
  if (!current()) return;
  let a;
  if (ctx.workspace) {
    if (!parent || !ctx.loadMembers) throw Error("Open the service from its workspace to configure deliveries.");
    if (!ctx.persisted) throw Error("Review the module changes and save the workflow before configuring a delivery.");
    // Recheck the actual member session as well as the two source revisions.
    const [, root, child] = await Promise.all([
      ctx.loadMembers(), requestFor(parent, "/project", {}), ctx.request("/project", {}),
    ]);
    if (!current()) return;
    if (child.revision !== ctx.workspace.revision || root.drift)
      throw Error("The service changed. Reopen it from the workspace before configuring a delivery.");
    const snapshot = await requestFor(parent, "/architecture", {revision:root.revision});
    if (!current()) return;
    if (snapshot.drift || snapshot.revision !== root.revision)
      throw Error("Review the workspace architecture first. The saved service ownership changed.");
    a = snapshot.architecture;
  } else a = design.architecture || projectModel.architectureFor(design);
  const owners = a.services.filter(s => s.name === owner && !s.archived);
  const resources = a.resources.filter(m => m.service === owner && m.name === source.name && !m.archived);
  if (owners.length !== 1 || resources.length !== 1)
    throw Error("Review this module and its service in Architecture before adding a delivery.");
  const params = {projectId:a.project.id, node:owners[0].id, resource:resources[0].id, deliveries:"transitions"};
  if (!parent) {
    design.architecture = a;
    return navigate("architecture", null, params);
  }
  leaveDraft(() => {
    if (!current()) return;
    const url = new URL("/", location.href);
    url.search = new URLSearchParams({view:"workspace", map:"architecture", ...params});
    url.hash = "project=" + parent;
    history.replaceState({...history.state, top:$("#editor").scrollTop, returnKey:"transition-deliveries"}, "");
    location.assign(url);
  });
}
function workspaceLink(task, map) {
  const parent = workspaceParent();
  if (!parent) return;
  if (task === "local-sign-in" && sessionStorage.getItem("kimepop.workspace-local." + parent) !== "available")
    return;
  return (member) =>
    leaveDraft(() => {
      if (parent !== workspaceParent())
        return notify("This workspace changed. Reopen it from the project directory.");
      const url = new URL("/?view=workspace", location.href);
      if (map) url.searchParams.set("map", map);
      else if (task) url.searchParams.set("task", task);
      else if (member) url.searchParams.set("member", member);
      if (activeView === "service-list") {
        const serviceReturn = document.activeElement?.closest("[data-return-key]")?.dataset.returnKey;
        history.replaceState({ ...history.state, top: $("#editor").scrollTop, serviceReturn }, "");
      }
      url.hash = "project=" + parent;
      location.assign(url);
    });
}
function projectDestinations() {
  if (workspace?.deployment) return [["setup", "Set up project", "checklist"]];
  const choices=moduleChoices();
  const services = new Set([design.name]);
  for (const m of design.modules) if (m.service) services.add(m.service);
  if (design.iam === "standalone") services.add("identity");
  return [
    ...(schemaView ? choices.map(({ m, title, params }) =>
      ["schema", "On diagram · " + title, "workflow", m.name, params]) : []),
    ["overview", "Overview", "home"],
    ["projects", "Projects", "folder"],
    ["architecture","Architecture","layers"],["impact","Impact","workflow"],
    ["project-settings", "Project settings", "sliders"],
    ...(workspace ? [["setup", "Set up project", "checklist"]] : []),
    ["service-list", "Services", "server"],
    ["modules", "Modules", "cube"],
    ["new-project", "New project", "plus"],
    ["create-module", "Add module", "plus"],
    [workspace && !workspaceParent() ? "new-sibling" : "create-service", "Create service", "plus"],
    ...(workspaceParent() ? [["new-sibling", "New service draft", "server"]] : []),
    ...Array.from(services, (owner) => ["service", "Service · " + owner, "server", null, { owner }]),
    ...choices.map(({m,title,params}) => ["module", "Module · " + title, "cube", m.name,params]),
    ...choices
      .filter(({m}) => !managedIAM(m))
      .map(({m,title,params}) => ["module-config", "Configure · " + title, "sliders", m.name,params]),
  ];
}
const findTool =
  unavailable || store?.invalid
    ? null
    : shortcuts(
        navigate,
        allowedView,
        projectDestinations,
        () => !unavailable && !startup.isConnected && !workspaceDirectory,
      );
window.addEventListener("pageshow", (event) => {
  if (
    event.persisted &&
    session &&
    (activeView === "tenants" || (activeView === "service-list" && workspaceParent())) &&
    !workspace?.deployment &&
    !document.querySelector("dialog[open]")
  )
    location.reload();
});
window.addEventListener("popstate", (event) => {
  // A fragment-only change reuses this document, whose request function is
  // bound to the original folder. Restore the old URL before offering to
  // leave, then load the chosen folder in its own document.
  if (location.hash !== projectFragment) {
    event.stopImmediatePropagation();
    const requested = location.hash;
    const restored = new URL(location.href);
    restored.hash = projectFragment;
    history.replaceState({ ...event.state, cursor }, "", restored);
    if (document.querySelector("dialog[open]") || unavailable || recoverDraft) return;
    if (!new URLSearchParams(requested.slice(1)).has("project") && requested) return;
    const next = new URL("/?view=overview", location.origin);
    next.hash = requested;
    if (next.search === location.search) next.searchParams.set("edit", "");
    projects.leave(() => location.replace(next));
    return;
  }
  if (workspaceDirectory || unavailable || recoverDraft) return;
  if (resumeNavigation) {
    const fn = resumeNavigation;
    resumeNavigation = null;
    fn();
    return;
  }
  const delta = event.state?.cursor - cursor;
  if (delta && (draftGuard?.dirty() || document.querySelector("dialog[open]"))) {
    const opened = [...document.querySelectorAll("dialog[open]")].at(-1);
    // Restore the original URL before asking. Cancelling a Navigation API
    // traversal can prevent a second Back attempt from reaching WebKit.
    resumeNavigation = () => {
      const proceed = () => leaveDraft(() => history.go(delta));
      const guarded = opened?.matches(".field-settings") && editorGuards.get(opened);
      if (guarded) guarded(proceed);
      else if (opened) opened.focus();
      else proceed();
    };
    history.go(-delta);
    return;
  }
  cursor = event.state?.cursor ?? 0;
  const old = activeView;
  syncRoute();
  selectRouteModule();
  ancestors = [];
  // Async registers must finish drawing before scroll restoration. A later
  // navigation or user focus takes priority over a late response.
  const ready = render();
  const signal = pageController.signal;
  const initial = document.activeElement;
  Promise.resolve(ready).then(() =>
    requestAnimationFrame(() => {
      if (
        signal.aborted ||
        document.querySelector("dialog[open]") ||
        (document.activeElement !== initial && document.activeElement !== document.body)
      )
        return;
      const key = event.state?.returnKey;
      if (key) {
        const row = Array.from(document.querySelectorAll("[data-return-key]")).find(
          (r) => r.dataset.returnKey === key,
        );
        if (!row) notify("The previous item is no longer in this view.");
        if (row?.closest(".choice-group")) focusChoice(row.closest(".choice-group"));
        else (row?.matches("button:enabled") ? row : row?.querySelector("button:enabled") || $("h1"))?.focus({
          preventScroll: true,
        });
      } else if (activeView === "console") {
        Array.from(document.querySelectorAll("[data-view]"))
          .find((b) => b.dataset.view === old)
          ?.focus({ preventScroll: true });
      }
      $("#editor").scrollTo(0, event.state?.top || 0);
      if (event.state?.offlineReview && workspace && persisted) schemaMigration(false, "resume");
    }),
  );
});
let ancestors = [];
let persisted = true;
let moduleFilter = "";

let saveInProgress, editSession;
window.addEventListener("keydown", (event) => {
  if ((activeView && !["indexes", "workflow"].includes(activeView)) || schemaView || event.defaultPrevented || event.altKey || event.isComposing ||
      !(event.ctrlKey || event.metaKey) || document.querySelector("dialog[open]") ||
      event.target.closest("input,textarea,select,[contenteditable],.options")) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  const action = key === "y" || event.shiftKey ? "Redo" : "Undo";
  const control = $(':is(#heading,.domain-indexes,.domain-workflow) .schema-history [aria-label="' + action + '"]:enabled');
  if (!control) return;
  event.preventDefault();
  control.click();
});
window.addEventListener("pagehide", () => {
  if (store?.edits && !session && !workspace && !unavailable && persisted) editSession?.keep();
});
function remember(snapshot) {
  if (workspace) {
    persisted = (snapshot ?? JSON.stringify(design)) === JSON.stringify(workspace.design);
    return;
  }
  if (!store || store.invalid) return;
  const result = store.store(design, snapshot);
  if (result instanceof Promise) {
    persisted = false;
    if (result === saveInProgress) return;
    saveInProgress = result;
    result.then(status => {
      if (saveInProgress !== result || status === "superseded") return;
      saveInProgress = undefined;
      recordSave(status);
      $(".draft-state")?.replaceChildren(persisted ? icon("check") : icon("pen"), draftState());
    });
    return;
  }
  saveInProgress = undefined;
  recordSave(result);
}
function draftState() {
  return saveInProgress ? "Saving locally…" : persisted ? "Saved locally" : "Draft unsaved";
}
function recordSave(result) {
  if (result === "conflict")
    showConflict(
      () => design,
      save,
      () => {
        persisted = true;
      },
    );
  else if (result === "saved") $("#draft-conflict")?.remove();
  else notify("Browser storage unavailable. Save design before leaving.");
  persisted = result === "saved";
}
window.addEventListener("storage", (event) => {
  if (!session && !unavailable && !store?.invalid && (event.key === storageKey || event.key === null)) {
    remember();
    if (!persisted) $(".draft-state").replaceChildren(icon("pen"), draftState());
  }
});
window.addEventListener("beforeunload", (e) => {
  if (!persisted || (schemaView && draftGuard?.dirty())) e.preventDefault();
});

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function saveCopy(draft) {
  try {
    checkPortableValues(draft);
  } catch (error) {
    modal("Cannot save design", el("div", { class:"body" }, el("p", { role:"alert" }, error.message)));
    return;
  }
  let file = new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" });
  if (file.size > designBytes)
    file = new Blob([JSON.stringify(draft)], { type: "application/json" });
  download(
    file,
    draft.name + ".kimepop.json",
  );
}
function save() {
  saveCopy(design);
}

function edit(title, submit, contents, apply, extra, identity, staged = false) {
  const error = el("p", { role: "alert" });
  const form = el(
    "form",
    {},
    el("div", { class: "body" }, ...contents, error),
    el(
      "footer",
      {},
      extra,
      button("Cancel", null, () => dialog.close()),
      el("button", { class: submit.startsWith("Remove ") ? "danger" : "primary" }, submit),
    ),
  );
  const dialog = modal(title, form);
  // These synchronous editors validate a draft only. Picker options live in
  // the dialog outside the form, and remove themselves on selection.
  const clearError = () => {
    // Live schema validation owns its warning until the whole rule passes.
    if (error.textContent && !error.hasAttribute("data-rule-error")) error.textContent = "";
  };
  form.addEventListener("input", clearError);
  form.addEventListener("change", clearError);
  dialog.addEventListener("click", (event) => {
    if (event.target.closest('[role="option"][aria-selected="false"], [aria-pressed="false"]'))
      clearError();
  }, true);
  form.onsubmit = (e) => {
    e.preventDefault();
    try {
      apply();
      dialog.close();
      dialog.remove();
      if (!staged) render();
    } catch (err) {
      error.textContent = err.message;
      if (error.hasAttribute("tabindex")) error.focus();
    }
  };
  if (form.querySelector("input,textarea,.picker")) {
    const identify = identity || (() => title.toLowerCase() + " in " + (design.name || "this design"));
    editorGuards.set(dialog, guardEditor(dialog, identify, undefined, () => dialog.matches(".field-settings")));
  }
  return dialog;
}

function replace(next) {
  moduleFilter = "";
  activeView = "";
  ancestors = [];
  design = next;
  selected = design.modules[0];
}
function settings() {
  navigate("project-settings");
}
function configureIAM() {
  if (workspace) return projectTools();
  const draft = { ...design };
  const options = el("div", { class: "stack" });
  const iam = picker(
    "Identity and access management",
    {
      none: "Use external identity",
      embedded: "IAM module in this project",
      standalone: "Standalone IAM service",
    },
    draft.iam || "none",
    (v) => {
      if (v !== "standalone") {
        delete draft.iamRuntime;
        delete draft.iamDatabase;
      }
      if (v === "none") delete draft.iam;
      else draft.iam = v;
      refresh();
    },
  );
  function updateDefault() {
    if (draft.iam !== "standalone" || draft.iamDatabase) return;
    refresh();
    options.querySelector('[aria-label^="Database ·"]')?.focus({ preventScroll: true });
  }
  function refresh() {
    options.replaceChildren(runtimeSwitch(draft, refresh));
    if (draft.runtime === "go") {
      options.append(
        label(
          "Database",
          picker("Database", databases, draft.database, (v) => {
            draft.database = v;
            updateDefault();
          }),
        ),
        checkbox("Enterprise profile", draft.enterprise, (v) => (draft.enterprise = v), true),
        el(
          "p",
          {},
          "Enterprise requires PostgreSQL or SQLite, external identity, mutual TLS and access policies.",
        ),
      );
    } else
      options.append(
        label(
          "Database",
          picker("Database", nodeDatabases, draft.nodeDatabase, (v) => {
            draft.nodeDatabase = v;
            updateDefault();
          }),
        ),
        el(
          "p",
          {},
          "All four databases support IAM. SQL profiles store JSON documents for bounded collections.",
        ),
      );
    options.append(label("Identity and access management", iam));
    if (draft.iam === "standalone")
      options.append(
        issuerPicker(draft.iamRuntime || draft.runtime, (runtime) => {
          if (runtime !== draft.runtime) draft.iamRuntime = runtime;
          else delete draft.iamRuntime;
          refresh();
          options.querySelector('[aria-label^="IAM runtime"]')?.focus({ preventScroll: true });
        }),
      );
    if (draft.iam === "standalone") {
      const issuer = draft.iamRuntime || draft.runtime;
      const consumer = draft.runtime === "node" ? draft.nodeDatabase : draft.database;
      options.append(
        label(
          "IAM database",
          picker("IAM database", nodeDatabases, draft.iamDatabase || issuerDefault(issuer, consumer), (v) => {
            draft.iamDatabase = v;
          }),
        ),
      );
    }
    options.append(
      el(
        "p",
        {},
        draft.iam === "standalone"
          ? "Identity runs independently in services/identity with a separate database. Configure token verification in each service."
          : draft.iam === "embedded"
            ? "Users, roles and authentication share the main application database."
            : "No local accounts will be added.",
      ),
    );
  }
  refresh();
  const dialog = edit("Configure IAM", "Apply changes", [options], () => {
    checkProject(draft);
    if (
      draft.runtime !== design.runtime ||
      draft.database !== design.database ||
      draft.nodeDatabase !== design.nodeDatabase
    )
      checkModuleGroup(draft);
    servicePlans({ ...draft, database: draft.runtime === "go" ? draft.database : draft.nodeDatabase });
    design = draft;
  });
  dialog.classList.add("domain-form", "domain-task");
}

function namedImpact(noun, names) {
  if (!names.length) return null;
  const label = names.length + " " + noun + (names.length === 1 ? "" : noun === "status" ? "es" : "s");
  return el("p", {}, el("strong", {}, label), " · ", names.join(", "));
}

// Settings belong to the service. Child modules inherit their owner's
// environment without copying it onto every module in the design.
function serviceControls(existing) {
  const labelFor = { go: "Go", node: "Node.js" };
  const saved = design.serviceProfiles?.find((p) => p.name === existing);
  const choices = { go: design.database, node: design.nodeDatabase };
  if (saved) choices[saved.runtime] = saved.database;
  let runtime = saved?.runtime || "inherit";
  const database = el("div");
  function refresh() {
    if (runtime === "inherit") {
      database.replaceChildren(
        el("p", {}, "Uses " + databases[choicesForPrimary()] + " and follows project settings."),
      );
      return;
    }
    database.replaceChildren(
      label(
        "Service database",
        picker(
          "Service database",
          runtime === "go" ? databases : nodeDatabases,
          choices[runtime],
          (v) => (choices[runtime] = v),
        ),
      ),
    );
  }
  function choicesForPrimary() {
    return design.runtime === "go" ? design.database : design.nodeDatabase;
  }
  const control = picker(
    "Service runtime",
    { inherit: "Project default (" + labelFor[design.runtime] + ")", ...labelFor },
    runtime,
    (value) => {
      runtime = value;
      refresh();
    },
  );
  const box = el("div", { class: "service-settings" }, label("Service runtime", control), database);
  refresh();
  return {
    box,
    profiles(name) {
      const list = (design.serviceProfiles || []).filter((p) => p.name !== name);
      if (runtime !== "inherit") list.push({ name, runtime, database: choices[runtime] });
      return list;
    },
  };
}
function configureService(name) {
  const controls = serviceControls(name);
  const members = design.modules.filter((m) => m.service === name);
  edit(
    "Configure " + name,
    "Save service",
    [
      controls.box,
      namedImpact(
        "module",
        members.map((m) => m.name),
      ),
      el("p", {}, "Applies to this design’s next export. Existing services and their data stay in place."),
    ],
    () => {
      const serviceProfiles = controls.profiles(name);
      const draft = { ...design, serviceProfiles };
      checkModuleGroup(draft, members);
      if (serviceProfiles.length) design.serviceProfiles = serviceProfiles;
      else delete design.serviceProfiles;
    },
  );
}

// A service is owned by its modules. Creating a service and its first
// module together prevents empty or orphan services in exported designs.
function moduleDialog(current, defaultService) {
  if (!current) return navigate("create-module", null, { owner: defaultService });
  const name = input(current.name.split("/").at(-1), { required: "", placeholder: "product" });
  const parent = parentModule(current.name);
  const original = current.name;
  const parents = design.modules.filter((m) => m.service===current.service && m.name === parent);
  // Stay on the same resource after edits, including child modules. A
  // removed item has no detail page and must not resolve to its neighbour.
  function updateLocation(nextName) {
    const url = new URL(location.href);
    if (url.searchParams.get("module") !== original) return;
    if (nextName) {
      url.searchParams.set("module", nextName);
      const params=moduleParams(current);
      if(params.memberId)url.searchParams.set("memberId",params.memberId);
      else url.searchParams.delete("memberId");
    }
    else {
      url.searchParams.delete("module");
      url.searchParams.delete("memberId");
      if (activeView === "module" || (!activeView && !schemaView)) url.searchParams.set("view", "modules");
    }
    history.replaceState(history.state, "", url);
    syncRoute();
  }
  if (workspace?.design.modules.some((m) => m.name === current.name)) {
    name.readOnly = true;
    name.title = "Existing module names are fixed to protect authored code.";
  }
  const plural = name.readOnly
    ? null
    : pluralControl(name, { value: current.plural, singular: current.singular, editing: true, basePath: current.behavior?.basePath });
  const serviceName = input("", { placeholder: "e.g. billing", maxlength: 63 });
  const serviceBox = label("Service name", serviceName);
  const profile = !workspace && !design.enterprise ? serviceControls() : null;
  const services = [...new Set(design.modules.map((m) => m.service).filter(Boolean))];
  const owner = current.service;
  let placementKey = owner ? "owner:" + owner : "module";
  const placement = picker(
    "Placement",
    {
      module: "Module in " + design.name,
      ...Object.fromEntries(services.map((service) => ["owner:" + service, "Module in " + service])),
      service: "Independent service",
    },
    placementKey,
    (v) => {
      placementKey = v;
      showPlacement();
    },
  );
  const placementBox = label("Placement", placement);
  const inherited = el("p");
  const ownership = el("div", { "aria-live":"polite" });
  const affected = design.modules.filter(m=>m.service===owner &&
    (m===current||m.name.startsWith(original+"/"))).map(m=>m.name);
  serviceName.addEventListener("input",showPlacement);
  function showPlacement() {
    placementBox.hidden = !!parent;
    serviceBox.hidden = !!parent || placementKey !== "service";
    if (profile) profile.box.hidden = serviceBox.hidden;
    inherited.hidden = !parent;
    if (parent) {
      const owner = parents.find((mod) => mod.name === parent)?.service || design.name;
      inherited.textContent = "This child belongs to " + owner + " with its parent " + parent + ".";
    }
    const destination=placementKey==="service"?serviceName.value.trim()||"New service":
      placementKey==="module"?design.name:placementKey.slice(6);
    ownership.hidden=!!parent||destination===(owner||design.name);
    if(!ownership.hidden)ownership.replaceChildren(
      el("strong",{},(owner||design.name)+" → "+destination),
      namedImpact("module",affected),
      el("p",{},"This changes the next export. Back up both services and plan data migration before switching callers. Existing records stay in place."),
    );
  }
  showPlacement();
  const domain = input(current.domain || "", { placeholder: "Default", "aria-description": "Leave blank to use the module default." });
  const remove = button(
    "Remove",
    "trash",
    () => {
      const { direct, indirect, contracts } = moduleImpact(design, current);
      if (direct.length || contracts.length) {
        const body = el("div", { class: "body" });
        const review = modal("Module in use", body);
        const go = (next) => {
          review.close();
          editorGuards.get(dialog)(next);
        };
        if (direct.some(edge => edge.child)) body.append(el("p", {}, "Remove child modules first."));
        if (direct.length) {
          body.append(el("h3", {}, "Direct references"),
            el("p", {}, "Review the listed fields. Change the target or remove the reference before removing this module."));
          for (const { source, label, index } of direct) {
            body.append(button("Review " + label, "arrow", () => go(() => openFields(source, false, index ?? 0))));
          }
        }
        if (indirect.length) {
          body.append(el("h3", {}, "Indirect dependents"), el("ul", {},
            ...indirect.map(({ label, via }) => el("li", {}, label + " via " + via))));
        }
        if (contracts.length) {
          const map = design.architecture;
          const service = map.services.find((s) => s.name === (owner || design.name));
          const resource = map.resources.find((r) => r.service === service?.name && r.name === current.name);
          const reviewOwner = () => navigate("architecture", null, {
            projectId: map.project.id,
            node: service?.id,
            resource: resource?.id,
          });
          body.append(el("h3", {}, "Service contracts"),
            el("p", {}, (owner || design.name) + " / " + current.name + " · " +
              contracts.length + (contracts.length === 1 ? " contract" : " contracts")),
            el("p", {}, "Update the linked contracts in Architecture, including disabled links."),
            el("ul", {}, ...contracts.map(id => el("li", {}, id))),
            button("Review architecture", "layers", () => go(reviewOwner)));
        }
        review.append(el("footer", {}, button("Back to module", null, () => review.close())));
        return;
      }
      if(design.architecture){
        const draft={...design,modules:design.modules.filter(m=>m!==current)};
        try{projectModel.validateArchitecture(projectModel.architectureFor(draft),projectModel.ownersOf(draft),draft.modules)}
        catch{return modal("Module in use",el("p",{class:"body"},"Review the service contracts and mapped fields in Architecture before removing this module."))}
      }
      edit(
        "Remove " + current.name + "?",
        "Remove module",
        [
          el("p", {}, "Remove 1 module from " + (current.service || design.name) + " in this design."),
          namedImpact(
            "field",
            current.fields.map((f, i) => f.name || "Unnamed field " + (i + 1)),
          ),
          namedImpact("status", current.statuses),
          namedImpact("action", Object.keys(current.behavior?.customActions || {})),
          current.service && !design.modules.some((m) => m !== current && m.service === current.service)
            ? el("p", {}, "This also removes 1 empty service from the next export · " + current.service)
            : null,
          workspace ? el("p", {}, "Review the source changes separately before applying them.") : null,
        ],
        () => {
          const i = design.modules.indexOf(current);
          design.modules.splice(i, 1);
          pruneProfiles(design);
          if (selected === current) selected = schemaView ? design.modules[0] : undefined;
          updateLocation();
          dialog.close();
        },
      );
    },
    "danger lead",
  );
  const impact = moduleImpact(design, current);
  const dependencies = impact.direct.length || impact.contracts.length
    ? el("details", {}, el("summary", {}, "Module dependencies", icon("down")),
        namedImpact("direct reference", impact.direct.map(e => e.label)),
        namedImpact("indirect dependent", impact.indirect.map(e => e.label + " via " + e.via)),
        namedImpact("service contract", impact.contracts))
    : null;
  const dialog = edit(
    "Edit module",
    "Apply changes",
    [
      label("Module name", name),
      plural?.box,
      label("Domain (optional)", domain),
      ...(!workspace ? [placementBox, serviceBox, profile?.box, inherited,ownership] : []),
      dependencies,
    ],
    () => {
      if (name.value.includes("/")) throw Error("Choose the parent separately.");
      const m = {
        ...moduleSpec((parent ? parent + "/" : "") + name.value.trim()),
        domain: domain.value.trim(),
      };
      plural?.apply(m);
      if (current.behavior) m.behavior = current.behavior;
      if (!workspace) {
        const service = parent
          ? parents.find((mod) => mod.name === parent)?.service
          : placementKey.startsWith("owner:")
            ? placementKey.slice(6)
            : serviceBox.hidden
              ? ""
              : serviceName.value.trim();
        if (
          !parent &&
          !serviceBox.hidden &&
          (!/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(service) ||
            service.toLowerCase() === design.name.toLowerCase())
        )
          throw Error("Enter a distinct service name starting with a letter.");
        if (!serviceBox.hidden && services.some((s) => s.toLowerCase() === service.toLowerCase()))
          throw Error("This service already exists. Choose Add module to use it.");
        if (service) m.service = service;
      }
      const next =
        profile && !serviceBox.hidden ? { ...design, serviceProfiles: profile.profiles(m.service) } : design;
      checkModule(next, m, current);
      const updated = !workspace && checkPlacement(next, current, m);
      if(updated)design.architecture=updated;
      const rename = (key) =>
        key === original || key.startsWith(original + "/") ? m.name + key.slice(original.length) : key;
      for (const other of design.modules) {
        if(other.service!==owner)continue;
        const assigned=other===current||other.name.startsWith(original+"/");
        other.name = rename(other.name);
        for (const f of other.fields)
          if (["ref", "polymorphicRef"].includes(f.type)) f.arg = f.arg.split(",").map(rename).join(",");
        if (!workspace && assigned) {
          if (m.service) other.service = m.service;
          else delete other.service;
        }
      }
      current.domain = m.domain;
      if (m.singular) current.singular = m.singular;
      else delete current.singular;
      if (m.plural) current.plural = m.plural;
      else delete current.plural;
      if (m.name !== original || m.service !== owner) updateLocation(m.name);
      if (next !== design) design.serviceProfiles = next.serviceProfiles;
      pruneProfiles(design);
    },
    remove,
  );
}

function addStatus() {
  const name = input("", { required: "", placeholder: "pending" });
  edit(
    "Add status",
    "Add status",
    [
      label("Status name", name),
      el("p", {}, "The first status is the initial status. Archived records use the archive action."),
    ],
    () => {
      const status = name.value.trim();
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(status))
        throw Error("Start with a letter. Use letters, digits or underscores.");
      if (selected.statuses.includes(status)) throw Error("This status already exists.");
      if (!selected.statuses.length && status === "archived")
        throw Error("Add a starting status before archived.");
      if (selected.statuses.length >= 32) throw Error("Use up to 32 statuses.");
      if (status in Object.prototype) throw Error("Choose another status name.");
      if (selected.behavior?.transitions) selected.behavior.transitions[status] = [];
      selected.statuses.push(status);
    },
  );
}

function guide() {
  const module = design.modules.includes(selected) ? selected : undefined;
  const owner = module?.service || design.name;
  projectGuide({
    name: projects.state().name,
    service: {
      name: owner,
      runtime: design.serviceProfiles?.find(profile => profile.name === owner)?.runtime || design.runtime,
      workflow: module?.statuses?.length ? module.name : undefined,
    },
    folder: workspace,
    directory: workspaceDirectory,
    projects,
    go: navigate,
    examples: serviceExamples,
    reference: workspace?.deployment ? null : (runtime, signal) => requestFor("", "/cli-reference", runtime, signal),
  });
}

function runtimeSwitch(d, update) {
  const group = el("div", { class: "switch", role: "group", "aria-label": "Runtime" });
  for (const runtime of ["go", "node"]) {
    const go = runtime === "go";
    const btn = button(go ? "Go" : "Node.js", null, () => {
      // The Fields toggle saves immediately. Project and IAM forms validate
      // their private drafts on submit, after the database is selected.
      if (d === design && d.runtime !== runtime) {
        const proposed = { ...d, runtime };
        if (runtime === proposed.iamRuntime) delete proposed.iamRuntime;
        try {
          checkModuleGroup(proposed);
        } catch (error) {
          focusChoice(group);
          return notify(error.message);
        }
      }
      if (runtime === d.iamRuntime) delete d.iamRuntime;
      d.runtime = runtime;
      update();
      const parent =
        document.querySelector("dialog .switch") || $(".project-form .switch") || $("#heading .switch");
      if (parent) focusChoice(parent);
    });
    const mark = el(
      "b",
      { class: "runtime-mark " + runtime, "aria-hidden": true },
      go ? icon("gopher") : "JS",
    );
    btn.dataset.choiceLabel = go ? "Go" : "Node.js";
    btn.prepend(mark);
    btn.append(icon("check"));
    describeControl(btn);
    btn.onkeydown = (event) => {
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const target = event.key === "Home" ? "go" : event.key === "End" ? "node" : go ? "node" : "go";
      if (target !== runtime)
        group.querySelector(target === "go" ? "button[data-choice-label=Go]" : 'button[data-choice-label="Node.js"]').click();
    };
    btn.setAttribute("aria-pressed", d.runtime === runtime);
    group.append(btn);
  }
  return responsiveChoices(group);
}

let shortcutSize;
function fieldCountText(module) {
  const count = module.fields.length;
  return count + (count === 1 ? " field" : " fields");
}

function navigation(root, close = () => {}) {
  if (workspaceDirectory) return workspaceDirectory.navigation(root, close);
  const mobile = root.tagName === "NAV";
  if (!mobile) shortcutSize?.disconnect();
  const go = (view, name, params) => {
    close();
    navigate(view, name, params);
  };
  const menu = (name, glyph, view, current = activeView === view) => {
    const b = button(name, glyph, () => go(view));
    b.dataset.destination = view;
    if (current) b.setAttribute("aria-current", "page");
    return b;
  };
  const consoleButton = menu(
    "Console",
    "grid",
    "console",
    !!activeView && !Object.hasOwn(pages, activeView) && activeView !== "setup",
  );
  const identity = identityMenu({
    design,
    workspace,
    activeView,
    allowed: allowedView,
    go,
    mobile,
    consoleButton,
  });
  if (workspace?.deployment) {
    root.replaceChildren(
      el("h3", {}, "Deployment"),
      menu("Set up project", "checklist", "setup"),
      consoleButton,
      identity,
    );
    for (const [view, title, glyph] of [
      ["server", "Server", "terminal"],
      ["records", "Records", "table"],
      ["migrations", "Migrations", "sequence"],
    ]) {
      const b = menu(title, glyph, view);
      if (activeView === view) consoleButton.removeAttribute("aria-current");
      root.append(b);
    }
    return;
  }
  const liveMember = workspaceParent();
  root.replaceChildren();
  if (liveMember)
    root.append(
      button("All services", "layers", (event) => {
        close();
        returnToWorkspace(liveMember, event.currentTarget);
      }),
    );
  const heading = el("h3", {}, "Project");
  const modules = menu(
    "Modules",
    "cube",
    "modules",
    ["modules", "module", "module-config", "create-module"].includes(activeView) ||
      (!schemaView && !activeView),
  );
  const moduleCount = el("small", {}, design.modules.length);
  modules.append(moduleCount);
  describeControl(modules, moduleCount);
  root.append(heading, menu("Overview", "home", "overview"));
  if (liveMember) {
    root.append(button("Architecture", "layers", (event) => {
      close();
      returnToWorkspace(liveMember, event.currentTarget, "architecture");
    }));
  } else root.append(menu("Architecture", "layers", "architecture"), menu("Impact", "workflow", "impact"));
  if (workspace) root.append(menu("Set up project", "checklist", "setup"));
  root.append(
    menu(
      "Services",
      "server",
      "service-list",
      ["service-list", "service", "create-service", "new-sibling"].includes(activeView),
    ),
    modules,
    menu("Schema", "workflow", "schema", schemaView),
    identity,
    consoleButton,
  );
  root.querySelector('[data-destination="schema"]').setAttribute("aria-label", "Project schema");
  const settingsButton = menu("Project settings", "sliders", "project-settings");
  if (workspace && activeView && activeView !== "project-settings")
    root.append(
      el(
        "div",
        { class: "settings-links" },
        settingsButton,
        action("Project tools", "terminal", () => {
          close();
          projectTools();
        }),
      ),
    );
  else root.append(settingsButton);
  const search = input(moduleFilter, {
    "aria-label": "Find module",
    placeholder: "Find module",
    maxlength: 127,
  });
  const clear = action("Clear module search", "x", () => {
    search.value = "";
    filter();
    search.focus();
  });
  const empty = el("p", { class: "no-match", role: "status" }, "No matching modules");
  const shortcuts = el("div", { class: "module-links" });
  const shortcutList = el("div", { class: "shortcut-list" });
  // Index labels once and mount just the shortcuts that fit in the rail.
  // A phone menu can disclose the rest without making Search page through them.
  const choices = moduleChoices().map(choice => ({ ...choice, index: choice.title.toLowerCase() }));
  let shown = [];
  function shortcutRow({ m, title, params }) {
    const b = button(title, "cube", () => go(schemaView ? "schema" : "fields", m.name, params));
    if (!activeView && !schemaView && m === selected) b.setAttribute("aria-current", "page");
    b.title = title;
    const count = el("small", { "data-field-count": m.name, "data-owner":m.service||design.name }, fieldCountText(m));
    b.append(count);
    describeControl(b, count);
    return b;
  }
  function filter() {
    moduleFilter = search.value;
    clear.hidden = !moduleFilter;
    const term = moduleFilter.trim().toLowerCase();
    const matching = term ? choices.filter(choice => choice.index.includes(term)) : choices;
    const remaining = shortcuts.getBoundingClientRect().bottom - shortcutList.getBoundingClientRect().top;
    const capacity = mobile ? 24 : Math.max(0, Math.min(5, Math.floor(remaining / 44)));
    const visible = matching.slice(0, capacity);
    empty.hidden = !!matching.length;
    if (!mobile && shown.length === visible.length && shown.every((item,i) => item === visible[i])) return;
    shown = visible;
    shortcutList.replaceChildren(...visible.map(shortcutRow));
    if (mobile && matching.length > capacity) {
      let offset = capacity;
      const more = button("Show more modules", "down", () => {
        const next = matching.slice(offset,offset + capacity).map(shortcutRow);
        more.before(...next);
        offset += next.length;
        if (offset === matching.length) more.remove();
        next[0]?.focus();
      });
      shortcutList.append(more);
    }
  }
  search.oninput = filter;
  search.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "Enter") e.preventDefault();
    if (e.key === "Escape" && search.value) {
      e.preventDefault();
      clear.click();
    }
    if (e.key === "ArrowDown") shortcutList.firstElementChild?.focus();
    if (e.key === "Enter") shortcutList.firstElementChild?.click();
  };
  const quickTitle = el(
    "h3",
    {},
    "Quick access",
    action("Add module", "plus", () => {
      close();
      moduleDialog();
    }),
  );
  shortcuts.append(
    el(
      "div",
      {},
      quickTitle,
      ...(choices.length
        ? [el("div", { class: "module-filter" }, icon("search"), search, clear), empty, shortcutList]
        : []),
    ),
  );
  root.append(shortcuts);
  const sample =
    activeView === "overview" && !workspace && JSON.stringify(design) === JSON.stringify(starter());
  const shortcut = button("Quick search", "search", () => {
    close();
    findTool();
  });
  const keys = el("small", {}, /Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K");
  shortcut.append(keys);
  describeControl(shortcut, keys);
  const bottom = el(
    "div",
    { class: "bottom" },
    shortcut,
    workspace
      ? button(sourceDesign(session) ? "Return to draft" : "Project directory", "folder", () => {
          close();
          leaveDraft(() => location.assign(sourceDesign(session) || "/?view=projects"));
        })
      : mobile || !sample
        ? button("Open project", "folder", () => {
            close();
            projects.open();
          })
        : null,
    button("Guide", "book", (event) => {
      if (!mobile) event.currentTarget.focus({ preventScroll: true });
      close();
      guide();
    }),
  );
  root.append(bottom);
  filter();
  if (!mobile) {
    shortcutSize = new ResizeObserver(filter);
    shortcutSize.observe(shortcuts);
  }
}
function showMenu() {
  const menuTrigger = $("#top .mobile");
  // WebKit does not focus a clicked button before showing a native dialog.
  menuTrigger.focus({ preventScroll: true });
  const nav = el("nav");
  const dialog = modal("Project builder", nav);
  const observer = new ResizeObserver(() => {
    if (menuTrigger.offsetWidth || !dialog.open) return;
    dialog.close();
    $(".collapse").focus();
  });
  observer.observe(menuTrigger);
  navigation(nav, () => dialog.close());
  dialog.addEventListener("close", () => {
    observer.disconnect();
    navigation($("#rail"));
  });
}

function numberingDialog(m, f, index, { creating = false, restore } = {}) {
  const name = creating ? input("", { required: "", placeholder: "serial", oninput: updateSeries }) : null;
  const moduleTitle = moduleChoices().find((choice) => choice.m === m)?.title || m.name;
  const owner = serviceDesign(design, m);
  const draft = { ...f.numbering };
  const initial = m.behavior?.initialStatus || m.statuses[0];
  const statuses = m.statuses.filter((status) => status !== initial && status !== "archived");
  const statusChoices = Object.fromEntries(statuses.map((status) => [status, status]));
  const note = el("p", { class: "number-note", "aria-live": "polite" });
  const error = el("p", { role: "alert" });
  const set = (key, value) => {
    if (value) draft[key] = value;
    else delete draft[key];
    updateSeries();
  };
  const gapless = checkbox("Gapless numbering", !!draft.gapless, (value) => set("gapless", value), true);
  const issue = picker(
    "Issue number",
    { "": "On creation", ...statusChoices },
    draft.reserveUntil || "",
    (status) => set("reserveUntil", status),
  );
  const voidAt = picker("Void number", { "": "Never", ...statusChoices }, draft.voidOn || "", (status) =>
    set("voidOn", status),
  );
  const form = { ...f.options };
  const sample = el("p", { class: "number-sample", role: "status" });
  const format = input(form.format || "{number}", { maxlength: 180, oninput: updateSeries });
  const width = input(form.width ?? "", {
    inputmode: "numeric",
    placeholder: "No padding",
    oninput: updateSeries,
  });
  const start = input(form.start ?? "", { inputmode: "numeric", placeholder: "1", oninput: updateSeries });
  let month = form.fiscalMonth;
  let scope = form.scope;
  const candidates = scopeChoices(m);
  const scopeLabel = el(
    "div",
    { class: "number-scope" },
    candidates.length
      ? label(
          "Scope field",
          picker(
            "Scope field",
            {
              "": "Choose field",
              ...Object.fromEntries(candidates.map((candidate) => [candidate.name, candidate.name])),
            },
            scope || "",
            (value) => {
              scope = value || undefined;
              updateSeries();
            },
          ),
        )
      : null,
    el(
      "p",
      {},
      candidates.length
        ? "Each code has a separate counter. Saving the source locks this field against edits, including business actions. Use 1–64 letters, digits, underscores or hyphens."
        : "Set Create only on a required string or enum in Field settings. Then return here to choose it as the scope.",
    ),
  );
  const fiscal = picker(
    "Fiscal year starts",
    Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        String(i + 1),
        new Date(Date.UTC(2024, i, 1)).toLocaleString("en", { month: "long", timeZone: "UTC" }),
      ]),
    ),
    String(form.fiscalMonth || 1),
    (v) => {
      month = Number(v);
      updateSeries();
    },
  );
  const fiscalLabel = label("Fiscal year starts", fiscal);
  function updateSeries() {
    const integer = (value) => (!value ? undefined : /^[0-9]+$/.test(value) ? Number(value) : NaN);
    form.width = integer(width.value);
    form.start = integer(start.value);
    form.format = format.value === "{number}" ? undefined : format.value;
    fiscalLabel.hidden = !format.value.includes("{fiscalYear}");
    // Keep disabled choices local so editing a prefix cannot reset the month.
    form.fiscalMonth = fiscalLabel.hidden ? undefined : month;
    scopeLabel.hidden = !format.value.includes("{scope}");
    form.scope = scopeLabel.hidden ? undefined : scope;
    const options = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== undefined));
    refresh();
    try {
      const selectedScope = candidates.find((candidate) => candidate.name === form.scope);
      if (!scopeLabel.hidden && !selectedScope) throw Error(scopeError);
      validateOptions({ ...f, options });
      const now = new Date(),
        year = now.getUTCFullYear();
      sample.textContent =
        "Example · " +
        format.value
          .replaceAll("{number}", String(form.start || 1).padStart(form.width || 0, "0"))
          .replaceAll("{scope}", selectedScope?.type === "enum" ? selectedScope.arg.split(",")[0] : "HQ")
          .replaceAll("{year}", year)
          .replaceAll("{month}", now.toISOString().slice(0, 7))
          .replaceAll("{fiscalYear}", year - (now.getUTCMonth() + 1 < (form.fiscalMonth || 1) ? 1 : 0));
    } catch (e) {
      sample.textContent = "";
      error.textContent = e.message;
      apply.disabled = true;
    }
    return options;
  }
  const apply = el("button", { type: "submit", class: "primary" }, "Apply numbering");
  function submit(event) {
    event.preventDefault();
    if (apply.disabled) return;
    const options = updateSeries();
    if (apply.disabled) return;
    if (Object.keys(options).length) f.options = options;
    else delete f.options;
    if (numberingOptions(draft)) f.numbering = draft;
    else delete f.numbering;
    if (creating) {
      f.name = name.value.trim();
      try {
        const next = structuredClone(design);
        next.modules[design.modules.indexOf(m)].fields.push(f);
        // Validate the new field with its service's projected identities.
        // The saved design and existing IDs stay untouched if the review fails.
        if (next.architecture && projectModel) next.architecture = projectModel.architectureFor(next);
        plan(next);
      } catch (e) {
        error.textContent = e.message;
        name.focus();
        return;
      }
      m.fields.push(f);
    }
    dialog.close();
    render();
    if (!restore)
      $("#module tbody")?.rows[index]?.querySelector(".number-settings")?.focus({ preventScroll: true });
  }
  function refresh() {
    const tracked = !!numberingOptions(draft);
    const notes = [];
    if (draft.reserveUntil) notes.push("Reserved on creation. Issued at " + draft.reserveUntil + ".");
    else notes.push("Issued on creation.");
    if (draft.voidOn) notes.push("Voiding at " + draft.voidOn + " requires a reason and cannot be undone.");
    if (tracked) notes.push("Keep numbered records permanently.");
    if (tracked && workspace)
      notes.push(
        "After applying source changes, use Project tools → Backfill numbers before restarting writes.",
      );
    if (tracked && (owner.runtime === "node" ? owner.nodeDatabase : owner.database) === "mongodb")
      notes.push("MongoDB requires a replica set or mongos.");
    note.textContent = notes.join(" ");
    let message = "";
    try {
      checkNumbering(draft, m.statuses, initial);
    } catch (err) {
      message = err.message;
    }
    error.textContent = message;
    apply.disabled = !!message;
  }
  updateSeries();
  const editor = el(
    "form",
    { onsubmit: submit },
    el(
      "div",
      { class: "body" },
      el(
        "p",
        { class: "number-field" },
        creating ? moduleTitle : moduleTitle + " / " + (f.name || "Field " + (index + 1)),
      ),
      creating ? label("Sequence name", name) : null,
      label("Number format", format),
      el(
        "p",
        {},
        "Use {number} once. Add a prefix, {scope} per code, or {year}, {month} or {fiscalYear} for UTC resets.",
      ),
      el("div", { class: "number-controls" }, label("First number", start), label("Digits", width)),
      fiscalLabel,
      scopeLabel,
      sample,
      el(
        "div",
        { class: "number-policy" },
        gapless,
        el("p", {}, "Failed writes leave the next number available. Voided numbers stay in the register."),
      ),
      el("div", { class: "number-controls" }, label("Issue number", issue), label("Void number", voidAt)),
      !statuses.length
        ? el("p", {}, "Add statuses after the initial status to reserve or void numbers.")
        : null,
      note,
      error,
    ),
    el(
      "footer",
      {},
      button("Cancel", null, () => dialog.close()),
      apply,
    ),
  );
  const dialog = modal(creating ? "Add sequence" : "Numbering", editor);
  if (restore) dialog.addEventListener("close", restore);
  dialog.classList.add("numbering");
  guardEditor(dialog, () => moduleTitle + " / " + (name?.value || f.name || "Field " + (index + 1)));
}

function managedIAM(m) {
  return !!workspace && m?.domain === "iam";
}

function openFields(m, add = false, index = 0) {
  if (managedIAM(m)) return navigate(m.name === "roles" ? "roles" : "users");
  if (schemaView || activeView === "module") {
    openView("fields", m.name, moduleParams(m));
    if (add) $("#add-field")?.click();
    else ($("#module tbody")?.rows[index]?.querySelector("input") || $("#add-field"))?.focus();
    return;
  }
  selected = m;
  const params=moduleParams(m);
  if(params.memberId)history.replaceState(history.state,"",projectURL("fields",m.name,params));
  schemaView = false;
  ancestors = [];
  render();
  if (add) $("#add-field").click();
  else ($("#module tbody")?.rows[index]?.querySelector("input") || $("#add-field")).focus();
}

function configure(m, f, index) {
  const fromDiagram = schemaView;
  fieldDialog({
    edit,
    design,
    m,
    f,
    index,
    parents: ancestors,
    existing: !!workspace,
    openField: fromDiagram ? () => openFields(m, false, index) : null,
    restore: () => {
      if (fromDiagram !== schemaView) return;
      // Native dialog close is queued. Keep a newer keyboard selection
      // intact and only recover focus lost when the editor was redrawn.
      if (document.activeElement && document.activeElement !== document.body) return;
      const target = schemaView
        ? Array.from(document.querySelectorAll(".schema-row button, button.schema-row")).find(
            (row) =>
              row.getAttribute("aria-label") ===
              "Configure " + m.name + "." + (f.name || "Field " + (index + 1)),
          )
        : $("#module tbody")?.rows[index]?.querySelector('[data-option="settings"]');
      target?.focus({ preventScroll: true });
    },
  });
}

function rowFor(m, f, i) {
  const depth = ancestors.length;
  const fields = depth ? ancestors.at(-1).properties : m.fields;
  const number = i + 1;
  function fieldMapping(next) {
    const path = field => field?.name && [...ancestors, field].map(p => p.name).join(".");
    let proposed = next ? fields.map(field => field === f ? next : field) : fields.filter(field => field !== f);
    // Project the whole owning module for validation without mutating the
    // draft while a replacement or removal confirmation is still open.
    for (let level = depth - 1; level >= 0; level--) {
      const parent = ancestors[level];
      const siblings = level ? ancestors[level-1].properties : m.fields;
      proposed = siblings.map(p => p === parent ? { ...p, properties: proposed } : p);
    }
    return revisedFieldMap(design, m, path(f), path(next), proposed);
  }
  // Keep the last valid value in the row and in autosave. Other incomplete
  // fields may still be in progress, so only check dependencies of this edit.
  function accepts(next, restore) {
    const row = () => $("#module tbody").rows[i];
    row().querySelector(".rule-conflict")?.remove();
    try {
      checkFieldChange(m, f, next, design);
      if (design.architecture && (f.name || next?.name)) {
        if (next && next.name !== f.name && fields.some(other => other !== f && other.name === next.name))
          throw Error("Choose a different field name.");
        const mapping = fieldMapping(next);
        if (next && next.name !== f.name) design.architecture = mapping;
      }
      return true;
    } catch (error) {
      restore?.();
      row().cells[1].append(el("p", { class: "rules rule-conflict", role: "alert" }, error.message));
      return false;
    }
  }
  const name = input(f.name, {
    placeholder: "fieldName",
    "aria-label": "Field name " + number,
    oninput: (e) => {
      if (!accepts({ ...f, name: e.target.value })) {
        e.target.value = f.name;
        return;
      }
      f.name = e.target.value;
      settingsButton.setAttribute("aria-label", "Configure " + (f.name || "field " + number));
      more
        .querySelector(".number-settings")
        ?.setAttribute("aria-label", "Numbering for " + (f.name || "field " + number));
      preview();
    },
  });
  const grip = action(
    "Move field " + number,
    "grip",
    () => {
      const positions = Object.fromEntries(fields.map((_, j) => [j, "Position " + (j + 1)]));
      let target = i;
      edit(
        "Move field",
        "Move",
        [
          label(
            "Position for " + (f.name || "field " + number),
            picker("Position", positions, String(i), (v) => (target = Number(v))),
          ),
        ],
        () => {
          fields.splice(i, 1);
          fields.splice(target, 0, f);
          // edit() replaces the table on submit. Follow the item to its new position.
          queueMicrotask(() => $("#module tbody")?.rows[target]?.querySelector(".grip")?.focus());
        },
      );
    },
    "grip",
  );
  const more = el("div", { class: "parameters" });
  function parameters() {
    more.replaceChildren();
    if (f.type === "object") {
      more.append(
        button(
          "Properties (" + f.properties.length + ")",
          "arrow",
          () => {
            ancestors.push(f);
            render();
            $("#add-field").focus();
          },
          "properties",
        ),
      );
    }
    if (exact.includes(f.type)) {
      const inputs = ["Precision", "Scale"].map((title, j) => {
        const control = input(f.arg.split(",")[j] || "", {
          "data-option": title.toLowerCase(),
          inputmode: "numeric",
          maxlength: 2,
          oninput: () => {
            f.arg = inputs.map((n) => n.querySelector("input").value).join(",");
            preview();
          },
        });
        return label(title, control);
      });
      more.append(el("div", { class: "precision" }, ...inputs));
    }
    if (f.type === "objectId")
      more.append(
        input(f.arg, {
          "aria-label": "Model " + number,
          placeholder: "External model (optional)",
          oninput: (e) => {
            f.arg = e.target.value;
            preview();
          },
        }),
      );
    if (f.type === "polymorphicRef" || f.type === "ref") {
      const options = relatedModules(design, m);
      if (f.type === "ref" && options.length) {
        const targets = Object.fromEntries(options.map((other) => [other.name, referenceTitle(m, other)]));
        more.append(
          picker("Related module " + number, targets, f.arg, (v) => {
            f.arg = v;
            preview();
          }),
        );
      }
      // The explicit self-link is useful even before this service has peers.
      if (!options.some((target) => target !== m))
        more.append(button("Add related module", "plus", () => moduleDialog(undefined, m.service), "plain"));
      if (f.type === "ref") return;
      for (const other of options)
        more.append(
          checkbox(
            referenceTitle(m, other),
            f.arg.split(",").includes(other.name),
            (checked) => {
              const set = new Set(f.arg.split(",").filter(Boolean));
              if (checked) set.add(other.name);
              else set.delete(other.name);
              f.arg = [...set].join(",");
              preview();
            },
            true,
          ),
        );
    }
    if (f.type === "sequence") {
      const n = f.numbering || {};
      const settings = button("Numbering", "sliders", () => numberingDialog(m, f, i), "number-settings");
      settings.setAttribute("aria-label", "Numbering for " + (f.name || "field " + number));
      settings.dataset.option = "numbering";
      more.append(settings);
      const summary = [
        n.gapless && "Gapless",
        n.reserveUntil && "Issue at " + n.reserveUntil,
        n.voidOn && "Void at " + n.voidOn,
      ].filter(Boolean);
      if (summary.length) more.append(el("p", { class: "number-summary" }, summary.join(" · ")));
    }
    const hints = {
      secret: "One-way hash. Never enter real secrets here.",
      encrypted:
        serviceDesign(design, m).runtime === "go"
          ? "Configure field keys before starting this service."
          : "Set KIMEPOP_FIELD_KEY on the server. This field is write-only.",
      ...Object.fromEntries(
        managed.map((t) => [
          t,
          serviceDesign(design, m).runtime === "go"
            ? "Enables managed files. Configure storage before startup."
            : "Link an existing file on update. Configure the server file resolver first.",
        ]),
      ),
    };
    if (Object.hasOwn(hints, f.type)) more.append(el("p", {}, hints[f.type]));
    if (f.type === "enum")
      more.append(
        input(f.arg, {
          "aria-label": "Enum values " + number,
          placeholder: "red,green,blue",
          maxlength: 512,
          oninput: (e) => {
            const arg = e.target.value
              .split(",")
              .map((v) => v.trim())
              .join(",");
            // Keep a trailing separator in the input while typing the next
            // option, without publishing an empty value to action inputs.
            if (arg === f.arg + ",") return;
            if (!accepts({ ...f, arg })) {
              e.target.value = f.arg;
              return;
            }
            f.arg = arg;
            preview();
          },
          onchange: (e) => (e.target.value = f.arg),
        }),
      );
  }
  parameters();
  const choices = available(design, depth);
  const type = picker("Type " + number, Object.fromEntries(choices.map((t) => [t, t])), f.type, (v) => {
    if (v === f.type) return;
    function change(target = f) {
      target.type = v;
      delete target.numbering;
      delete target.options;
      target.arg = exact.includes(v) ? "18,2" : "";
      if (v === "object") target.properties = [];
      else delete target.properties;
      if (scalarOnly.includes(v)) target.array = false;
      if (managed.includes(v)) target.required = false;
      return target;
    }
    if (
      !accepts(change({ ...f }), () => {
        render();
        $("#module tbody").rows[i].querySelector(".picker").focus({ preventScroll: true });
      })
    )
      return;
    if (f.options || f.numbering || (f.type === "object" && f.properties.length)) {
      const path = [m, ...ancestors, f].map((part) => part.name || "Field " + number).join(".");
      const settings = [
        settingsSummary(f.options),
        f.numbering?.gapless && "Gapless numbering",
        f.numbering?.reserveUntil && "Issue at " + f.numbering.reserveUntil,
        f.numbering?.voidOn && "Void at " + f.numbering.voidOn,
        f.properties?.length &&
          f.properties.length + " properties · " + f.properties.map((p) => p.name).join(", "),
      ].filter(Boolean);
      const review = edit(
        "Replace field settings?",
        "Change type",
        [
          el("p", {}, "Change 1 field · " + path + " from " + f.type + " to " + v + "."),
          el("p", {}, "Remove " + settings.join(" · ")),
        ],
        change,
      );
      review.addEventListener("close", () =>
        $("#module tbody")?.rows[i]?.querySelector(".picker")?.focus({ preventScroll: true }),
      );
      render();
      return;
    }
    change();
    render();
    const row = $("#module tbody").rows[i];
    (row.querySelector(".parameters input, .parameters button") || row.querySelector(".picker")).focus({
      preventScroll: true,
    });
  });
  const remove = action(
    "Remove field " + number,
    "trash",
    () => {
      if (!accepts(null)) return;
      function drop() {
        fields.splice(i, 1);
        render();
        ($("#module tbody input") || $("#add-field")).focus({ preventScroll: true });
      }
      if (!f.name && !f.properties?.length) return drop();
      edit(
        "Remove field?",
        "Remove field",
        [
          el("p", {}, "Remove 1 field from " + m.name + " · " + (f.name || "Field " + number)),
          namedImpact(
            "nested field",
            (f.properties || []).map((p, i) => p.name || "Field " + (i + 1)),
          ),
        ],
        () => {
          if (design.architecture) design.architecture = fieldMapping(null);
          fields.splice(i, 1);
        },
      );
    },
    "remove",
  );
  const settingsButton = action(
    "Configure " + (f.name || "field " + number),
    "sliders",
    () => configure(m, f, i),
    "configure",
  );
  settingsButton.dataset.option = "settings";
  const rules = settingsSummary(f.options);
  const row = el(
    "tr",
    {},
    el("td", {}, grip),
    el("td", {}, name, rules ? el("p", { class: "rules" }, rules) : null),
    el("td", {}, type, more),
    ...["required", "array"].map((prop) =>
      el(
        "td",
        { class: "flag", "data-flag": prop },
        checkbox(prop + " " + number, f[prop], (checked) => {
          if (!accepts({ ...f, [prop]: checked })) {
            row.querySelector("[data-flag=" + prop + "] input").checked = f[prop];
            return;
          }
          const conflict =
            checked &&
            f.options &&
            prop === "array" &&
            (f.options.default !== undefined ||
              f.options.dynamicDefault ||
              f.options.unique ||
              f.options.index);
          if (conflict) {
            render();
            const path = [m, ...ancestors, f].map((part) => part.name || "Field " + number).join(".");
            const lost = ["default", "dynamicDefault", "unique", "index"]
              .filter((key) => f.options[key] !== undefined)
              .map((key) => settingsSummary({ [key]: f.options[key] }));
            const review = edit(
              "Convert to array?",
              "Convert to array",
              [
                el("p", {}, "Change 1 field · " + path + "."),
                el(
                  "p",
                  {},
                  "Remove " +
                    lost.length +
                    (lost.length === 1 ? " setting · " : " settings · ") +
                    lost.join(" · "),
                ),
              ],
              () => {
                delete f.options.default;
                delete f.options.dynamicDefault;
                delete f.options.index;
                delete f.options.unique;
                if (!Object.keys(f.options).length) delete f.options;
                f[prop] = checked;
              },
            );
            review.addEventListener("close", () =>
              $("#module tbody")
                ?.rows[i]?.querySelector("[data-flag=array] input")
                ?.focus({ preventScroll: true }),
            );
            return;
          }
          f[prop] = checked;
          render();
          $("#module tbody")
            .rows[i].querySelector("[data-flag=" + prop + "] input")
            .focus({ preventScroll: true });
        }),
      ),
    ),
    el("td", {}, el("div", { class: "row-tools" }, settingsButton, remove)),
  );
  if (managed.includes(f.type)) row.querySelector("[data-flag=required] input").disabled = true;
  if (scalarOnly.includes(f.type)) row.querySelector("[data-flag=array] input").disabled = true;
  return row;
}

function fieldsPanel(m) {
  const depth = ancestors.length;
  const fields = depth ? ancestors.at(-1).properties : m.fields;
  const noun = depth ? "property" : "field";
  const add = button("Add " + noun, "plus", () => {
    fields.push(field());
    render();
    $("#module tbody tr:last-child input").focus();
  });
  add.id = "add-field";
  add.disabled = !canAddField(m.fields, depth ? fields : null);
  if (add.disabled)
    add.title = depth && fields.length >= 64 ? "This object has 64 properties." : "This module has 256 fields including nested properties.";
  const table = el(
    "table",
    { class: "module-fields", "aria-label": "Module fields" },
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("th", { scope: "col", "aria-label": "Move " + noun }),
        ...["Field name", "Type", "Required", "Array"].map((text) => el("th", { scope: "col" }, text)),
        el("th", { scope: "col", "aria-label": depth ? "Property actions" : "Field actions" }),
      ),
    ),
    el("tbody", {}, ...fields.map((f, i) => rowFor(m, f, i))),
  );
  return panel(
    depth ? "Properties" : "Fields",
    "table",
    depth
      ? add
      : el(
          "div",
          { class: "wb-actions field-actions" },
          button("Configure module", "sliders", () => navigate("module-config", m.name)),
          add,
        ),
    fields.length
      ? table
      : el(
          "p",
          { class: "empty" },
          depth
            ? "Add properties to define the shape of this object."
            : "Add a field to describe this module.",
        ),
    fields.length,
  );
}

function statusesPanel(m) {
  const items = m.statuses.map((s, i) =>
    el(
      "span",
      { class: "tag " + (s === "active" ? "green" : s === "archived" ? "amber" : "") },
      s,
      action("Remove status " + s, "x", () => {
        const link = statusUse(design, m, s);
        if (link) return notify("Update the link requirements on " + link + " before removing this status.");
        const used = m.fields.find(
          (f) =>
            f.numbering &&
            [f.numbering.reserveUntil, f.numbering.voidOn].some(
              (v) => v && (v === s || (!m.behavior?.initialStatus && i === 0 && v === m.statuses[1])),
            ),
        );
        if (used) return notify("Update numbering for " + used.name + " before removing this status.");
        if (i === 0 && m.statuses[1] === "archived")
          return notify("Choose another initial status before removing this one.");
        if (
          m.statuses.length === 1 &&
          m.behavior?.actions?.length === 1 &&
          m.behavior.actions[0] === "changeStatus"
        )
          return notify("Enable another API operation before removing the last status.");
        if (
          m.behavior?.initialStatus === s ||
          Object.values(m.behavior?.customActions || {}).some(
            (a) =>
              (["workflow", "transitions"].includes(a.builtin) && m.statuses.length === 1) ||
              a.from.includes(s) ||
              a.to.includes(s),
          )
        )
          return notify("Update the workflow or business action before removing this status.");
        const affected = Object.entries(m.behavior?.transitions || {}).flatMap(([from, targets]) =>
          targets.filter((to) => from === s || to === s).map((to) => from + " → " + to),
        );
        edit(
          "Remove " + s + "?",
          "Remove status",
          [
            el("p", {}, "Remove 1 status from " + m.name + " · " + s),
            namedImpact("transition", affected),
            m.statuses.length === 1
              ? el("p", {}, "This also removes the change-status operation.")
              : i === 0 && !m.behavior?.initialStatus
                ? el("p", {}, "New records will start in " + m.statuses[1] + ".")
                : null,
          ],
          () => {
            if (m.behavior?.transitions) {
              delete m.behavior.transitions[s];
              for (const [from, to] of Object.entries(m.behavior.transitions))
                m.behavior.transitions[from] = to.filter((v) => v !== s);
              if (m.statuses.length === 1) delete m.behavior.transitions;
            }
            if (m.statuses.length === 1 && m.behavior?.actions)
              m.behavior.actions = m.behavior.actions.filter((a) => a !== "changeStatus");
            m.statuses.splice(i, 1);
            queueMicrotask(() =>
              $("#module section:last-child header button")?.focus({ preventScroll: true }),
            );
          },
        );
      }),
    ),
  );
  return panel(
    "Statuses",
    "workflow",
    button("Add status", "plus", addStatus),
    el(
      "div",
      { class: "tags" },
      ...(items.length ? items : ["No lifecycle defined. Add a status to start one."]),
    ),
  );
}

function unavailableModule(root, message) {
  root.replaceChildren(
    el("p", { role: "alert" }, message),
    button(workspace?.deployment ? "Back to setup" : "Back to overview", "home", projects.home),
  );
}

async function openProjectPage(ctx) {
  const { root, view, signal } = ctx;
  try {
    const params = new URLSearchParams(location.search);
    if (
      (params.has("module") && !["module", "module-config"].includes(view)) ||
      (params.has("owner") && !["service", "create-module"].includes(view)) ||
      (params.has("parent") && view !== "create-module")
    ) {
      unavailableModule(root, "Unknown or ambiguous module or service. Choose a project item to continue.");
      return;
    }
    if (view === "project-settings" && ctx.workspace) projectPage(ctx);
    else if (["new-project", "new-sibling", "project-settings"].includes(view)) {
      const { projectForm } = await import("./project-form.js");
      if (!signal.aborted) projectForm(ctx);
    } else if (view === "create-module" || view === "create-service") {
      const { createResource } = await import("./create-resource.js");
      if (!signal.aborted) await createResource(ctx);
    } else await projectPage(ctx);
  } catch (e) {
    if (signal.aborted) return;
    root.replaceChildren(
      el("p", { role: "alert" }, "This page could not be opened. Check the project and try again."),
      button("Reload", "refresh", () => location.reload()),
    );
    console.error("Could not open project page", view, e.name);
  }
}
function render(mapSignal) {
  if (workspace?.deployment && !allowedView(activeView)) {
    schemaView = false;
    activeView = "console";
  }
  // Keep the view bookmarkable without replacing the private project fragment.
  const route = new URL(location.href);
  const scope = moduleScope(activeView, route.searchParams.has("module"));
  if (scope === "module" && selected && !route.searchParams.has("module"))
    route.searchParams.set("module", selected.name);
  const serviceSchema = schemaView && route.searchParams.has("memberId");
  if (!activeView && selected && (route.searchParams.has("module") || (!serviceSchema && selected !== design.modules[0])))
    route.searchParams.set("module", selected.name);
  if (activeView) {
    if (activeView !== "ambiguous") route.searchParams.set("view", activeView);
  } else if (schemaView) route.searchParams.set("view", "schema");
  else if (!route.searchParams.has("module")) route.searchParams.set("view", "fields");
  else route.searchParams.delete("view");
  if (route.href !== location.href) history.replaceState(history.state, "", route);
  stopDiagram(schemaView);
  const map = activeView === "architecture" || activeView === "impact";
  // Only a selection from the mounted map can reuse its already validated
  // draft. Edits, Back, changes of project and fresh URLs take the full path.
  const inspecting = map && mapSignal && mapSignal === pageController?.signal && !mapSignal.aborted;
  if(!inspecting && (!workspace || design.architecture) && (design.architecture || map) && projectModel) {
    const a=projectModel.architectureFor(design);
    try{
      projectModel.validateArchitecture(a,projectModel.ownersOf(design),design.modules);
      if(workspace && design.architecture) {
        const order=new Map(design.architecture.resources.map((m,i)=>[m.id,i]));
        a.resources.sort((x,y)=>(order.get(x.id)??order.size)-(order.get(y.id)??order.size));
      }
      design.architecture=a;
    }catch{ /* Retain unresolved declarations for explicit repair. */ }
  }
  // A map inspection needs the same immutable revision for Undo and local
  // persistence. Reuse it only within this synchronous render, never on edit.
  const snapshot = map && !inspecting ? JSON.stringify(design) : undefined;
  if (!inspecting) editSession = historyFor(design, selected, store?.edits, snapshot);
  showLastReview();
  draftGuard = undefined;
  pageController?.abort();
  pageController = new AbortController();
  $(".terminal").hidden = !!activeView;
  $("#module").classList.toggle("console-content", !!activeView);
  document.body.classList.toggle(
    "editing-resource",
    ["new-project", "new-sibling", "create-module", "create-service"].includes(activeView) ||
      (activeView === "project-settings" && !workspace),
  );
  updateProjectSwitch();
  navigation($("#rail"));
  const m = selected;
  if (!m?.fields.includes(ancestors[0])) ancestors = [];
  const schemaMember=serviceSchema && route.searchParams.getAll("memberId").length===1 &&
    design.architecture?.services.find(s=>s.id===route.searchParams.get("memberId"));
  const namedSchema=!!(schemaMember && m?.service && m.service===schemaMember.name && !workspace && !design.enterprise);
  const secondary = namedSchema || !!(
    m?.service &&
    (!activeView || scope === "module") &&
    !schemaView &&
    !workspace &&
    !design.enterprise
  );
  const serviceSettings = secondary && (scope === "module" || namedSchema);
  const allServices = scope === "catalog" && design.modules.some((item) => item.service);
  const owner = secondary ? serviceDesign(design, m) : design;
  const go = owner.runtime === "go";
  const summary = button(
    workspace?.deployment
      ? "Tenant settings"
      : serviceSettings
        ? "Configure " + m.service
        : "Project settings",
    null,
    () =>
      workspace?.deployment
        ? navigate("tenants")
        : serviceSettings
          ? configureService(m.service)
          : settings(),
    "summary",
  );
  summary.replaceChildren(
    icon("folder"),
    design.name,
    el("span", {}, "/"),
    icon(allServices ? "server" : "db"),
    allServices ? "All services" : go ? databases[owner.database] : databases[owner.nodeDatabase],
  );
  if (workspace?.deployment)
    summary.append(el("strong", { class: "tenant-label" }, "Tenant · " + workspace.deployment.tenant));
  if (secondary) summary.append(" / " + m.service);
  if (go && design.enterprise) summary.append(" · Enterprise");
  summary.setAttribute("aria-label", summary.getAttribute("aria-label") + " · " + summary.textContent);
  if (activeView) {
    if (!inspecting) remember(snapshot);
    const title = pages[activeView] || titleOf(activeView) || "Page unavailable";
    document.title = [
      title,
      scope === "module" ? m?.name : null,
      workspace?.deployment?.tenant,
      design.architecture?.project.name || design.name,
      "Kimepop",
    ]
      .filter(Boolean)
      .join(" · ");
    $(".draft-state").replaceChildren(
      persisted ? icon("check") : icon("pen"),
      workspace?.deployment
        ? "Isolated deployment"
        : workspace
          ? persisted
            ? "Project open"
            : "Unapplied changes"
          : draftState(),
    );
    const back = button(
      activeView === "console" ? (workspace?.deployment ? "Server" : "Fields") : "Console",
      activeView === "console" ? (workspace?.deployment ? "terminal" : "table") : "layers",
      () => navigate(activeView === "console" ? (workspace?.deployment ? "server" : "fields") : "console"),
    );
    $("#heading").replaceChildren(
      el("div", {}, el("h1", { tabindex: -1 }, title), summary),
      el(
        "div",
        { class: "console-actions" },
        back,
        activeView === "console" ? null : button("Find tool", "search", findTool),
      ),
    );
    const localPage = Object.hasOwn(pages, activeView);
    const root = el("div", { class: localPage ? "project-page" : "console-page" });
    if (localPage)
      $("#heading").replaceChildren(el("div", { class: "wb-heading" }, el("h1", { tabindex: -1 }, title)));
    $("#module").replaceChildren(root);
    const names = route.searchParams.getAll("module");
    if (scope && (route.searchParams.has("owner") || route.searchParams.has("parent"))) {
      unavailableModule(root, "Unknown or ambiguous module. Choose a module from the project.");
      return;
    }
    if (names.length) {
      const found = resolveModule(names);
      if (!found || names.length > 1) {
        unavailableModule(root, "Unknown or ambiguous module. Choose a module from the project.");
        return;
      }
      selected = found;
    }
    const ctx = {
      heading: $("#heading"),
      ...projects,
      createProject: projects.create,
      runtimeSwitch,
      applySettings(next) {
        const previous = history.state;
        const owner = previous?.fromOwner === design.name ? next.name : previous?.fromOwner;
        design = next;
        // Settings clone the draft. Never select a same-named sibling.
        selected = selected && next.modules.find(m => m.name === selected.name && m.service === selected.service);
        const from = previous?.fromView;
        if (from === "service") openView("service", null, { owner }, true);
        else if (from === "fields" || from === "schema")
          openView(from, previous.fromModule, { memberId: previous.fromMemberId }, true);
        else openView("overview", null, {}, true);
      },
      openSibling: (form, draft) => openServiceDraft(form, draft, "fields"),
      cancel: () =>
        leaveDraft(() => {
          if (history.state?.fromView) history.back();
          else openView("overview", null, {}, true);
        }),
      complete(next, created) {
        const { name } = created;
        const origin = history.state?.fromView;
        moduleFilter = "";
        if (origin === "architecture" && activeView === "create-service" && !workspace) {
          // The new module belongs to the new service. Another service may
          // already own a module with the same local name.
          const map = next.architecture;
          const node = map.services.find(s => s.name === created.service).id;
          design = next;
          selected = created;
          openView("architecture", null, { projectId: map.project.id, node }, true);
          history.replaceState({ ...history.state, createdNode: node }, "");
          return;
        }
        if (activeView === "create-module" && design.name === next.name &&
            design.architecture?.project.id === next.architecture?.project.id &&
            next.modules.length === design.modules.length + 1) {
          // The wizard validates a separate copy. Apply that single module
          // edit to the existing design so its own history keeps the prior
          // selection. Project and service switches still start separately.
          for (const key of Object.keys(design)) if (!Object.hasOwn(next, key)) delete design[key];
          Object.assign(design, next);
        } else design = next;
        selected = created;
        if (origin === "numbering" || origin === "field-rules") openView(origin, name, moduleParams(created), true);
        else if (origin === "services" || origin === "schema") openView(origin, null, {}, true);
        else openView("module", name, moduleParams(created), true);
      },
      root,
      afterRender: (fn) => consoleReady.then(fn),
      guard,
      settings,
      configureIAM,
      moduleDialog,
      moduleParams,
      transfer,
      createService: workspace && !workspaceParent() ? siblingService : () => navigate("create-service"),
      configureService,
      siblingService,
      exportIdentity,
      openWorkspace: workspaceLink(),
      workspaceEndpoints: workspaceEndpoints(pageController.signal),
      grantWorkspace: activeView === "roles" ? workspaceParent() : undefined,
      localSignIn: workspaceLink("local-sign-in"),
      workflowDeliveries,
      loadMembers: workspaceParent()
        ? () =>
            requestFor(workspaceParent(), "/service", {
              action: "directory",
              name: workspace.design.name,
              member: session,
            })
        : undefined,
      view: activeView,
      allowedView,
      design,
      selected,
      workspace,
      request,
      refresh: render,
      announceDomainEdit,
      editHistoryControls,
      go: navigate,
      moduleChoices,
      chooseModule: (name, params) => navigate(activeView, name, params),
      notify,
      projectTools,
      review,
      openHelp,
      generate,
      archiveJob,
      signal: pageController.signal,
      persisted,
      schemaMigration,
      edit,
      numberingDialog,
      openField: (m, parents, index) => {
        navigate("fields", m.name, moduleParams(m));
        if (activeView || selected !== m) return;
        if (parents.length) {
          ancestors = [...parents];
          render();
        }
        ($("#module tbody")?.rows[index]?.querySelector("input") || $("#add-field"))?.focus();
      },
      backfill: () => backfillDialog(lastAttempt()),
      backfillField: (target) => backfillDialog(lastAttempt(), target),
    };
    if(["architecture","impact"].includes(activeView)){
      const signal=pageController.signal;
      consoleReady=import("./architecture.js").then(({renderArchitecture})=>{
        if(signal.aborted)return;
        const services=projectModel.ownersOf(design),modules=projectModel.projectModules(design);
        const readOnly=!!(workspace?.membership || workspace?.deployment);
        const a=design.architecture||projectModel.architectureFor({...design,architecture:provisionalMaps.get(design)});
        if (!design.architecture) {
          rememberMemberMap(a);
          provisionalMaps.set(design,a);
        }
        const sessionHistory=editSession;
        const route=(view,params)=>{
          if (!signal.aborted) openView(view, null, params, false, signal);
        };
        const evidence=async (name,report=false)=>{
          const expected=workspace.revision;
          const check=()=>{
            if(signal.aborted||workspace.revision!==expected||design.name!==name||
              JSON.stringify(design.modules)!==JSON.stringify(workspace.design.modules))
              throw Error("Review your module changes and run the checks on saved source first.");
          };
          check();
          const {revision,archiveScope,reportSource,routes,modules,dev}=await request("/admin",{
            action:"describe",...(report?{report:true}:{})
          });
          check();
          if(revision!==expected)throw Error("This service changed. Reopen its source before checking test results.");
          if(report)return {reportSource,revision,routes,modules,dev};
          const result=await request("/admin",{action:"studio",operation:"evidence",revision,archiveScope});
          check();
          return result;
        };
        return renderArchitecture({root,a,services,modules,signal,mode:activeView,route,refresh:render,
          selectOnMap(node, resource) {
            // Only an unchanged draft can keep its mounted graph. Source-backed
            // workspaces go through their normal navigation and revision checks.
            if (workspace || signal.aborted || design.architecture !== a || activeView !== "architecture")
              return false;
            commitView("architecture", null, {projectId:a.project.id, node, resource}, false);
            $("#editor").scrollTo(0, 0);
            $("h1")?.focus({ preventScroll: true });
            return true;
          },
          createService: workspace ? null : ctx.createService,
          history:readOnly?null:sessionHistory,readOnly,evidence:workspace&&!readOnly?evidence:null,
          apiReference:workspace&&!readOnly&&JSON.stringify(design.modules)===JSON.stringify(workspace.design.modules)
            ?name=>evidence(name,true):null,
          travel(step){selected=sessionHistory.move(step);openView("architecture",null,{},true)},
          update(next,node,edge,catalogue){
            if(readOnly)throw Error("Open the services.json root to edit project relationships.");
            projectModel.validateArchitecture(next,services,modules,undefined,workspace?undefined:a);
            design.architecture=next;
            openView("architecture",null,{projectId:next.project.id,node,edge,catalogue},true);
          },
          open(n,name,view,f){
            if(view==="service")return navigate(view,null,{owner:n.name});
            const resource=a.resources.find(m=>m.name===name&&m.service===n.name);
            navigate(view,name,{memberId:n.id,focusField:resource?.fields[f]});
          }
        });
      }).catch(()=>root.replaceChildren(el("p",{role:"alert"},"Unable to open this map. Review project ownership and refresh the builder.")));
      return consoleReady;
    }
    consoleReady = localPage ? openProjectPage(ctx) : renderConsole(ctx);
    return consoleReady;
  }
  if (
    (!m && route.searchParams.has("module")) ||
    route.searchParams.has("owner") ||
    route.searchParams.has("parent")
  ) {
    document.title = "Module unavailable · " + design.name + " · Kimepop";
    $("#heading").replaceChildren(el("h1", { tabindex: -1 }, "Module unavailable"));
    unavailableModule($("#module"), "Unknown or ambiguous module. Choose a module in the sidebar.");
    $(".terminal").hidden = true;
    return;
  }
  const views = viewPicker(schemaView, (next) => {
    if (next === schemaView) return;
    leaveDraft(() => {
      openView(next ? "schema" : "fields", selected?.name, moduleParams(selected));
      const group = $("#heading .views");
      if (group) focusChoice(group);
    });
  });
  $("#heading").replaceChildren(
    el(
      "div",
      {},
      el(
        "h1",
        { tabindex: -1 },
        schemaView ? "Project schema" : m?.name || design.name,
        schemaView || managedIAM(m)
          ? null
          : action(m ? "Edit module" : "Edit project", "pen", () => (m ? moduleDialog(m) : settings())),
      ),
      summary,
    ),
    views,
    workspace
      ? button("Project tools", "sliders", projectTools)
      : secondary
        ? button((go ? "Go" : "Node.js") + " settings", "sliders", () => configureService(m.service))
        : runtimeSwitch(design, render),
  );
  if (managedIAM(m) && !schemaView) {
    $("#module").replaceChildren(
      panel(
        "Identity and access",
        "encrypted",
        button("Manage " + m.name, "actor", () => openFields(m)),
        el(
          "p",
          { class: "empty" },
          "This module is managed by the IAM preset. Use Roles & permissions to review access.",
        ),
      ),
    );
    preview();
    return;
  }
  if (schemaView) {
    const repeated=new Set(design.modules.map(m=>m.name)).size!==design.modules.length;
    // Old bookmarks may identify one unique module even when two other
    // owners use the same name. Never guess a missing or conflicting ID.
    if (repeated && !route.searchParams.has("memberId") && m &&
        resolveModule(route.searchParams.getAll("module")) === m) {
      const owner = design.architecture?.services.find(s => s.name === (m.service || design.name));
      if (owner) {
        route.searchParams.set("memberId", owner.id);
        history.replaceState(history.state, "", route);
      }
    }
    const memberIds=route.searchParams.getAll("memberId");
    const scoped=design.architecture?.services.find(s=>s.id===memberIds[0]);
    const fields=route.searchParams.getAll("focusField");
    const resource=design.architecture?.resources.find(r=>r.service===scoped?.name&&r.name===m?.name);
    const direct=route.searchParams.getAll("focusName");
    const names = fields.length === 1 && fields[0]
      ? Object.keys(resource?.fields || {}).filter(name => resource.fields[name] === fields[0])
      : [];
    const field = direct.length === 1 && workspace ? direct[0] : names.length === 1 ? names[0] : null;
    // An older builder may still serve the editor without its naming rules.
    // Leave ordinary drafts accessible. Never guess an owner or nested field.
    const focusPath = projectModel?.resolveFieldPath?.(m, field) ?? null;
    if (!projectModel && (fields.length || direct.length || memberIds.length || repeated)) {
      $("#module").replaceChildren(el("p", { role: "alert" },
        "Choose Save design and restart the local builder to open this service or field."));
      $(".terminal").hidden = true;
      return;
    }
    const invalidFocus = (fields.length || direct.length) &&
      (fields.length + direct.length !== 1 || !focusPath || resolveModule(route.searchParams.getAll("module")) !== m);
    if(invalidFocus || memberIds.length>1 || (memberIds.length&&!scoped) || (repeated&&!scoped)){
      $("#module").replaceChildren(schemaOwners(invalidFocus,memberIds.length>0));
      summary.replaceChildren(icon("folder"), design.architecture?.project.name || design.name, el("span", {}, "/"),icon("server"), "All services");
      summary.setAttribute("aria-label","Project settings · "+summary.textContent);
      $(".terminal").hidden=true;return;
    }
    if(scoped && repeated){
      const profile=projectModel.ownersOf(design).find(s=>s.name===scoped.name);
      summary.replaceChildren(icon("server"), scoped.name, el("span", {}, "/"),icon("db"),databases[profile?.database] || profile?.database);
      summary.setAttribute("aria-label",(namedSchema?"Configure service":"Project settings")+" · "+summary.textContent);
    }
    // Keep the full project identity in the accessible name, even when the
    // compact schema toolbar only has room for its settings icon.
    const context = el("span", { class: "schema-context" }, ...summary.childNodes);
    summary.replaceChildren(context, icon("sliders"));
    summary.title = summary.getAttribute("aria-label");
    let layoutDiagram;
    $("#module").replaceChildren(
      diagram({
        onMount: (initialize) => { layoutDiagram = initialize; },
        design,
        members:scoped?design.modules.filter(m=>(m.service||design.name)===scoped.name):design.modules,
        focusPath,
        clearFieldFocus() {
          // A completed edit may have renamed the property. Keep the owner
          // and module bookmark and avoid reopening the editor on redraw.
          if (!focusPath || route.href !== location.href) return;
          route.searchParams.delete("focusField");
          route.searchParams.delete("focusName");
          history.replaceState(history.state, "", route);
        },
        baseline:workspace?.design,
        sourceRevision: workspace?.revision,
        compareSaved: workspace && !workspace.deployment && !workspace.isWorkspace
          ? requestFor.bind(null, session, "/source/compare")
          : undefined,
        inspectSource: workspace
          ? (inspect) => request("/review", { revision: workspace.revision, design, inspect })
          : undefined,
        inspectAPI: workspace && allowedView("api") ? {
          read: (archiveScope) => request("/admin", { action: "describe", archiveScope }),
          open(selection) {
            // Return to this field on Back. The request, account and service
            // handle stay out of both the URL and the inspection checkpoint.
            history.replaceState({ ...history.state, inspection: selection }, "");
            navigate("api", selection.module, { endpoint: selection.endpoint });
          },
        } : undefined,
        review:()=>review(),
        offline:()=>schemaMigration(false,"source"),
        connection:()=>navigate("connections"),
        selected,
        scope: workspace
          ? "folder." + (workspace.projectScope || layoutFallback)
          : storageKey + "." + design.name + (scoped?"."+scoped.id:""),
        edit,
        preview,
        guard,
        leaveDraft,
        existing: !!workspace,
        select: (module) => {
          selected = module;
          ancestors = [];
        },
        redraw: (module) => {
          selected = module;
          ancestors = [];
          if (!module) history.replaceState(history.state, "", projectURL("schema"));
          render();
        },
        editModule: (module) => moduleDialog(module),
        open: openFields,
        managedIAM,
        configure: (module, f, index) => {
          ancestors = [];
          configure(module, f, index);
        },
        addModule: () => moduleDialog(),
        addRelationship: (source = selected, target, connected) =>
          relationshipDialog(
            design,
            source,
            edit,
            (module) => {
              selected = module;
              ancestors = [];
            },
            managedIAM,
            target,
            connected,
          ),
      }),
    );
    layoutDiagram?.();
    preview();
    return;
  }
  $("#module").replaceChildren(
    ...(m
      ? [fieldsPanel(m), statusesPanel(m)]
      : [
          panel(
            "Modules",
            "cube",
            button("Add module", "plus", () => moduleDialog()),
            el("p", { class: "empty" }, "Add a module for each resource your API will manage."),
          ),
        ]),
  );
  if (ancestors.length) {
    const crumbs = el("nav", { class: "crumbs", "aria-label": "Object path" });
    [m, ...ancestors].forEach((item, i) => {
      if (i) crumbs.append(icon("arrow"));
      const title = item.name || "Unnamed object";
      crumbs.append(
        i === ancestors.length
          ? el("strong", {}, title)
          : button(
              title,
              null,
              () => {
                ancestors.length = i;
                render();
                $("#add-field").focus();
              },
              "plain",
            ),
      );
    });
    $("#module").replaceChildren(crumbs, fieldsPanel(m));
  }
  preview();
}

function renderCommands(output, lines) {
  const script = [];
  for (const tokens of lines) {
    const line = el("code");
    const parts = tokens.map((token, i) => {
      const quoted = ["--fields", "--statuses", "--field-options", "--module-options"].includes(
        tokens[i - 1],
      );
      const part = quoted ? "'" + token.replaceAll("'", "'\\''") + "'" : token;
      const cls =
        !i && (token === "kimepop" || token === "kimepop-go")
          ? "cli"
          : i === (["kimepop", "kimepop-go"].includes(tokens[0]) ? 1 : 0) || token.startsWith("--")
            ? "cmd"
            : "";
      line.append(el("span", { class: cls }, (i ? " " : "") + part));
      return part;
    });
    script.push(parts.join(" "));
    output.append(line);
  }
  return script.join("\n");
}

function announceDomainEdit() {
  if (!workspace) return notify("Design updated");
  // render() compares the draft with its saved project before returning.
  // Clear only this prompt when history restores the last saved change.
  const pending = "Draft updated. Review source changes to apply.";
  if (!persisted) notify(pending);
  else if ($("#notice").textContent === pending) notify("");
}

function editHistoryControls() {
  const edits = historyFor(design, selected);
  const tools = el("div", { class: "schema-history", role: "group", "aria-label": "Edit history" });
  for (const [name, step] of [["Undo", -1], ["Redo", 1]]) {
    const control = action(name, name.toLowerCase(), () => {
      if (!tools.isConnected || !edits.allowed(step)) return;
      const current = selected;
      const prior = edits.move(step);
      const same = design.modules.find((m) => m.name === current?.name && m.service === current?.service);
      selected = same || prior;
      ancestors = [];
      if (["indexes", "workflow"].includes(activeView) && !same) {
        openView("schema", null, moduleParams(current), true);
        notify("The selected module is no longer in the draft.");
        return;
      }
      const ready = render();
      if (workspace && ["workflow", "indexes"].includes(activeView)) announceDomainEdit();
      const signal = pageController.signal;
      const focus = () => {
        if (signal.aborted || document.querySelector("dialog[open]")) return;
        const actions = $(":is(#heading,.domain-indexes,.domain-workflow) .schema-history");
        (actions?.querySelector('[aria-label="' + name + '"]:enabled') ||
          actions?.querySelector("button:enabled"))?.focus({ preventScroll: true });
      };
      if (ready) Promise.resolve(ready).then(focus);
      else focus();
    });
    control.disabled = !edits.allowed(step);
    if (!control.disabled) {
      control.title = name + " · " + edits.label(step);
      control.setAttribute("aria-description", control.title);
    }
    tools.append(control);
  }
  return tools;
}

function preview() {
  if (!schemaView && !activeView) {
    document.querySelector("#heading .schema-history")?.remove();
    document.querySelector("#heading").append(editHistoryControls());
  }
  remember();
  if (schemaView) {
    for (const count of document.querySelectorAll(".shortcut-list [data-field-count]")) {
      const module = design.modules.find((m) => m.name === count.dataset.fieldCount&&(m.service||design.name)===count.dataset.owner);
      if (module && count.textContent !== fieldCountText(module)) count.textContent = fieldCountText(module);
    }
  }
  const state = workspace
    ? persisted
      ? "Project open"
      : "Unapplied changes"
    : draftState();
  $(".draft-state").replaceChildren(persisted ? icon("check") : icon("pen"), state);
  document.title = (design.architecture?.project.name || design.name || "Project builder") + " · Kimepop";
  const output = $("#preview");
  output.replaceChildren();
  document.querySelectorAll("#module [aria-invalid]").forEach((node) => {
    node.removeAttribute("aria-invalid");
    node.removeAttribute("aria-describedby");
  });
  $("#field-error")?.remove();
  try {
    const d = plan(design);
    const cli = d.runtime === "go" ? "kimepop-go" : "kimepop";
    const lines = commands(d).map((args) => [cli, ...args]);
    if (workspace) {
      for (let i = lines.length - 1; i >= 0; i--) {
        const name = lines[i][1] === "add-sub-module" ? lines[i][2] + "/" + lines[i][3] : lines[i][2];
        if (!i || workspace.design.modules.some((m) => m.name === name)) lines.splice(i, 1);
      }
      lines.push([cli, "generate"]);
      for (const target of trackedFields(design)) lines.push([cli, "backfill-numbers", target]);
      output.append(
        el(
          "p",
          { class: "context" },
          "Run after updating specs and removing retired modules. Review changes handles these steps for you.",
        ),
      );
    } else if (servicePlans(d).length > 1) {
      lines.length = 0;
      lines.push(["mkdir", "-p", d.name + "/services"], ["cd", d.name + "/services"]);
      for (const service of servicePlans(d)) {
        const [create, ...rest] = commands(service);
        const runner = service.runtime === "go" ? "kimepop-go" : "kimepop";
        lines.push([runner, ...create], ["cd", service.name], ...rest.map((args) => [runner, ...args]), [
          "cd",
          "..",
        ]);
      }
      // A build includes the service manifest and IAM permission catalog.
      // Individual scaffolding commands cannot reproduce those artifacts.
      const controls = el("div", { class: "views preview-modes", role: "group", "aria-label": "CLI output" });
      const hint = el("p", { class: "context" });
      const code = el("div");
      const modes = ["Build ZIP", "Steps"].map((name, i) => button(name, null, () => show(i)));
      function show(i) {
        modes.forEach((b, n) => b.setAttribute("aria-pressed", String(i === n)));
        hint.textContent =
          i === 0
            ? "Save the design, then run this command alongside the saved file to include the manifest and IAM permission catalog."
            : "These commands scaffold individual services. Use Build ZIP for the manifest and IAM permission catalog.";
        code.replaceChildren();
        cliText = renderCommands(
          code,
          i === 0 ? [[cli, "build-design", d.name + ".kimepop.json", "-o", d.name + ".zip"]] : lines,
        );
      }
      controls.append(...modes);
      responsiveChoices(controls);
      controls.onkeydown = (e) => {
        if (!modes.includes(e.target)) return;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const i = e.key === "Home" ? 0 : e.key === "End" ? 1 : 1 - modes.indexOf(e.target.closest("button"));
        show(i);
        modes[i].focus();
      };
      output.append(el("div", { class: "preview-options" }, controls, hint), code);
      show(0);
      $("#copy").disabled = false;
      return;
    } else lines.splice(1, 0, ["cd", d.name]);
    cliText = renderCommands(output, lines);
    $("#copy").disabled = false;
  } catch (error) {
    cliText = "";
    $("#copy").disabled = true;
    output.append(el("p", { role: "alert" }, error.message));
    if (selected && error.module === selected) {
      const row =
        $("#module tbody")?.rows[(ancestors.at(-1)?.properties || selected.fields).indexOf(error.field)];
      const control = row?.querySelector(error.control ? '[data-option="' + error.control + '"]' : "input");
      control?.setAttribute("aria-invalid", "true");
      if (control && error.control) {
        control.setAttribute("aria-describedby", "field-error");
        row
          .querySelector(".parameters")
          .append(el("p", { id: "field-error" }, error.message.split(" · ").at(-1)));
      }
    }
  }
}

function nextSteps(d) {
  if (servicePlans(d).length > 1)
    return "Open README.md and services.json. Each service needs its own database and port. Configure the issuer before starting consumers.";
  if (d.iam === "embedded")
    return "Install dependencies, configure a private database, and set JWT authentication and account policy in Environment. Initialize the database. Open Users & authentication to set up an administrator before starting the server.";
  if (d.runtime === "node" && d.database !== "mongodb")
    return (
      "npm install\ncp .env.example .env\n# Set DATABASE_URL for " +
      databases[d.database] +
      " in .env\nnpm run migrate\nnpm run dev"
    );
  if (d.runtime === "node")
    return "npm install\ncp .env.example .env\ndocker compose up -d mongo mongo-init\nnpm run dev";
  if (d.enterprise)
    return "Configure external identity, mutual TLS, database access and domain policies before running this service. See the project README.";
  if (d.database === "sqlite")
    return "env -u DATABASE_URL DB_DRIVER=sqlite APP_ENV=development AUTH_MODE=dev go run .";
  if (d.database !== "postgres")
    return (
      "Set DATABASE_URL for " +
      databases[d.database] +
      (d.database === "mongodb" ? " on a replica set or mongos" : "") +
      ". Then run\n\nkimepop-go migrate apply\nkimepop-go migrate verify\nAPP_ENV=development AUTH_MODE=dev go run ."
    );
  return (
    "Configure DATABASE_URL for " +
    databases[d.database] +
    " as described in the project README. For local development run\n\nAPP_ENV=development AUTH_MODE=dev go run ."
  );
}

function validateDesign() {
  try {
    return plan(design);
  } catch (err) {
    if (err.module) {
      if (
        activeView ||
        schemaView ||
        selected !== err.module ||
        new URLSearchParams(location.search).get("module") !== err.module.name
      )
        openView("fields", err.module.name, moduleParams(err.module));
      if (ancestors.length || err.ancestors?.length) {
        ancestors = err.ancestors || [];
        render();
      }
    }
    const bad = $("[aria-invalid]");
    if (bad) bad.focus();
    else $("#preview").scrollIntoView({ block: "nearest" });
    if (!$("#field-error")) notify(err.message);
    return;
  }
}

async function generate() {
  if (archiveJob?.display()) return;
  const d = validateDesign();
  if (!d) return;
  return generateArchive(d);
}
function siblingService() {
  navigate("new-sibling");
}

function exportIdentity(runtime = design.runtime, selectedDatabase) {
  if (!persisted) return notify("Apply or discard pending source changes before exporting IAM.");
  return generateArchive(
    {
      name: "identity",
      runtime,
      database:
        selectedDatabase ||
        issuerDefault(runtime, design.runtime === "node" ? design.nodeDatabase : design.database),
      enterprise: false,
      modules: [],
      iam: "embedded",
    },
    true,
  );
}
async function generateArchive(d, issuer = false) {
  if (!issuer && archiveJob) return archiveJob.run(d, offerDownload, generationError);
  const abort = new AbortController();
  const body = el(
    "div",
    { class: "body" },
    el("p", { role: "status" }, "Generating " + d.name + " locally…"),
  );
  const dialog = modal("Generate project", body);
  dialog.addEventListener("close", () => abort.abort());
  try {
    const response = await fetch(issuer ? "/identity" : "/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(issuer ? { "X-Kimepop-Session": session } : {}) },
      signal: abort.signal,
      body: JSON.stringify(
        issuer ? { revision: workspace.revision, runtime: d.runtime, database: d.database } : d,
      ),
    });
    if (!response.ok) return generationError(body, await response.text());
    const zip = await response.blob();
    if (dialog.open) offerDownload(body, dialog, zip);
  } catch {
    if (dialog.open) generationError(body, "Lost connection to the local builder.");
  }

  function generationError(body, message) {
    body.replaceChildren(
      el("p", { role: "alert" }, message),
      el("p", {}, namingAvailable || issuer
        ? "Your draft is unchanged. Close this window to edit it or copy the CLI commands."
        : "The builder could not load its naming rules. Your draft is unchanged. Close this window, choose Save design, restart the local builder and use Open design to restore the file."),
    );
  }
  function offerDownload(body, dialog, zip) {
    const filename = d.name + ".zip";
    const services = servicePlans(d);
    const identity = services.find((service) => service.iam === "embedded");
    sourceTitle(dialog, "Project generated");
    body.replaceChildren(
      el("p", {}, "Extract ", el("strong", {}, filename), " into a new folder."),
      el(
        "div",
        { class: "source-result-actions" },
        button("Open extracted project", "folder", () => {
          dialog.close();
          openHelp(true);
        }, "primary"),
        button("Download again", "download", () => download(zip, filename)),
      ),
      el(
        "p",
        { class: "wb-hint" },
        services.length > 1
          ? "Open the folder containing services.json to configure each service. " +
              (identity
                ? "Set up " + identity.name + " first. It owns accounts and roles."
                : "Connect each service to your external identity provider.")
          : "Choose the " +
              d.name +
              " folder, then select Set up project to check the database and server." +
              (d.iam === "embedded" ? " The guide also helps you create the first administrator." : ""),
      ),
      ...(issuer
        ? [
            el(
              "p",
              {},
              "Use its own database and port. Configure the issuer, audience and verification key in both services. Only permission names were copied. Assign grants in Roles & permissions.",
            ),
          ]
        : []),
      el(
        "details",
        { class: "terminal-help" },
        el("summary", {}, "Setup instructions", icon("down")),
        el("pre", {}, nextSteps(d)),
      ),
    );
    if (dialog.open) body.querySelector("button").focus();
    download(zip, filename);
  }
}

let activeUpload;
function chooseDesign(mode) {
  activeUpload = undefined;
  const upload = $("#upload");
  upload.dataset.mode = mode;
  upload.click();
}
$("#upload").onchange = async (e) => {
  const attempt = activeUpload = {};
  const file = e.target.files[0];
  const separate = e.target.dataset.mode === "copy" || !!session;
  delete e.target.dataset.mode;
  e.target.value = "";
  if (!file) return;
  const signal = pageController?.signal;
  const current = () => activeUpload === attempt && !signal?.aborted;
  try {
    if (file.size > designBytes) throw Error("Choose a design up to 16 MiB.");
    const text = await file.text();
    if (!current()) return;
    const defaults = [];
    const next = readDesign(text, defaults);
    const inherited = defaults.map(value => el("p", {}, "Default · " + value));
    checkProject(next);
    checkDesignModules(next);
    servicePlans({ ...next, database: next.runtime === "go" ? next.database : next.nodeDatabase });
    // readDesign verified the uploaded identities. Use the same ordering
    // and optional lists as the editor before preparing the confirmed copy.
    if (next.architecture) next.architecture = projectModel.architectureFor(next);
    if (recoverDraft) return recoverDraft(next, file, inherited);
    if (separate) {
      const prepared = await packDraft(next);
      if (!current()) return;
      return edit(
        "Import design",
        "Create draft",
        [
          fileDetails(file),
          ...inherited,
          el(
            "p",
            {},
            "Open " + next.name + " as a separate draft in this browser? Existing projects stay unchanged.",
          ),
        ],
        () => location.assign(newDraft(next, prepared)),
      );
    }
    const commit = await store?.stageReplacement?.(next);
    if (!current()) return;
    const review = edit(
      "Open design?",
      "Open design",
      [fileDetails(file), ...inherited, el("p", {}, `Replace 1 draft, ${design.name}, with ${next.name}?`)],
      () => {
        const status = current() ? commit?.() : "superseded";
        if (status === "conflict" || status === "superseded") {
          review.querySelector("footer .primary").disabled = true;
          if (status === "conflict")
            throw Error("Another tab changed the saved draft. Save your current design and review the newer copy before replacing it.");
          throw Error("Your draft changed. Close this review and choose the file again.");
        }
        if (status !== "saved")
          throw Error("Could not save the replacement. Your current draft is unchanged. Free browser storage and try again.");
        replace(next);
        // The same local module name may occur in several services. Keep the
        // imported owner explicit so the first render reaches draft persistence.
        const params = moduleChoices()[0]?.params ?? {};
        history.replaceState({ cursor }, "", projectURL(schemaView ? "schema" : "fields", selected?.name, params));
        $("#editor").scrollTo(0, 0);
      },
      button("Save design", "save", save, "plain lead"),
    );
    review.classList.add("import-review");
    review.querySelector('[role="alert"]').tabIndex = -1;
  } catch (err) {
    if (!current()) return;
    modal(
      "Cannot open design",
      el(
        "p",
        { class: "body" },
        err instanceof SyntaxError ? "Choose a valid Kimepop design JSON file." : err.message,
      ),
    );
  }
};
const associationKey = "kimepop.association";
function serviceAssociation() {
  const area = el("div", { class: "body" });
  const dialog = modal("Associate services", area);
  dialog.classList.add("association");
  let selected,
    review,
    rows,
    active = false;
  const feedback = el("p", { role: "alert", tabindex: -1 });
  const show = (...children) => area.replaceChildren(...children, feedback);
  const edited = () => (rows || []).filter((r) => !r.port.disabled || r.port.value);
  guardDialog(dialog, () => "the service selection for " + selected.root,
    () => edited().length > 0, () => active);
  // Clear a rejected preview on correction. An uncertain write remains
  // visible until its receipt has been checked or explicitly dismissed.
  area.addEventListener("input", () => {
    if (rows && !active) feedback.textContent = "";
  });
  function remember(value) {
    try {
      if (value) sessionStorage.setItem(associationKey, JSON.stringify(value));
      else sessionStorage.removeItem(associationKey);
    } catch {}
  }
  async function run(data, description, done) {
    if (active) return;
    active = true;
    feedback.textContent = "";
    const pending = workflowState("loading", description, "");
    area.inert = true;
    area.before(pending);
    const close = dialog.querySelector("header button");
    close.disabled = true;
    const guard = (e) => e.preventDefault();
    dialog.addEventListener("cancel", guard);
    let result, error;
    try {
      result = await requestFor("", "/associate", data);
    } catch (err) {
      error = err;
    } finally {
      active = false;
      area.inert = false;
      pending.remove();
      close.disabled = false;
      dialog.removeEventListener("cancel", guard);
    }
    if (!dialog.open) return;
    if (!error) return done(result);
    if (data.action === "apply" && !(error.httpStatus >= 400 && error.httpStatus < 500)) return unknown(data);
    if (data.action === "apply") remember(null);
    feedback.textContent = error.message;
    if (data.action === "status")
      feedback.textContent += " If the builder restarted, open the folder to check for services.json.";
    feedback.focus();
  }
  const pick = () =>
    run({ action: "select" }, "Choose the folder containing services/", (data) => {
      if (data.cancelled) {
        if (!selected && !prior) return dialog.close();
        area.querySelector("button")?.focus();
        return;
      }
      const pending = edited();
      if (!pending.length && !prior) return openSelection(data);
      const confirm = modal(prior ? "Stop tracking the earlier request?" : "Replace service selection?",
        el("div", { class: "body" },
          prior
            ? el("p", {}, "The outcome of 1 workspace request is unknown. You will lose this status check. The earlier request could still finish.")
            : namedImpact("service", pending.map((r) => r.name + (r.port.value ? " · " + r.port.value : ""))),
          el("p", {}, "Continue with " + data.root + "? This does not write a workspace file."),
        ),
      );
      confirm.classList.add("domain-form", "domain-task");
      confirm.append(el("footer", {},
        button(prior ? "Keep tracking" : "Keep editing", null, () => confirm.close()),
        button(prior ? "Stop tracking" : "Replace selection", null, () => {
          confirm.close();
          if (prior) {
            remember(null);
            prior = null;
          }
          openSelection(data);
        }, "danger"),
      ));
      confirm.querySelector("footer button").focus();
    });
  function openSelection(data) {
    selected = data;
    rows = data.names.map((name) => {
      const port = input("", { inputmode: "numeric", maxlength: 5, disabled: "" });
      const enabled = checkbox(
        "Include " + name,
        false,
        (checked) => {
          port.disabled = !checked;
        },
        true,
      );
      return { name, port, node: el("div", {}, enabled, label("Port for " + name, port)) };
    });
    edit();
  }
  function edit() {
    feedback.textContent = "";
    const reviewButton = button(
      "Review association",
      "arrow",
      () => {
        const assignments = rows.filter((r) => !r.port.disabled).map((r) => r.name + "=" + r.port.value);
        run(
          { action: "preview", ticket: selected.ticket, assignments },
          "Checking service ownership…",
          confirmSelection,
        );
      },
      "primary",
    );
    show(
      el("strong", {}, selected.root),
      el(
        "p",
        {},
        "Include trusted projects under services/ and give each a distinct local port from 1 to 65535.",
      ),
      el("div", { class: "association-list" }, ...rows.map((r) => r.node)),
      reviewButton,
      button("Change folder…", "folder", pick),
    );
    area.querySelector("input").focus();
  }
  function confirmSelection(data) {
    review = data.revision;
    const create = button(
      "Create workspace",
      "check",
      () => {
        const receipt = { ticket: selected.ticket, revision: review };
        remember(receipt);
        run({ ...receipt, action: "apply" }, "Creating services.json…", complete);
      },
      "primary",
    );
    show(
      el("strong", {}, selected.root),
      el(
        "p",
        {},
        "Create services.json here. This keeps service files, records and database settings in place.",
      ),
      el(
        "div",
        { class: "association-list" },
        ...data.services.map((m) =>
          el(
            "div",
            {},
            el("strong", {}, m.name),
            el("span", {}, [m.runtime, m.database, "Port " + m.port].join(" · ")),
            el("p", {}, [...m.owns, ...(m.identity ? ["Identity"] : [])].join(", ") || "No modules"),
          ),
        ),
      ),
      el("small", {}, "Revision " + review),
      button("Edit selection", null, edit),
      create,
    );
    area.querySelector("button").focus();
  }
  function unknown({ ticket, revision }) {
    prior = { ticket, revision };
    rows = null;
    const check = button(
      "Check status",
      null,
      () =>
        run({ action: "status", ticket, revision }, "Checking the original request…", (result) =>
          result.pending ? unknown({ ticket, revision }) : complete(result),
        ),
      "primary",
    );
    show(
      workflowState(
        "unknown",
        "Workspace creation unconfirmed",
        "Check this request again or open the folder to inspect services.json. Checking never resends the write.",
      ),
      check,
      button("Choose another folder…", "folder", pick),
    );
    check.focus();
  }
  function complete(result) {
    prior = null;
    rows = null;
    remember(null);
    const enter = button(
      "Open workspace",
      "arrow",
      () => {
        dialog.close();
        const go = () =>
          location.assign("/?edit&view=services#project=" + encodeURIComponent(result.session));
        if (unavailable) go();
        else projects.leave(go);
      },
      "primary",
    );
    show(
      workflowState(
        "success",
        "Workspace created",
        "services.json is ready. Your service sources are unchanged.",
      ),
      enter,
    );
    enter.focus();
  }
  let prior;
  try {
    prior = JSON.parse(sessionStorage.getItem(associationKey));
  } catch {}
  if (prior?.ticket && prior?.revision) unknown(prior);
  else {
    prior = null;
    show(button("Choose workspace folder…", "folder", pick));
    pick();
  }
}

async function openHelp(source = false) {
  // WebKit leaves pointer-activated buttons unfocused. The dialog returns
  // to the active element on dismissal, including after a failed read.
  source?.currentTarget?.focus({ preventScroll: true });
  const fromArchive = source === true;
  const terminal = el(
    "details",
    { class: "terminal-help" },
    el("summary", {}, "Open from a terminal", icon("down")),
    el("p", {}, "In your project directory, run either command and follow its private link."),
    el("pre", {}, "kimepop gui --project . --port 0\nkimepop-go gui --project . --port 0"),
    el("p", {}, "From the generator checkout, use the absolute path to your project."),
    el("pre", {}, "npm run gui -- --project /path/to/api --port 0"),
    el("p", {}, "Editing project files requires the Node.js host. Review changes before applying them."),
  );
  const status = el("p", { role: "status" }, "Checking folder access…");
  const area = el(
    "div",
    { class: "body" },
    el("p", {}, "Choose a generated project, a services.json workspace or a Go manifest workspace."),
    el("p", { class: "wb-hint" }, "Only open trusted folders. Generating files can run project code."),
    status,
    terminal,
    el("details", { class: "terminal-help" },
      el("summary", {}, "Open a Go manifest workspace", icon("down")),
      el("p", {}, "Choose the folder containing workspace.json or the generated folder containing go.work and release.json. Folder selection opens a read-only view."),
      el("p", {}, "To review and run commands, follow Setup guide in the workspace. It uses a private KIMEPOP_GUI_GO_WORKSPACE profile on this computer."),
    ),
  );
  const dialog = modal("Open an existing project", area);
  const response = await fetch("/").catch(() => null);
  if (!dialog.open) return;
  if (!response?.headers.has("X-Kimepop-Folder")) {
    if (response) status.remove();
    else status.textContent = "The builder is unreachable. Reopen it using a command below.";
    terminal.open = true;
    return;
  }
  const feedback = el("p", { role: "alert" });
  const choose = button(
    "Choose folder…",
    "folder",
    async () => {
      choose.disabled = true;
      choose.setAttribute("aria-busy","true");
      const opening=workflowState("loading","Opening folder…","Select a trusted project. Kimepop will check its local files.");
      choose.after(opening);
      feedback.textContent = "";
      try {
        const result = await request("/choose");
        if (dialog.open && area.isConnected && result.session) {
          const route = new URL("/?edit", location.origin);
          if (!unavailable && fromArchive !== true) {
            if (activeView && titleOf(activeView)) route.searchParams.set("view", activeView);
            else if (!activeView) route.searchParams.set("view", schemaView ? "schema" : "fields");
          }
          route.hash = "project=" + result.session;
          dialog.close();
          const switchFolder = () => {
            if (!session && !unavailable && store) rememberSource(result.session, serviceKey);
            location.assign(route);
          };
          if (unavailable) switchFolder();
          else projects.leave(switchFolder);
        }
      } catch (err) {
        feedback.textContent = err.message;
      } finally {
        opening.remove();
        choose.removeAttribute("aria-busy");
        choose.disabled = false;
      }
    },
    "primary",
  );
  status.replaceWith(choose, feedback);
  if (response.headers.has("X-Kimepop-Go-Init") && !workspace?.deployment && !workspace?.workspaceTarget) {
    choose.after(button("Initialize Go folder…", "plus", async ({ currentTarget }) => {
      try {
        const { initializeGo } = await import("./go-tools.js");
        if (dialog.open) initializeGo(currentTarget, requestFor, enterInitializedGo);
      } catch {
        feedback.textContent = "Restart the desktop builder to initialize a Go service.";
      }
    }));
  }
  if (response.headers.has("X-Kimepop-Association")) {
    choose.after(button("Associate services…", "layers", () => {
      dialog.close();
      serviceAssociation();
    }), el("p", { class: "wb-hint" }, "For separate projects inside services/ without a workspace manifest."));
  }
}

function enterInitializedGo(token) {
  const destination = new URL("/?view=overview", location.origin);
  destination.hash = "project=" + token;
  const go = () => location.assign(destination);
  if (unavailable) go();
  else projects.leave(go);
}

function request(route, data = {}, signal) {
  return requestFor(session, route, data, signal);
}
async function requestFor(grant, route, data, signal) {
  const response = await fetch(route, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Kimepop-Session": grant },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Object.assign(Error(await response.text()), { httpStatus: response.status });
  if (route === "/operations" && data.action === "downloadBuild" &&
      response.headers.get("Content-Type") === "application/octet-stream")
    return response.arrayBuffer();
  return response.json();
}

function trackedFields(d) {
  return d.modules.flatMap((m) =>
    m.fields
      .filter((f) => f.type === "sequence" && numberingOptions(f.numbering || {}))
      .map((f) => m.name + "." + f.name),
  );
}

// Keep only a random attempt ID in this tab. A reload looks up the receipt
// from the private project session and never replays the write.
const attemptKey = "kimepop.numberReview" + (session ? "." + session : "");
function lastAttempt() {
  try {
    return sessionStorage.getItem(attemptKey);
  } catch {
    return null;
  }
}
function backfillDialog(recover, requested) {
  const targets = trackedFields(workspace.design);
  if (requested && !targets.includes(requested))
    return notify("This sequence is unavailable. Reopen the saved project before backfilling.");
  let target = requested || targets.find((name) => name.startsWith(selected?.name + ".")) || targets[0];
  const body = el("div", { class: "body" });
  const footer = el("footer");
  const dialog = modal("Backfill numbers", body, footer);
  dialog.className = "backfill";
  const close = dialog.querySelector("header button");
  let operatorId = "";
  let submitted = false;
  const leave = guardDialog(
    dialog,
    () => "the number backfill for " + design.name,
    () => !submitted && !!(operatorId || body.querySelector("input:checked")),
    () => close.disabled,
  );
  const dismiss = (title) => button(title, null, () => leave());
  const db = databases[design.runtime === "go" ? design.database : design.nodeDatabase];
  const identity = (database) =>
    el("p", { class: "db-target" }, icon("db"), [design.name, db, database].filter(Boolean).join(" / "));
  const change = (title, contents, actions = []) => {
    sourceTitle(dialog, title);
    body.replaceChildren(...contents);
    footer.replaceChildren(...actions);
    footer.hidden = !actions.length;
    dialog.scrollTop = 0;
    const heading = dialog.querySelector("h2");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  };
  function choose() {
    const info = [identity()];
    if (!persisted || !targets.length) {
      info.push(
        el(
          "p",
          {},
          !persisted
            ? "Review and apply your source changes before previewing the database."
            : "Choose a sequence field, open Numbering and enable gapless numbering or reservations. Review and apply the source changes first.",
        ),
      );
      return change("Backfill numbers", info, [dismiss("Done")]);
    }
    info.push(
      label(
        "Sequence field",
        picker("Sequence field", Object.fromEntries(targets.map((v) => [v, v])), target, (v) => (target = v)),
      ),
      el(
        "p",
        {},
        "Preview every record in this series, including archived records. Existing numbers stay unchanged.",
      ),
      el("p", {}, "The preview reads the project database. It makes no changes."),
    );
    change("Backfill numbers", info, [
      dismiss("Cancel"),
      button("Preview backfill", "arrow", previewNumbers, "primary"),
    ]);
  }
  function register(result) {
    // The reviewed snapshot and its approval always cover the full series.
    // Reorder only the displayed rows. Equal values keep their preview order.
    const present = (v) => v != null && v !== "" && v !== "—";
    const operation = result.status === "complete" ? "Registered" : result.id ? "Register" : "On hold";
    const rows = result.rows.map((r, index) => ({
      index,
      reference: r.reference,
      id: r.id,
      status: r.status,
      state: r.action === "Blocked" ? "Blocked" : r.state,
      action: r.action === "Skip" ? "Unchanged" : r.action === "Blocked" ? "Review" : operation,
    }));
    const columns = Object.entries({
      reference: "Number",
      id: "Record ID",
      status: "Status",
      state: "State",
      action: "Action",
    }).filter(([key]) => rows.some((row) => present(row[key])));
    const copyResult = el("output", { "aria-live": "polite" });
    function value(key, v) {
      if (!present(v)) return el(key === "reference" ? "strong" : "span", {}, "—");
      if (key === "reference") return el("strong", {}, v);
      if (key === "state") return el("span", { class: "number-state " + v }, v);
      if (key !== "id") return el("span", {}, v);
      const id = el("span", { class: "record-id" }, v);
      const copy = action("Copy record ID " + v, "copy", async () => {
        id.parentElement.append(copyResult);
        copyResult.textContent = "";
        try {
          await navigator.clipboard.writeText(String(v));
          if (copyResult.parentElement === id.parentElement) copyResult.textContent = "Copied " + v;
        } catch {
          if (copyResult.parentElement === id.parentElement)
            copyResult.textContent = "Copy unavailable. Select the ID to copy it.";
        }
      });
      return el("span", { class: "register-id" }, id, copy);
    }
    const entries = el("tbody");
    for (const row of rows) {
      row.node = el(
        "tr",
        {},
        ...columns.map(([key, name]) =>
          el("td", {}, el("span", { class: "cell-label", "aria-hidden": true }, name), value(key, row[key])),
        ),
      );
      entries.append(row.node);
    }
    const headings = el("tr");
    const collator = new Intl.Collator(undefined, { numeric: true });
    let sorted, direction;
    for (const [key, name] of columns) {
      const heading = el("th", { scope: "col", "aria-sort": "none" });
      const trigger = button(
        name,
        null,
        () => {
          direction = sorted === key && direction === 1 ? -1 : 1;
          sorted = key;
          for (const th of headings.children) th.setAttribute("aria-sort", "none");
          heading.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
          const ordered = rows.slice().sort((a, b) => {
            const x = a[key],
              y = b[key];
            if (!present(x) || !present(y)) return Number(present(y)) - Number(present(x));
            return direction * collator.compare(x, y) || a.index - b.index;
          });
          entries.replaceChildren(...ordered.map((row) => row.node));
        },
        "plain",
      );
      trigger.append(el("span", { class: "sort-mark", "aria-hidden": true }));
      heading.append(trigger);
      headings.append(heading);
    }
    const count = rows.length + (rows.length === 1 ? " record" : " records");
    const blocked = rows.filter((row) => row.state === "Blocked").length;
    return el(
      "div",
      { class: "number-register", tabindex: 0 },
      el(
        "table",
        { "aria-label": "Number register" },
        el("caption", {}, count + (blocked ? " · " + blocked + " blocked" : "")),
        el("thead", {}, headings),
        entries,
      ),
    );
  }
  function details(result) {
    const info = [identity(result.database), el("h3", {}, result.target)];
    if (result.rows.length) info.push(register(result));
    for (const c of result.counters)
      info.push(
        el(
          "p",
          {},
          c.pattern === "{number}"
            ? "Next number · " + c.next
            : "Next counter for " + c.pattern + " · " + c.next,
        ),
      );
    return info;
  }
  function retry(message) {
    submitted = false;
    change(
      "Check backfill",
      [identity(), el("p", { role: "alert" }, message)],
      [dismiss("Close"), button("New preview", null, choose, "primary")],
    );
  }
  async function previewNumbers() {
    change("Checking numbers", [el("p", { role: "status" }, "Reading " + target + "…")]);
    let plan;
    try {
      plan = await request("/numbers/preview", { revision: workspace.revision, target });
    } catch (err) {
      return retry(err.message);
    }
    if (!dialog.open || plan.target !== target) return;
    const info = details(plan);
    const blocked = plan.issues.length > 0;
    info.splice(
      2,
      0,
      el(
        "p",
        { class: "review-count", role: "status" },
        blocked
          ? "Resolve conflicts before applying."
          : !plan.id
            ? plan.rows.length
              ? "Already up to date"
              : "No records in this series."
            : plan.changes + " to register · " + plan.skipped + " unchanged",
      ),
    );
    if (blocked)
      info.push(el("ul", { class: "conflicts", role: "alert" }, ...plan.issues.map((v) => el("li", {}, v))));
    const actions = [button("Back", null, choose)];
    if (plan.id) {
      const hint = el("p", { id: "actor-hint", role: "alert" });
      const operator = input(operatorId, {
        maxlength: 128,
        required: "",
        "aria-describedby": "actor-hint",
        pattern: "[A-Za-z0-9_.@\\-]{1,128}",
        oninput: validate,
      });
      const confirm = checkbox("I have a backup and paused writes", false, validate, true);
      const apply = button("Apply backfill", "check", () => send(plan.id, operator.value), "primary");
      function validate() {
        operatorId = operator.value;
        hint.textContent = operator.validity.patternMismatch
          ? "Use letters, digits, dots, hyphens, underscores or @."
          : "";
        apply.disabled = !operator.validity.valid || !confirm.querySelector("input").checked;
      }
      validate();
      info.push(
        el(
          "p",
          {},
          "Check the proposed states against your records. Voids are permanent. The source backup excludes database records.",
        ),
        label("Operator ID", operator),
        hint,
        confirm,
      );
      actions.push(apply);
    } else actions.push(dismiss("Done"));
    change("Review backfill", info, actions);
  }
  function result(data) {
    if (data.status === "pending")
      return uncertain(data.id, "The database operation is still in progress.", data.target);
    try {
      sessionStorage.removeItem(attemptKey);
    } catch {}
    if (data.status !== "complete") return retry(data.message);
    const info = details(data);
    info.splice(
      2,
      0,
      el(
        "p",
        { role: "status", class: "review-count" },
        data.applied +
          " record" +
          (data.applied === 1 ? "" : "s") +
          " updated · " +
          data.skipped +
          " unchanged",
      ),
    );
    if (design.runtime === "go")
      info.push(
        el(
          "p",
          {},
          "For versioned databases, apply and verify the tracking migration before restarting the service.",
        ),
      );
    change("Backfill complete", info, [button("Done", "check", () => dialog.close(), "primary")]);
  }
  function uncertain(id, message, pendingTarget) {
    // After a reload only the receipt identifies the series that is still running.
    change(
      pendingTarget ? "Backfill in progress" : "Check backfill",
      pendingTarget
        ? [identity(), el("h3", {}, pendingTarget), el("p", { role: "status" }, message)]
        : [el("p", { role: "alert" }, message)],
      [button("Check status", null, () => check(id), "primary")],
    );
  }
  async function check(id) {
    change("Checking backfill", [el("p", { role: "status" }, "Looking up the previous attempt…")]);
    try {
      result(await request("/numbers/status", { id }));
    } catch (err) {
      if (/Result unavailable/.test(err.message)) {
        sessionStorage.removeItem(attemptKey);
        return retry(err.message);
      }
      uncertain(id, "Status unavailable. Check again before starting another backfill.");
    }
  }
  async function send(id, actor) {
    try {
      sessionStorage.setItem(attemptKey, id);
    } catch {
      return retry("Enable session storage so this tab can recover the result.");
    }
    close.disabled = true;
    submitted = true;
    change("Applying backfill", [el("p", { role: "status" }, "Rechecking and registering " + target + "…")]);
    try {
      result(await request("/numbers/apply", { id, actor, confirmed: true }));
    } catch (err) {
      if (err.httpStatus === 422) {
        sessionStorage.removeItem(attemptKey);
        return retry(err.message);
      }
      uncertain(id, "The response was lost. Check the result before retrying.");
    } finally {
      close.disabled = false;
    }
  }
  if (recover) check(recover);
  else choose();
}

async function schemaMigration(recover = false, mode = "fields") {
  const { migrationDialog } = await import("./migrations.js");
  migrationDialog({
    workspace, selected, persisted, request, loadProject, session, recover, mode,
    go: navigate, originView: activeView || (schemaView ? "schema" : "fields"), draft: design,
  });
}

async function nodeImport(trigger) {
  const owner = workspace;
  const dialog = trigger.closest("dialog");
  const tools = dialog.querySelector(".body");
  const title = "Import Node.js modules";
  const status = el("p", { role: "status" }, "Checking folder access…");
  const select = button("Choose Node.js folder…", "folder", () => {
    if (owner !== workspace || !persisted || draftGuard?.dirty()) {
      status.hidden = false;
      status.textContent = "Finish or undo unsaved edits before importing modules.";
      return;
    }
    status.hidden = true;
    review("import-node", select, message => {
      if (!dialog.open || !select.isConnected) return;
      status.hidden = false;
      status.textContent = message;
      select.focus();
    });
  }, "primary");
  select.disabled = true;
  const body = el("div", { class: "body" },
    el("p", {}, "Choose one standalone Node.js project to preview new modules for ", el("strong", {}, owner.design.name), "."),
    el("p", {}, "Select the project root. Include up to 32 public modules with simple fields, child modules and statuses."),
    el("p", {}, "Kimepop reads declarations without running or changing the Node.js source. Records, settings, examples and IAM stay in the original project."),
    status,
    select,
  );
  tools.replaceWith(body);
  sourceTitle(dialog, title);
  dialog.classList.add("source-review");
  dialog.querySelector("header button").focus({preventScroll:true});
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    sourceTitle(dialog, "Project tools");
    dialog.classList.remove("source-review");
    body.replaceWith(tools);
    trigger.focus();
  }, { once: true });
  if (!persisted || draftGuard?.dirty()) {
    status.textContent = "Finish or undo unsaved edits before importing modules.";
    return;
  }
  const host = await fetch("/").catch(() => null);
  if (!dialog.open || !select.isConnected || owner !== workspace) return;
  if (!host?.headers.has("X-Kimepop-Node-Import")) {
    status.textContent = host
      ? "Start the desktop builder with kimepop gui, then use Open project to select the Go service."
      : "The builder is unreachable. Reopen the desktop builder to try again.";
    return;
  }
  status.hidden = true;
  select.disabled = false;
}

const specificationTasks = {
  fmt: {
    title: "Format specifications",
    icon: "document",
    effect: "Only JSON spacing and indentation change.",
    apply: "Format files",
    empty: "Every specification is formatted.",
  },
  "spec-migrate": {
    title: "Add specification versions",
    icon: "layers",
    effect: "Add specVersion 1 where it is missing and format those files. Existing versions stay unchanged.",
    apply: "Add versions",
    empty: "Every specification has a version.",
  },
};

const goDocumentation = {
  title: "Refresh documentation",
  effect: "Rebuild the API reference, OpenAPI contract and bundled guides from saved files. This also updates their ownership record. Application code stays unchanged.",
  apply: "Refresh files",
  empty: "Documentation is up to date.",
};

function goSourceTools(owner) {
  if (owner.design.runtime !== "go" || owner.deployment || owner.workspaceTarget) return null;
  const revision = owner.revision;
  const issue = specificationProblem(owner, revision);
  const hint = el("p", {}, issue || "Check a framework upgrade or review generated documentation from saved files.");
  const check = () => {
    const problem = specificationProblem(owner, revision);
    if (!problem) return true;
    hint.setAttribute("role", "alert");
    hint.textContent = problem;
    return false;
  };
  const report = button("Upgrade report", "search", async ({ currentTarget }) => {
    if (!check()) return;
    try {
      const { upgradeReport } = await import("./go-tools.js");
      if (currentTarget.closest("dialog")?.open && check())
        upgradeReport(currentTarget, request, owner, () => !specificationProblem(owner, revision));
    } catch {
      notify("Restart the builder to load the upgrade report.");
    }
  });
  const docs = button(goDocumentation.title, "document", ({ currentTarget }) => {
    if (check()) review("docs", currentTarget);
  });
  report.disabled = docs.disabled = !!issue;
  return el("div", { role: "group", "aria-label": "Go maintenance", class: "stack" },
    el("h3", {}, "Go maintenance"), hint, projectToolActions(report, docs));
}

function validGoReview(task, result) {
  if (result.specifications !== task || !Array.isArray(result.files)) return false;
  if (!result.files.length) return true;
  if (!result.id || !result.recoverable) return false;
  if (task !== "docs")
    return result.files.every(file => file.action === "Update" && file.origin === "definition" && file.path);
  const paths = new Set([".kimepop/state.json", "docs/API.md", "internal/modules/openapi.json",
    "docs/_generated/KIMEPOP.md", "docs/_generated/GUI.md"]);
  return result.files.every(file => paths.delete(file.path) &&
    (file.action === "Update" || (file.action === "Add" && file.path !== ".kimepop/state.json")));
}

function projectToolActions(...controls) {
  return el("div", { class: "project-tool-actions" }, ...controls);
}

function specificationProblem(owner, revision) {
  if (
    workspace !== owner ||
    !revision ||
    owner.revision !== revision ||
    owner.workspaceTarget ||
    owner.deployment ||
    owner.design.runtime !== "go"
  )
    return "Reopen the Go service and review its saved files again.";
  if (pendingSource())
    return "Close Project tools and choose Check source status before reviewing more files.";
  if (!persisted || draftGuard?.dirty())
    return "Finish or undo unsaved edits before reviewing saved specifications.";
  return "";
}

function specificationTools(owner) {
  if (owner.design.runtime !== "go" || owner.deployment || owner.workspaceTarget) return null;
  const revision = owner.revision;
  const issue = specificationProblem(owner, revision);
  const hint = el("p", {}, issue || "Review changes to the module JSON files saved in this service.");
  const controls = Object.entries(specificationTasks).map(([task, spec]) => {
    const run = button(spec.title, spec.icon, ({ currentTarget }) => {
      const problem = specificationProblem(owner, revision);
      if (problem) {
        hint.setAttribute("role", "alert");
        hint.textContent = problem;
        return;
      }
      review(task, currentTarget);
    });
    run.disabled = !!issue;
    return run;
  });
  return el(
    "div",
    { role: "group", "aria-label": "Saved Go specifications", class: "stack" },
    el("h3", {}, "Saved Go specifications"),
    hint,
    projectToolActions(...controls),
  );
}

function projectTools() {
  const tools = modal(
    "Project tools",
    el(
      "div",
      { class: "body project-tool-list" },
      el(
        "p",
        {},
        design.name +
          " · " +
          (design.runtime === "go" ? "Go" : "Node.js") +
          " · " +
          databases[design.runtime === "go" ? design.database : design.nodeDatabase],
      ),
      el("h3", {}, "Source tools"),
      el("p", {}, "Review changes on a staged copy before applying them."),
      projectToolActions(
        ...[
          ["generate", "Regenerate modules"],
          ["doctor", "Run doctor"],
          ["upgrade", "Upgrade framework"],
          ["add-iam", "Add IAM"],
        ]
          .filter(
            ([task]) =>
              task !== "add-iam" ||
              (!workspace.membership &&
                !design.modules.some((m) => m.domain === "iam") &&
                !design.enterprise &&
                Object.hasOwn(
                  nodeDatabases,
                  design.runtime === "go" ? design.database : design.nodeDatabase,
                )),
          )
          .map(([task, title]) =>
            button(title, "terminal", () => {
              tools.close();
              review(task);
            }),
          ),
        design.runtime === "go" &&
          !workspace.deployment &&
          !workspace.membership &&
          !design.enterprise &&
          !workspace.design.architecture &&
          !design.modules.some((m) => m.domain === "iam")
          ? button("Import Node.js modules", "folder", ({ currentTarget }) => nodeImport(currentTarget))
          : null,
        !workspace.deployment && !workspace.workspaceTarget
          ? button("Validate & export graph", "workflow", async ({ currentTarget }) => {
              const owner = workspace;
              try {
                const { sourceGraph } = await import("./source-graph.js");
                if (owner === workspace && currentTarget.closest("dialog")?.open)
                  sourceGraph(currentTarget, request, owner, () => workspace === owner);
              } catch {
                notify("Restart the builder to load saved module validation.");
              }
            })
          : null,
        !workspace.deployment
          ? button("Source history", "timestamp", async ({ currentTarget }) => {
              try {
                const { sourceHistory } = await import("./source-history.js");
                sourceHistory(currentTarget, request, workspace.design.name);
              } catch {
                notify("Restart the builder to load source history.");
              }
            })
          : null,
        ...(!design.enterprise && !workspace.membership
          ? [
              button("Export standalone IAM", "encrypted", () => {
                tools.close();
                exportIdentity();
              }),
            ]
          : []),
      ),
      ...sourceRestoreActions(),
      specificationTools(workspace),
      goSourceTools(workspace),
      el("h3", {}, "Database"),
      el("p", {}, "Review existing sequence numbers before enabling tracking on stored records."),
      projectToolActions(
        button("Schema migration", "db", () => {
          tools.close();
          schemaMigration();
        }),
        button("Backfill numbers", "db", () => {
          tools.close();
          backfillDialog(lastAttempt());
        }),
      ),
    ),
  );
}

// A bookmarked deployment can be opened from an unrelated page. Only offer a
// return to an earlier directory that opened this tenant in this project.
function tenantDirectoryEntry(data) {
  const nav = window.navigation;
  if (!nav?.currentEntry || !data.projectScope || !data.deployment?.id) return;
  return nav.entries().slice(0, nav.currentEntry.index).reverse().find((entry) => {
    const target = entry.getState()?.tenantDirectory;
    if (!entry.url || target?.scope !== data.projectScope || target.row !== data.deployment.id) return false;
    const url = new URL(entry.url);
    return url.origin === location.origin && url.pathname === "/" &&
      url.searchParams.getAll("view").length === 1 && url.searchParams.get("view") === "tenants" &&
      !url.searchParams.has("service") && /^#project=[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(url.hash);
  });
}

function loadProject(data) {
  lastReview = undefined;
  workspace = data;
  if (!data.deployment && !sessionStorage.getItem("kimepop.workspace-entry." + session))
    rememberFolder(session, data.design.name);
  if (data.deployment) {
    const tools = $("#top .tools");
    tools.replaceChildren(button("Server", "terminal", () => navigate("server")));
    const parent = tenantDirectoryEntry(data);
    if (parent)
      tools.append(
        button("Switch tenant", "layers", () => leaveDraft(() => {
          const unavailable = () => notify("Reopen the project’s tenant directory to switch tenants.");
          if (tenantDirectoryEntry(data)?.key !== parent.key) return unavailable();
          window.navigation.traverseTo(parent.key).finished.catch(unavailable);
        }), "primary"),
      );
  }
  import("./operations.js")
    .then(({ watchDesktop }) => {
      if (workspace === data) watchDesktop(request);
    })
    .catch(() => notify("Desktop notification controls are unavailable."));
  const previous = selected?.name;
  replace(structuredClone(data.design));
  syncRoute();
  selected = design.modules.find((m) => m.name === previous) || selected;
  selectRouteModule();
  render();
}

const sourceKey = "kimepop.source." + session;
let submittedSource;
function pendingSource() {
  try {
    return sessionStorage.getItem(sourceKey);
  } catch {
    return null;
  }
}
function sourceButton(pending) {
  const trigger = $("#top .tools .generate");
  if (!trigger) return;
  const text = pending ? "Check source status" : "Review changes";
  trigger.setAttribute("aria-label", text);
  trigger.querySelector("span").textContent = text;
}
function sourceTitle(dialog, title) {
  dialog.setAttribute("aria-label", title);
  dialog.querySelector("h2").textContent = title;
}
function sourceRestoreActions() {
  if (!workspace?.sourceUndo || pendingSource()) return [];
  const launch = button("Review source restore", "undo", () => review("restore-source", launch));
  launch.disabled = !persisted || !!draftGuard?.dirty();
  return [
    el("p", {}, launch.disabled
      ? "Finish or undo unsaved edits before restoring source."
      : "Restore the previous source in this session while the project and its backup are unchanged."),
    launch,
  ];
}
function recoverSource(id) {
  const body = el("div", { class: "body" });
  const dialog = modal("Source changes", body);
  dialog.classList.add("source-review");
  sourceButton(true);
  return sourceAttempt(id, dialog, body, "status");
}
function reopenSource(dialog, body) {
  const current = workspace.design.modules,
    edited = design.modules;
  const names = [...new Set([...current, ...edited].map((m) => m.name))].filter(
    (name) =>
      JSON.stringify(current.find((m) => m.name === name)) !==
      JSON.stringify(edited.find((m) => m.name === name)),
  );
  const prompt = modal(
    "Reopen " + design.name + "?",
    el(
      "div",
      { class: "body" },
      el(
        "p",
        {},
        names.length
          ? "Discard unapplied edits to " +
              names.length +
              " module" +
              (names.length === 1 ? "" : "s") +
              " and load the latest files from disk."
          : "Load the latest files from disk.",
      ),
      names.length ? el("ul", {}, ...names.map((name) => el("li", {}, name))) : null,
      names.length ? button("Save draft", "save", save) : null,
    ),
  );
  prompt.classList.add("source-review");
  prompt.append(
    el(
      "footer",
      {},
      button("Keep editing", null, () => prompt.close()),
      button(
        names.length ? "Discard and reopen" : "Reopen",
        null,
        async () => {
          prompt.close();
          try {
            const latest = await request("/project");
            if (!dialog.open) return;
            dialog.close();
            loadProject(latest);
          } catch (error) {
            if (dialog.open) body.replaceChildren(el("p", { role: "alert" }, error.message));
          }
        },
        names.length ? "danger" : "primary",
      ),
    ),
  );
}
function sourceError(dialog, body, message) {
  sourceTitle(dialog, "Changes not applied");
  body.replaceChildren(
    workflowState("error",message,"Your draft is still available. Review it again before applying.",[
      button("Keep editing", null, () => dialog.close(), "primary"),
      button("Reopen project", "folder", () => reopenSource(dialog, body))]),
  );
}
async function sourceAttempt(id, dialog, body, action) {
  const write = action === "apply" || action === "copy";
  const copy = action === "copy" || (!write && copyPending(sourceKey, id));
  const close = dialog.querySelector("header button");
  if (close.disabled || !dialog.open || (write && pendingSource())) return;
  dialog.classList.toggle("source-confirm", copy);
  dialog.classList.toggle("source-copy-receipt", copy);
  dialog.querySelector("footer")?.remove();
  close.disabled = true;
  dialog.oncancel = (e) => e.preventDefault();
  body.replaceChildren(
    el(
      "p",
      { role: "status" },
      write
        ? copy ? "Choose a private folder on this computer. Publishing the reviewed copy…" : "Applying source changes…"
        : action === "cancel"
          ? "Cancelling the pending apply…"
          : "Checking the saved revision…",
    ),
  );
  const clear = () => {
    try {
      sessionStorage.removeItem(sourceKey);
      sessionStorage.removeItem(sourceKey + ".copy");
    } catch {}
    submittedSource = undefined;
    sourceButton(false);
  };
  const check = () => sourceAttempt(id, dialog, body, "status");
  try {
    if (write) {
      try {
        if (copy) sessionStorage.setItem(sourceKey + ".copy", id);
        sessionStorage.setItem(sourceKey, id);
        submittedSource = JSON.stringify(design);
      } catch {
        sourceError(dialog, body, "Enable session storage to recover the result before applying changes.");
        return;
      }
    }
    const data = await request(action === "apply" ? "/apply" : "/apply/" + action, { id });
    if (!dialog.open || pendingSource() !== id) return;
    if (data.state === "ready" || data.state === "running") {
      const ready = data.state === "ready";
      sourceTitle(dialog, copy ? "Source copy pending" : ready ? "Waiting for apply" : "Applying changes");
      body.replaceChildren(
        el(
          "p",
          { role: "status" },
          ready
            ? "The editor has not received the apply request for " +
                data.count +
                " files in " +
                design.name +
                ". Cancel to prevent late delivery, or check again."
            : copy ? "The host is waiting for a folder or preparing the copy. Check again for the result."
              : "The editor is applying the reviewed changes. Check again for the saved revision.",
        ),
        button("Check status", null, check, "primary"),
      );
      if (ready)
        body.append(button("Cancel pending apply", null, () => sourceAttempt(id, dialog, body, "cancel")));
      return;
    }
    if (data.state === "rejected" || data.state === "copied") {
      // Restore the exact submitted version after reload, never rebase a
      // rejected design on a newer project revision.
      if (submittedSource === undefined && persisted && data.draft) {
        const draft = readDesign(JSON.stringify(data.draft), undefined, { source: true });
        workspace = { ...workspace, revision: data.revision };
        replace(draft);
        syncRoute();
        selectRouteModule();
        render();
      }
      if (data.state === "copied") {
        sourceTitle(dialog, "Source copy ready");
        const done = button("Done", null, () => dialog.close(), "primary");
        body.replaceChildren(sourceCopyResult(data));
        dialog.append(el("footer", {}, done));
        body.scrollTop = 0;
        done.focus();
      } else sourceError(dialog, body, data.message);
      clear();
      return;
    }
    if (!["saved", "newer"].includes(data.state) || !data.design || !data.backup)
      throw Object.assign(Error("Missing saved revision"), { inspectBackup: true });
    const newerDraft =
      submittedSource === undefined ? !persisted : JSON.stringify(design) !== submittedSource;
    if (!newerDraft) loadProject(data);
    clear();
    sourceTitle(dialog, data.restored ? "Source restored" : "Changes applied");
    body.replaceChildren(el("p", {}, "Backups of changed and removed files are in " + data.backup));
    if (data.state === "newer")
      body.append(
        el(
          "p",
          { role: "status" },
          newerDraft
            ? "The reviewed change was saved. There are newer changes on disk."
            : "The reviewed change was saved. The project now shows newer changes from disk.",
        ),
      );
    if (newerDraft) {
      const download = button("Save draft", "save", save, "primary");
      body.prepend(
        el(
          "p",
          { role: "status" },
          "Your later browser edits are still open. Save a draft before reopening.",
        ),
        el(
          "div",
          { class: "source-result-actions" },
          download,
          button("Reopen project", "folder", () => reopenSource(dialog, body)),
        ),
      );
      body.scrollTop = 0;
      download.focus({ preventScroll: true });
    } else {
      if (data.state === "saved") body.append(...sourceRestoreActions());
      body.append(
        button("Schema migration", "db", () => {
          dialog.close();
          schemaMigration();
        }),
      );
      if (trackedFields(data.design).length)
        body.append(
          el(
            "p",
            {},
            "Source changes leave the database untouched. Check existing numbers before resuming writes.",
          ),
          button("Backfill numbers", "db", () => {
            dialog.close();
            backfillDialog(lastAttempt());
          }),
        );
    }
    body.append(button("Done", null, () => dialog.close(), "primary"));
  } catch (err) {
    if (write && [422, 409].includes(err.httpStatus)) {
      clear();
      sourceError(dialog, body, err.message);
      return;
    }
    sourceButton(true);
    sourceTitle(dialog, copy ? "Copy pending" : "Source changes");
    const lookup = button("Check status", null, check, "primary");
    body.replaceChildren(
      el("p", { role: "alert" }, copy ? "Outcome unknown. Check the copy before publishing again."
        : "Outcome unknown. Check the saved source before making another change."),
      el(
        "p",
        {},
        copy ? copyLocation(id) + " Checking status will not send the changes again."
          : err.inspectBackup || err.httpStatus === 422
          ? "Inspect the project files and .kimepop/.gui-backups before reopening this project."
          : "Checking status will not send the changes again.",
      ),
      ...(copy ? [] : [lookup]),
    );
    if (copy) {
      dialog.append(el("footer", {}, lookup));
      body.scrollTop = 0;
      lookup.focus();
    }
  } finally {
    close.disabled = false;
    dialog.oncancel = null;
    if (dialog.open) (body.querySelector("button.primary") || close).focus({ preventScroll: true });
  }
}
function designChanges(before,after) {
  const rows=[];
  if(after.architecture){
    for(const change of projectModel.catalogueChanges(before.architecture,after.architecture))rows.push(el("p",{},change));
    if(JSON.stringify(before.architecture?.relations||[])!==JSON.stringify(after.architecture.relations||[]))
      rows.push(el("p",{},"Review service dependencies · "+(after.architecture.relations||[]).map(r=>r.contract||r.kind).join(", ")));
  }
  const definitions=d=>new Map(d.modules.flatMap(m=>[[m.name,m.behavior],...m.fields.map(f=>[m.name+"."+f.name,f])]));
  const a=definitions(before), b=definitions(after);
  for(const key of new Set([...a.keys(),...b.keys()])) {
    const old=a.get(key), next=b.get(key);
    if(JSON.stringify(old)===JSON.stringify(next))continue;
    const describe=f=>!f?"Absent":f.type?[
      f.type==="ref" && f.arg ? "Reference to "+f.arg : f.type,
      f.array && "Array", f.required?"Required":"Optional",settingsSummary(f.options)
    ].filter(Boolean).join(" · "):"Module rules";
    rows.push(el("p",{},key+" · "+describe(old)+" → "+describe(next)));
  }
  return rows.length?rows:["No editable field or rule changes."];
}

function reviewedFile(f) {
  // Origin, dependency and matching content are verified on the host.
  // Never infer them from file extensions or names in the current draft.
  let label = f.diff ? "Source changes" : "Review locally";
  if (f.origin === "guide") label = "Documentation refresh";
  else if (f.effect === "requested")
    label = f.origin === "definition" ? "Requested definition" : "Project file for " + f.module;
  else if (f.effect === "generated") label = "Generated for " + f.module;
  else if (f.effect === "dependency") label = "Dependency · " + (f.related || "Related modules");
  else if (f.effect === "refresh") label = "Refreshed during generation";
  const baseline = f.baseline && {
    unchanged: "Current file matches the last confirmed save.",
    revert: "This change would replace local edits with the last confirmed version.",
    diverged: "The current and proposed files both differ from the last confirmed save. Check local edits before applying.",
  }[f.baseline.state];
  const preview = f.diff || f.outline;
  const code = preview && el("pre", {
    class: "schema-diff", tabindex: 0, "aria-label": (f.outline ? "Guide outline" : "Diff") + " · " + f.path,
  }, preview);
  const copy = f.diff && button("Copy diff", "copy", async () => {
    try {
      await navigator.clipboard.writeText(f.diff);
      notify("Diff copied");
    } catch {
      code.focus();
      notify("Select the diff to copy it.");
    }
  });
  return el("li", {}, el("b", {}, f.action),
    el("details", {},
      el("summary", {},
        el("span", { class: "reviewed-file" }, f.path,
          el("small", {}, label, f.identicalPath ? " · Matching content" : null,
            baseline && f.baseline.state !== "unchanged" ? " · Check local edits" : null)),
        icon("down")),
      baseline ? el("p", {}, baseline, " Save ", el("code", {}, f.baseline.id.slice(0, 8))) : null,
      f.identicalPath ? el("p", {}, "Identical generated content " +
        (f.action === "Add" ? "removed from " : "added at ") + f.identicalPath + ".") : null,
      f.outline ? el("p", {}, "Guide outline · Verified against the installed edition.") : null,
      f.comparison === "fields" ? el("p", {}, "Only verified public field changes are shown. Review the full file locally.") : null,
      code || el("p", {}, f.comparison === "summary" ? "No verified field comparison is available for this file. Review the generated code locally." : "Preview unavailable for protected, authored, binary or large files."),
      copy));
}
// Keep a confirmed review rejection with the source revision that produced
// it. Editing a different field cannot establish that the server accepted it.
// Never write server feedback or folder sessions to browser storage.
let lastReview;
function showLastReview() {
  $("#source-review-error")?.remove();
  if (!lastReview || activeView || lastReview.owner !== workspace || lastReview.revision !== workspace.revision)
    return;
  const { task, revision, message } = lastReview;
  const actions = task === "generate" ? [] : [
    button("Review again", "refresh", () => leaveDraft(() => review(task))),
  ];
  const notice = workflowState("error", "Previous review · Source " + revision.slice(0, 12), message, actions);
  notice.id = "source-review-error";
  $("#heading").after(notice);
}
async function review(task = "generate", trigger, importFeedback, target) {
  if (pendingSource()) return recoverSource(pendingSource());
  const restoring = task === "restore-source";
  const importing = task === "import-node";
  const scoped = task === "regenerate-module";
  const spec = task === "docs" ? goDocumentation : Object.hasOwn(specificationTasks, task) ? specificationTasks[task] : null;
  const owner = workspace;
  const revision = owner?.revision;
  const parent = trigger?.closest("dialog");
  const currentSpec = () => owner && parent?.open && trigger.isConnected && !specificationProblem(owner, revision);
  const sameModule = () => target && activeView === "module" && selected === target &&
    resolveModule(new URLSearchParams(location.search).getAll("module")) === target &&
    persisted && !draftGuard?.dirty() && trigger?.isConnected;
  if (spec ? !currentSpec() : scoped ? !workspace || !sameModule() : importing ? !importFeedback || !persisted || draftGuard?.dirty() :
      restoring ? !workspace?.sourceUndo || !persisted || draftGuard?.dirty() : !validateDesign()) return;
  const body = el("div", { class: "body" }, spec
    ? workflowState("loading", "Checking saved specifications…", "Comparing the staged files with " + owner.design.name + ".")
    : importing
    ? workflowState("loading", "Reviewing Node.js modules…", "Choose a folder on this computer. Kimepop checks the declarations on a private copy.")
    : restoring
    ? workflowState("loading", "Checking the original backup…", "Comparing the last save with the current files.")
    : workflowState("loading","Checking the staged project…","Comparing generated files with saved source. No changes have been applied."));
  const dialog = modal(scoped ? "Regenerate " + target.name : restoring ? "Restore source" : "Review changes", body);
  dialog.classList.add("source-review");
  if (scoped) dialog.addEventListener("close", () => {
    if (activeView === "module" && selected?.name === target.name && !document.querySelector("dialog[open]"))
      $('#editor [data-return-key="regenerate-module"]')?.focus({ preventScroll: true });
  }, { once: true });
  if (restoring || importing || spec) dialog.addEventListener("close", () => {
    if (parent?.open) trigger.focus();
    else if (!document.querySelector("dialog[open]")) $("#top .tools .generate")?.focus();
  }, { once: true });
  try {
    const result = await request("/review", scoped ? { task, revision: owner.revision, module: target.name } :
      importing || spec ? { task, revision } : restoring
      ? { receipt: owner.sourceUndo.receipt, revision: owner.revision, task }
      : { design, revision: workspace.revision, task });
    if (!dialog.open) return;
    if (spec) {
      if (!currentSpec()) return dialog.close();
      if (!validGoReview(task, result))
        throw new Error("The specification review is incomplete. Reopen the saved Go service and review again.");
    }
    if (owner !== workspace) return;
    if (scoped) {
      if (!sameModule()) return dialog.close();
      const expected = owner.design.modules.map(m => m.name)
        .filter(name => name === target.name || name.startsWith(target.name + "/")).sort();
      if (result.regeneration?.module !== target.name ||
          JSON.stringify(result.regeneration.modules) !== JSON.stringify(expected) ||
          !Array.isArray(result.regeneration.shared) || !Array.isArray(result.files))
        throw new Error("Reopen the saved module and review its generated files again.");
    }
    if (importing && result.cancelled) {
      dialog.close();
      return importFeedback("Folder selection cancelled. No files changed.");
    }
    if (importing && (!result.importNode?.modules?.length || !result.files.length))
      throw new Error("The builder did not return a complete module review. Check the selected folder.");
    if (restoring && (result.restore?.receipt !== owner.sourceUndo.receipt ||
        result.restore.previous !== owner.sourceUndo.previous || result.files.length !== owner.sourceUndo.count))
      throw new Error("The latest source save changed. Reopen the project before restoring source.");
    if (lastReview?.owner === owner && lastReview.task === task) {
      lastReview = undefined;
      showLastReview();
    }
    const count = result.files.length;
    if (!count) {
      body.replaceChildren(workflowState("success",
        spec ? spec.empty : scoped ? target.name + " is already up to date." : task + " passed. No file changes.",
        spec ? "No files changed in " + owner.design.name + "." : "The generated files match saved source.",
        [button("Done",null,()=>dialog.close())]));
      return;
    }
    const list = el(
      "ul",
      { class: "files", tabindex: 0, "aria-label": "Reviewed files for " + design.name },
      ...result.files.map(reviewedFile),
    );
    const publish = mode => {
      if (spec) {
        if (!dialog.open) return;
        if (!currentSpec()) {
          dialog.close();
          return notify("The project or draft changed. Review the saved specifications again.");
        }
        parent.close();
      }
      if (scoped && (owner !== workspace || !sameModule())) {
        dialog.close();
        return notify("The selected module or draft changed. Review the saved module again.");
      }
      if (importing) {
        if (owner !== workspace || !persisted || draftGuard?.dirty() || !parent?.open) {
          dialog.close();
          return importFeedback("The project changed. Check unsaved edits and review again.");
        }
        parent.close();
      }
      sourceAttempt(result.id, dialog, body, mode);
    };
    const apply = button(
      spec ? spec.apply : restoring ? "Restore " + count + (count === 1 ? " file" : " files") : "Apply changes",
      restoring ? "undo" : "check",
      () => {
        if (restoring) {
          if (owner !== workspace || !persisted || draftGuard?.dirty()) {
            dialog.close();
            return notify("Check your current project and unsaved edits before restoring source.");
          }
          parent?.close();
        }
        publish("apply");
      },
      restoring ? "danger" : "primary",
    );
    const taskName = spec?.title || {
      generate: "Regenerate modules",
      "regenerate-module": "Generated files",
      doctor: "Run doctor",
      upgrade: "Upgrade framework",
      "add-iam": "Add IAM",
      "import-node": "Import Node.js modules",
      "upgrade-iam": "Upgrade IAM",
    }[task];
    dialog.classList.add("source-confirm");
    body.replaceChildren(
      el(
        "p",
        {},
        el("strong", {}, restoring ? "" : taskName + " · ", design.name + " · " + count + (count === 1 ? " file" : " files")),
        el("span", { class: "source-in-place" }, el("br"),
          restoring ? "Back up the current files, then reverse the last save. Database records stay unchanged."
            : "Existing files will be backed up. Database records stay unchanged."),
        el("br"), (importing ? "Go revision " : "Source ") + owner.revision.slice(0, 12),
        restoring ? " → " + result.restore.previous.slice(0, 12)
          : el("span", { class: "source-in-place" }, " · Recover originals from .kimepop/.gui-backups."),
      ),
      ...(spec ? [el("p", {}, spec.effect)] : []),
      ...(scoped ? [el("div", { class: "source-destination" },
        el("p", {}, el("strong", {}, "Module scope"), el("br"), result.regeneration.modules.join(", ")),
        result.regeneration.shared.length
          ? el("p", {}, "Shared files · " + result.regeneration.shared.join(", ")) : null,
        el("p", {}, "Authored files and saved declarations stay unchanged."),
      )] : []),
      ...(importing ? [el("div", { class: "source-destination" },
        el("p", {}, el("strong", {}, "From " + result.importNode.source + " · " + result.importNode.modules.length +
          (result.importNode.modules.length === 1 ? " module" : " modules")),
          el("br"), result.importNode.modules.join(", ")),
        el("p", {}, "Review permissions and migrate the Go database separately before starting the service."),
      )] : []),
      ...(result.copyAvailable
        ? [sourceDestination(result, apply, () => publish("copy"))]
        : []),
      ...(result.deadlineRemoval ? [el("p", {},
        el("strong", {}, "Remove " + result.deadlineRemoval.checks.length +
          (result.deadlineRemoval.checks.length === 1 ? " schedule" : " schedules")),
        el("br"), result.deadlineRemoval.connection + " · " + result.deadlineRemoval.database,
        el("br"), result.deadlineRemoval.checks.map(c => c.module + " v" + c.version + " · " + c.state).join(", "),
        el("br"), "Stop external workers. Applying checks this queue again and keeps its history.")] : []),
      ...(restoring || importing || scoped || spec ? [] : [el("details", {}, el("summary", {}, "Design changes", icon("down")),
        ...designChanges(workspace.design, design))]),
      el("details", { class: "source-in-place" }, el("summary", {}, "Backups and recovery", icon("down")),
        restoring ? el("p", {}, "Original files · .kimepop/.gui-backups/" + result.restore.receipt) : null,
        el("p", {}, "Current files · .kimepop/.gui-backups/" + result.id),
        result.recoverable ? el("p", {}, "After saving, review a restore in Project tools while this session, source and backup are unchanged.") : null,
        el("p", {}, "For manual recovery, compare the original paths and the list of added files in added.json.")),
      ...(spec ? [] : [restoring ? el("p", {}, "Check applied migrations separately before restarting writes.") :
      result.delta ? el("details",{},el("summary",{},"Offline operations · "+result.delta.baseline+" baseline · "+result.delta.added.length+" added · "+result.delta.removed.length+" removed",icon("down")),
        el("pre",{class:"schema-diff"},[...result.delta.added.map(x=>"+ "+x),...result.delta.removed.map(x=>"- "+x)].join("\n")||"No change to the offline plan.")) :
        el("p",{},"Offline delta unavailable. Review migrations separately.")]),
      list,
    );
    dialog.append(
      el(
        "footer",
        {},
        button("Cancel", null, () => dialog.close()),
        apply,
      ),
    );
  } catch (err) {
    if (!dialog.open) return;
    if (spec) {
      if (!currentSpec()) return dialog.close();
      sourceTitle(dialog, "Review unavailable");
      body.replaceChildren(workflowState("error", err.message,
        "No files changed. Check the saved service before reviewing again.",
        [button("Close review", null, () => dialog.close(), "primary")]));
      return;
    }
    if (owner !== workspace) return;
    if (importing) {
      dialog.close();
      return importFeedback(err.message);
    }
    if (restoring) {
      sourceTitle(dialog, "Restore unavailable");
      body.replaceChildren(workflowState("error", err.message,
        "No files were restored. Check your saved source and its original backup.",
        [button("Close review", null, () => dialog.close(), "primary")]));
      return;
    }
    if (err.httpStatus && !scoped) {
      lastReview = { owner, revision: owner.revision, task, message: err.message };
      dialog.addEventListener("close", showLastReview, { once: true });
    }
    sourceError(dialog, body, err.message);
  }
}

let workspaceName;
const projects = {
  state: () => ({ name: workspaceName || design.architecture?.project.name || design.name, session, serviceKey }),
  leave: (next) => (workspaceDirectory?.canLeave ? workspaceDirectory.canLeave(next) : leaveDraft(next)),
  home: () =>
    projects.leave(() =>
      workspaceDirectory
        ? location.assign("/?view=workspace#project=" + session)
        : openView(workspace?.deployment ? "setup" : "overview"),
    ),
  projects: () =>
    projects.leave(() => (workspaceDirectory ? location.assign("/?view=projects") : openView("projects"))),
  create: () =>
    projects.leave(() =>
      workspaceDirectory ? location.assign("/?view=new-project") : openView("new-project"),
    ),
  open: () => openHelp(),
  importDesign: () => chooseDesign("copy"),
  async combineDesigns(event) {
    const { signal } = pageController;
    const trigger = event.currentTarget;
    try {
      const { importDialog } = await import("./design-import.js");
      if (signal.aborted || document.querySelector("dialog[open]")) return;
      trigger.focus({ preventScroll: true });
      importDialog({
        signal,
        async save(next) {
          const prepared = await packDraft(next);
          if (signal.aborted) throw Error("Return to Projects and review these designs again.");
          return newDraft(next, prepared);
        },
      });
    } catch {
      if (!signal.aborted) notify("Restart the local builder to combine project designs.");
    }
  },
  saveCopy,
};
const projectSwitch = button("Switch project", "folder", () => {}, "plain");
projectSwitch.id = "project-switch";
projectSwitch.append(icon("down"));
projectSwitch.querySelector("span").id = "project-name";
function updateProjectSwitch() {
  const name = projects.state().name || "Projects";
  projectSwitch.querySelector("span").textContent = name;
  projectSwitch.title = "Switch project · " + name;
  projectSwitch.setAttribute("aria-label", projectSwitch.title);
  projectSwitch.hidden = !!workspace?.deployment;
}

const collapse = action(
  "Collapse sidebar",
  "sidebar",
  () => {
    const compact = document.body.classList.toggle("compact");
    const label = compact ? "Expand sidebar" : "Collapse sidebar";
    collapse.setAttribute("aria-expanded", !compact);
    collapse.setAttribute("aria-label", label);
    collapse.title = label;
  },
  "collapse",
);
collapse.setAttribute("aria-controls", "rail");
collapse.setAttribute("aria-expanded", true);
$("#top").append(
  action("Project navigation", "menu", showMenu, "mobile"),
  collapse,
  el("div", { class: "brand" }, icon("layers"), "Kimepop", el("span", {}, "Project builder")),
  projectSwitch,
  el("div", { class: "draft-state", role: "status" }),
  el(
    "div",
    { class: "tools" },
    session ? null : button("Open design", "folder", () => chooseDesign("replace")),
    button("Save design", "save", save),
    session
      ? button("Review changes", "arrow", () => review(), "primary generate")
      : button("Generate project", "arrow", generate, "primary generate"),
  ),
);
for (const control of document.querySelectorAll("#top .tools button"))
  control.title = control.getAttribute("aria-label");
// Earlier local hosts still support untracked generation.
let archiveJob;
if (!session && !unavailable && !store?.invalid) {
  const jobs = await import("./archive-job.js").catch(() => null);
  archiveJob = jobs?.archiveMonitor($("#top .generate"), storageKey);
}
if (!unavailable && !store?.invalid) projectSwitcher(projectSwitch, projects);
else projectSwitch.hidden = true;
$("#preview-title").prepend(icon("terminal"));
const copy = button(
  "Copy",
  "copy",
  async () => {
    try {
      await navigator.clipboard.writeText(cliText);
      notify("CLI commands copied");
    } catch {
      modal(
        "Copy commands",
        el("div", { class: "body" }, el("textarea", { readonly: "", "aria-label": "CLI commands" }, cliText)),
      );
    }
  },
  "plain",
);
copy.id = "copy";
$(".terminal header").append(copy);
$(".skip").onclick = (event) => {
  event.preventDefault();
  $("#editor").focus();
};
// A focusable control can be only partially visible inside a fixed frame.
// Wait for native Tab traversal and keep pointer and history scrolling intact.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  requestAnimationFrame(() => {
    const target = document.activeElement;
    const main = $("#editor");
    if (!main || !main.contains(target) || target === main) return;
    const area = main.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    if (box.top < area.top || box.bottom > area.bottom)
      target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  });
});
if (!session || unavailable) startup.remove();
if (unavailable) {
  $("#top").replaceChildren();
  $("#editor").replaceChildren(
    el("h1", {}, "Workspace unavailable"),
    el("p", { role: "alert" }, "Check the project link or open the saved design in its original browser."),
    button("Return to builder", "arrow", () => location.assign("/")),
  );
} else if (store?.invalid) {
  recoverDraft = recoveryPage({
    key: storageKey,
    original: store.original,
    starter,
    download,
    upload: $("#upload"),
  });
} else if (session) {
  try {
    startup.querySelector("h2 span").textContent="Opening project…";
    startup.querySelector("p").textContent="Reading local source files and checking service ownership.";
    const data = await request("/project");
    startup.remove();
    if (data.goWorkspace) {
      const { goWorkspace } = await import("./go-workspace.js");
      workspaceName = data.name;
      rememberFolder(session, workspaceName, true);
      updateProjectSwitch();
      workspaceDirectory = goWorkspace(data, { request, session });
    } else if (data.services) {
      const { serviceWorkspace } = await import("./service-workspace.js");
      workspaceName = data.architecture?.project.name || data.services[0].name;
      rememberFolder(session, workspaceName, true);
      updateProjectSwitch();
      workspaceDirectory = serviceWorkspace(data, { request, requestFor, session, guide });
    } else {
      loadProject(data);
      const attempt = lastAttempt();
      if (pendingSource()) await recoverSource(pendingSource());
      else if (attempt) backfillDialog(attempt);
      else if (sessionStorage.getItem("kimepop.fields." + session)) await schemaMigration(true);
    }
  } catch (error) {
    startup.remove();
    unavailable = true;
    document.title = "Project unavailable · Kimepop";
    $("#top").replaceChildren();
    $("#rail").hidden = true;
    $("#editor").classList.add("project-offline");
    const expired=error.httpStatus===403;
    const sourceAttemptId = pendingSource();
    const pendingKey = sourceAttemptId ? sourceKey : "kimepop.workspace-change." + session;
    const uncertain = sourceAttemptId || sessionStorage.getItem(pendingKey);
    const copy = copyPending(pendingKey, uncertain);
    if(expired && !uncertain)forgetFolder(session);
    const detail=copy
      ? "Outcome unknown. " + copyLocation(uncertain) + " Checking status will not publish again."
      : uncertain
      ? "Outcome unknown. Reconnect to this project to check the saved revision. No changes will be sent again."
      : expired ? "This project link is no longer active. Choose its folder again to reopen it."
      : error.httpStatus===422 ? error.message
      : "Couldn’t read the project. Check that the local builder is running, then reconnect.";
    $("#editor").replaceChildren(workflowState(uncertain?"unknown":"error","Project unavailable",detail,
      uncertain ? [
        ...(copy ? [button("Open project", "folder", () => openHelp())] : []),
        button("Check status", "refresh", () => location.reload(), "primary"),
      ] :
      [button("All projects","layers",()=>location.assign("/?view=projects")),
       button("Open project","folder",openHelp,expired?"primary":""),
       ...(!expired?[button("Retry connection","refresh",()=>location.reload(),"primary")]:[])],"h1"));
  }
} else render();

try {
  if (sessionStorage.getItem("kimepop.go.init.pending.1") && !document.querySelector("dialog[open]")) {
    const { recoverGoInit } = await import("./go-tools.js");
    recoverGoInit(requestFor, enterInitializedGo);
  }
} catch {
  // A pending write can also be checked from Open project.
}
