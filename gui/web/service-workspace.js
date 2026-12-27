import {
  responsiveChoices,
  el,
  workflowState,
  sourceDestination,
  sourceCopyResult,
  copyPending,
  copyLocation,
  icon,
  action,
  button,
  input,
  label,
  panel,
  modal,
  picker,
  issuerPicker,
  isHelpShortcut,
  keyboardHelp,
} from "./ui.js";
import { databases, nodeDatabases, firstServicePort, projectModel } from "./design.mjs";

const $ = (selector) => document.querySelector(selector);
const runtimeNames = { go: "Go", node: "Node.js" };
const summary = (s) =>
  [runtimeNames[s.runtime], databases[s.database], "Suggested port " + s.port].join(" · ");
const names = (s) => [...s.owns, ...(s.identity ? ["users", "roles", "sessions"] : [])];

const tasks = { "create-service": "Create service", "setup-iam": "Set up IAM" };
const rootStep = (task) => (task === "setup-iam" ? "placement" : "basics");
const note = (text) => el("p", { class: "workspace-note" }, text);
const actions = (...items) => el("div", { class: "workspace-actions" }, ...items);
const group = (...items) => el("div", { class: "body" }, ...items);
const line = (key, value) => el("div", {}, el("dt", {}, key), el("dd", {}, value));

// A workspace has its own history. Member sessions are capabilities, so they
// only travel in the existing project fragment, never a query or draft.
function parseRoute() {
  const q = new URLSearchParams(location.search);
  const invalid = { invalid: true };
  // A folder chosen from an ordinary project enters via ?edit and may
  // carry its previous page. Do not carry over any previous selection.
  if (
    q.get("edit") === "" &&
    q.getAll("edit").length === 1 &&
    q.getAll("view").length <= 1 &&
    [...q.keys()].every((k) => k === "edit" || k === "view")
  )
    return {};
  if (q.size === 1 && ["services", "console", "overview"].includes(q.get("view"))) return {};
  if (q.has("map")) {
    const keys = ["view","map","node","edge","resource","property","projectId","catalogue","lens","deliveries"];
    if (q.get("view") !== "workspace" || !["architecture","impact"].includes(q.get("map")) ||
      [...q.keys()].some(k=>!keys.includes(k)||q.getAll(k).length!==1||!q.get(k))) return invalid;
    q.delete("view");
    return Object.fromEntries(q);
  }
  if ([...q.keys()].some((k) => !["view", "member", "task", "step"].includes(k) || q.getAll(k).length !== 1))
    return invalid;
  const task = q.get("task"),
    member = q.get("member"),
    step = q.get("step");
  if (q.has("view") && q.get("view") !== "workspace") return invalid;
  if (member !== null) return !member || task !== null || step !== null ? invalid : { member };
  if (task === null) return step === null ? {} : invalid;
  if (task === "local-sign-in" || task === "operations")
    return step === null && q.get("view") === "workspace" ? { task } : invalid;
  if (
    !Object.hasOwn(tasks, task) ||
    (step !== null && ![rootStep(task), "configuration", "review"].includes(step))
  )
    return invalid;
  return { task, step: step || rootStep(task) };
}

export function serviceWorkspace(initial, { request, requestFor, session, guide, onNavigation }) {
  let view = initial,
    route = parseRoute(),
    draft,
    staged,
    opening = false,
    unresolved = false,
    reviewing = false,
    epoch = 0;
  const editor = $("#editor"),
    main = $("#module"),
    status = $(".draft-state");
  const key = "kimepop.workspace-change." + session;
  const draftKey = "kimepop.workspace-draft." + session;
  let workspaceName = view.architecture?.project.name || view.services[0].name;
  let graph, mapController, edits = [], index = 0;
  const graphKey = () => "kimepop.map-draft." + session + "." + view.revision;
  function showMap(map, params = {}, replace = false) {
    const keys=Object.fromEntries(Object.entries(params).filter(([,value])=>value));
    visit({map,...keys},replace);
    render();
  }
  function storeMap(){
    try {
      sessionStorage.setItem(graphKey(),JSON.stringify(edits[index]));
      return true;
    } catch {
      alert(feedback,"Cannot store this draft. Free tab storage and try again.");
      return false;
    }
  }
  async function mapPage() {
    heading(route.map==="impact"?"Impact":"Architecture",button("All services",null,()=>backToList()));
    const ticket=epoch;
    mapController=new AbortController();
    const signal=mapController.signal;
    const loading=workflowState("loading","Reading service definitions…",workspaceName+" · Checking "+view.services.length+" services against services.json.");
    main.append(loading);
    try {
      const [{renderArchitecture},{validateArchitecture},snapshot]=await Promise.all([
        import("./architecture.js"), import("./project-model.mjs"),
        graph?.revision===view.revision ? graph : request("/architecture",{revision:view.revision})
      ]);
      if(ticket!==epoch)return;
      loading.remove();
      const {services,modules,architecture}=snapshot;
      if(graph!==snapshot){
        const draft=sessionStorage.getItem(graphKey());
        const restored=draft && JSON.parse(draft);
        if(restored)validateArchitecture(restored,services,modules,undefined,architecture);
        edits=[architecture];
        index=0;
        if(restored && restored.project.id===architecture.project.id && draft!==JSON.stringify(architecture)){
          edits.push(restored);index++;
        }
        graph=snapshot;
      }
      const a=edits[index];
      const dirty=JSON.stringify(a)!==JSON.stringify(architecture);
      // Use the workspace's actual member and its current revision. Never accept
      // a user-supplied origin or pass a child capability into the diagram.
      const operate=async (name,operation)=>{
        const current=()=>ticket===epoch&&!dirty&&snapshot.persisted&&!snapshot.drift;
        if(!current())throw Error("Reopen the saved workspace before inspecting activity.");
        const {session:grant}=await request("/service",{name,revision:snapshot.revision});
        const {revision}=await requestFor(grant,"/project",{});
        if(!current())throw Error("Workspace changed. Reopen the integration.");
        return requestFor(grant,"/operations",{...operation,revision});
      };
      const evidence=async (name,report=false,assessment)=>{
        function check(){
          if(ticket!==epoch||snapshot.drift||!snapshot.services.some(s=>s.name===name))
            throw Error("The source selection changed. Refresh the workspace before loading checks.");
        }
        check();
        const {session:grant}=await request("/service",{name,revision:snapshot.revision});
        check();
        const {revision,archiveScope,reportSource,routes,modules,dev}=await requestFor(grant,"/admin",{
          action:"describe",...(report?{report:true}:{})
        });
        check();
        if(report)return {reportSource,revision,routes,modules,dev};
        if(assessment){
          if(dirty||!snapshot.persisted||snapshot.drift)throw Error("Save the architecture before reviewing acceptance.");
          const result=await requestFor(grant,"/admin",{
            ...assessment,action:"studio",operation:"requirement-review",revision,archiveScope,
            workspaceRevision:snapshot.revision,parent:session,service:name,
          });
          check();
          return result;
        }
        const library=await requestFor(grant,"/admin",{action:"studio",operation:"evidence",revision,archiveScope});
        check();
        return library;
      };
      status.textContent=dirty?"Architecture draft":"Workspace open";
      notice.textContent=graph.drift?"Ownership changed in source. Review mapped fields before saving.":
        !graph.persisted?"No project record yet. Review architecture to persist identifiers.":"";
      renderArchitecture({
        root:main,a,services,modules,mode:route.map,signal:mapController.signal,route:showMap,
        createService() {
          if (dirty || snapshot.drift) {
            const prompt = modal("Review architecture first", group(note(
              "Creating a service updates the workspace. Save the pending architecture changes first so the new service keeps the correct project and module identities."
            )));
            prompt.append(el("footer", {},
              button("Cancel", null, () => prompt.close()),
              button("Review architecture", "save", () => {
                prompt.close();
                review({operation:"architecture",architecture:a});
              }, "primary")));
            return;
          }
          start("create-service", false, a.project.id);
        },
        operate:!dirty&&snapshot.persisted&&!snapshot.drift?operate:null,
        async sourceInventory() {
          const active=()=>ticket===epoch && !signal.aborted;
          if(!active())throw Error("Reopen the selected workspace.");
          const report=await request("/architecture",{revision:snapshot.revision,implementations:true});
          if(!active()||report.revision!==snapshot.revision)throw Error("Refresh the workspace to inspect this source revision.");
          return report.files;
        },
        evidence,
        assess:!dirty&&snapshot.persisted&&!snapshot.drift?(name,body)=>evidence(name,false,body):null,
        apiReference:snapshot.drift?null:name=>evidence(name,true),
        async confirmReference(){
          const current=await request("/project",{});
          if(ticket!==epoch||current.revision!==snapshot.revision)
            throw Error("The workspace changed. Reopen it before preparing a report.");
        },
        refresh:()=>render(),history:{allowed:step=>!!edits[index+step]},
        travel(step){
          if(!edits[index+step])return;
          index+=step;
          if(!storeMap()){index-=step;return}
          showMap("architecture",{projectId:a.project.id},true);
        },
        update(next,node,edge,catalogue){
          validateArchitecture(next,services,modules,undefined,a);
          const before=edits;
          edits=[...edits.slice(0,index+1),next].slice(-20);
          const last=index;
          index=edits.length-1;
          if(!storeMap()){edits=before;index=last;throw Error("Unable to store architecture edits.")}
          showMap("architecture",{projectId:a.project.id,node,edge,catalogue},true);
        },
        save:()=>review({operation:"architecture",architecture:a}),
        open:(n,moduleName,step,field,returnKey)=>
          openService(n.name,step==="service"?"overview":step,moduleName,field,undefined,returnKey),
      });
      if (history.state?.returnToCreate && route.map === "architecture") {
        editor.scrollTop = history.state.mapTop || 0;
        remembered({ returnToCreate: false });
        main.querySelector('[data-return-key="map-create-service"]')?.focus({ preventScroll: true });
      }
      const back = history.state?.mapModule;
      if (back && route.map === "architecture" && back.project === a.project.id &&
          back.node === route.node && back.resource === route.resource) {
        remembered({ mapModule: null });
        const target = Array.from(main.querySelectorAll("button[data-return-key]"))
          .find(b => b.dataset.returnKey === back.key);
        if (target) {
          editor.scrollTop = back.top;
          target.focus({ preventScroll: true });
        }
      }
    }catch(error){
      if(ticket!==epoch)return;
      notice.textContent="";
      loading.remove();
      main.querySelector(".architecture-stage")?.remove();
      const stale=[409,422].includes(error.httpStatus);
      main.append(workflowState("error","Architecture unavailable",error.httpStatus?error.message:"Could not read the service definitions. Check the builder connection.",[
        button("Back to services",null,()=>backToList()),
        stale?button("Refresh workspace","refresh",()=>location.reload(),"primary"):button("Retry map","refresh",()=>render(),"primary")
      ]));
    }
  }
  const member = (name) => view.services.find((s) => s.name === name);
  const owner = () => view.services.find((s) => s.identity);
  const eligible = () => view.services.filter((s) => Object.hasOwn(nodeDatabases, s.database));
  const independent = () => !view.services.some((s) => s.name.toLowerCase() === "identity");
  const setupAllowed = () => !owner() && !view.enterprise && (independent() || eligible().length);
  const canShare = () => !!owner() && !view.enterprise && view.services.length > 1;
  const currentHeading = () => $("#heading h1");
  const focus = (node) => {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  };
  const alert = (element, text) => {
    element.textContent = text;
    element.tabIndex = -1;
    focus(element);
  };
  document.body.classList.add("service-workspace");
  $(".terminal").hidden = true;
  const brand = $(".brand span");
  if (brand) brand.textContent = "Workspace";
  const feedback = el("p", { role: "alert", class: "workspace-error" });
  const notice = el("p", { role: "status", class: "workspace-notice" });
  const filter = input(history.state?.filter || "", {
    placeholder: "Find services",
    "aria-label": "Find services",
  });
  const clear = action("Clear search", "x", () => {
    filter.value = "";
    updateList();
    filter.focus();
  });
  const search = el("div", { class: "module-filter" }, icon("search"), filter, clear);
  const list = el("div", { class: "service-list" });
  const add = button("Create service", "plus", () => start("create-service"), "primary");
  const refresh = button("Refresh workspace", "refresh", () => location.reload());
  const sync = button("Review ownership", "workflow", () => review({ operation: "sync" }));
  const remembered = (patch) => history.replaceState({ ...history.state, ...patch }, "");
  const previous = () => history.state?.workspaceParent;
  // After a reload the wizard still carries a snapshot of its list. Only
  // traverse back to an entry created by this document. Some browsers skip
  // the prior document's list after cancelling an earlier traversal.
  let openedFromList = false;
  function visit(next, replace = false, details = {}) {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "workspace", ...next }).toString();
    const state = { ...history.state, ...details };
    if (replace) history.replaceState(state, "", url);
    else {
      // The return camera and query belong to the entry we are leaving.
      // Keep shared filters, but never consume its focus target on arrival.
      delete state.mapReturn;
      delete state.mapSearch;
      delete state.mapModule;
      delete state.integrationReturn;
      history.pushState({ ...state, workspaceParent: true }, "", url);
      openedFromList = true;
    }
    route = next;
  }
  function rememberList(action, name) {
    remembered({
      filter: filter.value,
      top: editor.scrollTop,
      workspaceAction: action,
      selectedService: name,
      step: null,
    });
  }
  function dropDraft() {
    draft = staged = undefined;
    try {
      sessionStorage.removeItem(draftKey);
    } catch {}
  }
  function canLeave(next) {
    if (document.querySelector("dialog[open]")) return;
    if (unresolved) {
      main.querySelector(".workspace-receipt button")?.focus();
      return;
    }
    if (!draft?.dirty) {
      dropDraft();
      return next();
    }
    const prompt = modal(
      "Unsaved changes",
      group(
        el(
          "p",
          {},
          "Discard " +
            (draft.task === "setup-iam"
              ? "the IAM setup"
              : "the new service" + (draft.name ? " “" + draft.name + "”" : "")) +
            " in " +
            workspaceName +
            "? Your source files will stay unchanged.",
        ),
      ),
    );
    prompt.classList.add("domain-form", "workspace-prompt");
    prompt.append(
      el(
        "footer",
        {},
        button("Keep editing", null, () => prompt.close()),
        button(
          "Discard changes",
          null,
          () => {
            prompt.close();
            dropDraft();
            next();
          },
          "danger",
        ),
      ),
    );
    prompt.querySelector("footer button").focus();
  }
  function backToList(after) {
    canLeave(() => {
      const nested = route.task === "local-sign-in" && history.state?.signInFrom;
      if (!route.map && openedFromList && previous() && (!nested || history.state?.fromDirectory)) {
        if (after) window.addEventListener("popstate", () => after(), { once: true });
        history.go(nested ? -2 : -1);
      } else {
        visit({}, true, { workspaceParent: false, step: null });
        render(true);
        after?.();
      }
    });
  }
  function find() {
    if (route.task === "operations") {
      const search = main.querySelector(".ws-ops input[type=search]");
      if (search) { focus(search); search.select(); return; }
    }
    const select = () => {
      filter.focus();
      filter.select();
    };
    if (route.task || route.member || route.invalid || route.map) backToList(select);
    else select();
  }
  function navigation(root, close = () => {}) {
    const nav = (title, icon, fn) =>
      button(title, icon, () => {
        close();
        fn();
      });
    const all = nav("All services", "layers", () => {
      if (route.task || route.member || route.invalid || route.map) backToList();
      else {
        editor.scrollTop = 0;
        currentHeading().focus({ preventScroll: true });
      }
    });
    const identity = nav("Identity & access", "encrypted", () => {
      if (route.task === "setup-iam" || (route.member && owner()?.name === route.member))
        return currentHeading().focus();
      if (!setupAllowed() && !owner()) {
        if (route.task || route.member || route.invalid || route.map) backToList(() => focus($("#workspace-identity")));
        else focus($("#workspace-identity"));
      } else {
        const replace = !!(route.member || route.task || route.invalid);
        canLeave(() => (owner() ? detail(owner(), replace) : start("setup-iam", replace)));
      }
    });
    if (route.task === "setup-iam" || route.task === "local-sign-in")
      identity.setAttribute("aria-current", "page");
    else if (!route.task && !route.invalid && !route.map) all.setAttribute("aria-current", "page");
    const operations = nav("Operations","terminal",()=>canLeave(()=>{
      if (route.task === "operations") return currentHeading().focus();
      if (!route.member && !route.task && !route.map) rememberList("operations");
      visit({task:"operations"});
      render();
    }));
    if (route.task === "operations") operations.setAttribute("aria-current","page");
    root.replaceChildren(
      el("h3", {}, "Workspace"),
      all,
      ...["Architecture","Impact"].map(title=>{
        const mode=title.toLowerCase();
        const link=nav(title,mode==="architecture"?"layers":"workflow",()=>canLeave(()=>showMap(mode)));
        if(route.map===mode)link.setAttribute("aria-current","page");
        return link;
      }),
      nav("Find service", "search", find),
      operations,
      identity,
      nav("Workspace guide", "book", explain),
      el(
        "div",
        { class: "workspace-return" },
        nav("Project builder", "cube", () => canLeave(() => location.assign("/"))),
        nav("Guide", "book", guide),
      ),
    );
    if (root.id === "rail") onNavigation?.();
  }
  function heading(title, ...buttons) {
    document.title = [title, workspaceName, "Kimepop"].join(" · ");
    $("#heading").replaceChildren(
      el(
        "div",
        {},
        el("h1", { tabindex: -1 }, title),
        el(
          "p",
          { class: "workspace-caption" },
          icon("folder"),
          workspaceName,
          el("span", {}, "/ services.json"),
        ),
      ),
      ...(buttons.length ? [actions(...buttons)] : []),
    );
  }
  function detail(s, replace = false) {
    if (!replace) rememberList("setup", s.name);
    visit({ member: s.name }, replace, { step: null, detailTop: 0 });
    render();
  }
  function accessLink() {
    if (!canShare()) return;
    const link = button("Local sign-in", "encrypted", () => {
      const origin = route.member;
      if (origin) remembered({ step: "local-sign-in", detailTop: editor.scrollTop });
      else rememberList("access");
      visit({ task: "local-sign-in" }, false, {
        signInFrom: origin,
        fromDirectory: !!(origin && openedFromList && previous()),
        signInTarget: null,
      });
      render();
    });
    link.dataset.step = "local-sign-in";
    return link;
  }
  function returnFromAccess() {
    const origin = member(history.state?.signInFrom);
    if (!origin) return backToList();
    if (openedFromList && previous()) return history.back();
    visit({ member: origin.name }, true, { workspaceParent: false });
    render(true);
  }
  async function operationsPage() {
    const ticket = epoch;
    heading("Workspace operations",button("Back to services",null,()=>backToList()));
    const current=()=>epoch===ticket;
    function sourceApply(id, copy = false) {
      if (!current() || unresolved) return;
      try {
        if (copy) {
          sessionStorage.setItem(key + ".copy", id);
          if (!copyPending(key, id)) throw Error();
        }
        sessionStorage.setItem(key,id);
        if (sessionStorage.getItem(key)!==id) throw Error();
      } catch {
        alert(feedback,"Allow this tab to save the review ID first. No source files changed.");
        return;
      }
      receipt(id,true,false,copy);
    }
    try {
      const {workspaceOperations}=await import("./workspace-operations.js");
      if(current())workspaceOperations({main,editor,session,request,view,current,openService,sourceApply,
        sourceCopy:id=>sourceApply(id,true),
        openSetup:grant=>openService(grant.name,grant.page,undefined,undefined,grant.workspaceTarget,undefined,grant),
        architecture:params=>showMap("architecture",params),
        managed:servers=>{if(current())view.managed=servers;}});
    } catch {
      if(current())alert(feedback,"Could not open workspace operations. Check the local host and reload.");
    }
  }
  async function accessPage() {
    const ticket = epoch;
    const origin = member(history.state?.signInFrom);
    heading(
      "Local sign-in",
      button(origin ? "Back to " + origin.name : "Back to services", null, returnFromAccess),
    );
    const current = () => ticket === epoch;
    try {
      const { workspaceAccess } = await import("./workspace-access.js");
      if (current()) workspaceAccess({ main, editor, session, view, request, current, openService });
    } catch {
      if (current())
        alert(feedback, "Could not open sign-in settings. Check the builder and reload this page.");
    }
  }
  function explain() {
    const dialog = modal(
      "Workspace guide",
      el(
        "div",
        { class: "body" },
        el(
          "p",
          {},
          "Open a service to manage its modules, database, server and permissions. Choose All services to return here.",
        ),
        el(
          "p",
          {},
          "Give each service its own database and credentials. Open Set up for the steps. The console assigns a local port when you start the server.",
        ),
        canShare()
          ? el(
              "p",
              {},
              "For a fresh local system, choose Local sign-in. Approve " +
                owner().name +
                " first, then each trusted service. Finish account setup in " +
                owner().name +
                " before starting the other services.",
            )
          : null,
        el(
          "p",
          {},
          "Choose Review ownership after changing modules. Assign access separately in Roles & permissions.",
        ),
      ),
      keyboardHelp(true),
    );
    dialog.classList.add("domain-form");
  }
  async function openService(name, step = "overview", moduleName, field, workspaceTarget, returnKey, setupGrant) {
    if (opening || unresolved) return;
    const ticket = epoch;
    opening = true;
    status.textContent = "Opening " + name + "…";
    feedback.textContent = "";
    if (route.member)
      remembered({ step: moduleName ? "module/" + moduleName : step, detailTop: editor.scrollTop });
    else if (route.task === "local-sign-in") remembered({ signInTarget: name, signInTop: editor.scrollTop });
    else if (route.task === "operations") remembered({ operationTarget: name });
    else if (!route.map) rememberList("open", name);
    try {
      // Local setup rechecked the selection and issued this exact member
      // session in one call. Never open a second service by name afterward.
      const { session: token } = setupGrant || await request("/service", { name, revision: view.revision });
      if (ticket !== epoch) return;
      // Return to this tab's selected workspace only. A member opened
      // directly has no workspace grant and cannot follow sibling links.
      sessionStorage.setItem("kimepop.workspace-entry." + token, session);
      if (canShare()) sessionStorage.setItem("kimepop.workspace-local." + session, "available");
      else sessionStorage.removeItem("kimepop.workspace-local." + session);
      const query = new URLSearchParams({ view: step });
      if (step === "releases" && workspaceTarget !== undefined)
        query.set("workspaceTarget", workspaceTarget);
      if (moduleName) query.set("module", moduleName);
      if(field) query.set("focusName",field);
      if (returnKey && route.map === "architecture" && route.resource && step === "module")
        remembered({ mapModule: {
          project: route.projectId, node: route.node, resource: route.resource, top: editor.scrollTop, key: returnKey,
        } });
      location.assign("/?" + query + "#project=" + token);
    } catch (error) {
      if (ticket !== epoch) return;
      status.textContent = "Workspace open";
      opening = false;
      alert(
        feedback,
        error.httpStatus ? error.message : "Connection lost. Refresh the workspace to check your selection.",
      );
    }
  }
  function serviceState(s) {
    const current = view.managed?.find((entry) => entry.name === s.name);
    const state = current?.status || "Not opened";
    const text =
      state === "Running"
        ? "Running on port " + current.port
        : state === "Reopen"
          ? "Reopen workspace"
          : state;
    return el(
      "span",
      { class: "member-state", "data-status": state },
      text,
      current?.changed ? " · Source changed" : null,
    );
  }
  function guideService(s, resume) {
    const open = button("Open " + s.name, "arrow", () => openService(s.name), "primary");
    open.dataset.step = "overview";
    heading(
      "Set up " + s.name,
      button("Back to services", null, () => backToList()),
      open,
    );
    const identity = owner();
    const intro = canShare()
      ? "For local development, choose Local sign-in before starting services. Start " +
        identity.name +
        " first once you have approved each trusted service."
      : s.identity
        ? "This service manages sign-ins, roles and sessions. Start it before connecting other services."
        : identity
          ? "Start " +
            identity.name +
            " first. Use matching issuer, audience and signing settings for this connection."
          : "Connect this service to the identity provider you use for sign-in.";
    const steps = [
      [
        "connections",
        "Database connections",
        "Test a dedicated " + databases[s.database] + " connection for " + s.name + ".",
      ],
      [
        "environment",
        "Environment",
        s.identity
          ? "Set up token signing and account rules. Keep the signing key private."
          : "Configure authentication and local settings.",
      ],
      ["migrations", "Migrations & backfills", "Initialize an empty database or review pending changes."],
      ...(s.identity
        ? [
            [
              "users",
              "Users & authentication",
              "Create the first administrator before starting a new identity service.",
            ],
          ]
        : []),
      ["server", "Server", "Start the service and check that it responds."],
      s.identity
        ? ["roles", "Roles & permissions", "Sign in and give each role only the access it needs."]
        : [
            "users",
            "Users & authentication",
            identity
              ? "Connect to " + identity.name + " and sign in."
              : "Sign in through your identity provider.",
          ],
      ["api", "API testing", "Try a request with your account."],
    ];
    const link = (id, title, icon = "arrow", style = "") => {
      const buttonLink = button(title, icon, () => openService(s.name, id), style);
      buttonLink.dataset.step = id;
      return buttonLink;
    };
    const members = names(s);
    const transfers=transferTargets(s);
    const overview = panel(
      "Service details",
      "terminal",
      link("services", "Service architecture", "layers"),
      group(
        el("div", { class: "setup-meta" }, serviceState(s), note(summary(s))),
        el(
          "div",
          { class: "member-links" },
          el("strong", {}, "Modules"),
          ...(members.length
            ? members.map((n) => {
                const target = button(n, "cube", () => openService(s.name, "module", n));
                target.setAttribute("aria-label", "Open module " + n);
                target.dataset.step = "module/" + n;
                return target;
              })
            : [note("No modules yet")]),
          link("create-module", "Add module", "plus", "plain"),
          transfers.length ? button("Move module","arrow",()=>startTransfer(s),"plain") : null,
        ),
        note(intro),
      ),
    );
    const sequence = el("ol", { class: "setup-steps" });
    for (const [i, [id, title, description]] of steps.entries()) {
      const jump = link(id, title);
      jump.setAttribute("aria-describedby", "setup-" + id);
      sequence.append(
        el(
          "li",
          {},
          el("span", { "aria-hidden": true }, i + 1),
          el("div", {}, jump, el("p", { id: "setup-" + id }, description)),
        ),
      );
    }
    const guided = link("setup", "Guided setup", "sliders");
    const journey = panel(
      "Getting started",
      "workflow",
      canShare() ? actions(accessLink(), guided) : guided,
      sequence,
    );
    main.append(overview, journey);
    if (resume && history.state.step) {
      const jump = Array.from(editor.querySelectorAll("[data-step]")).find(
        (b) => b.dataset.step === history.state.step,
      );
      editor.scrollTop = history.state.detailTop || 0;
      if (jump) focus(jump);
      else alert(feedback, "The last item is no longer available in " + s.name + ". Choose another action.");
    }
  }
  function updateList() {
    const term = filter.value.trim().toLowerCase();
    history.replaceState({ ...history.state, filter: filter.value }, "");
    clear.hidden = !term;
    const words = term.split(/\s+/);
    const results = view.services.filter((s) => {
      if (!term) return true;
      const row = [s.name, ...names(s), summary(s), s.identity ? "iam" : ""].join(" ").toLowerCase();
      return words.every((word) => row.includes(word));
    });
    list.replaceChildren(
      ...results.map((s) => {
        const setup = button("Set up", "sliders", () => detail(s), "member-setup");
        setup.setAttribute("aria-label", "Set up " + s.name);
        const open = button("Open", "arrow", () => openService(s.name), "member-open");
        open.setAttribute("aria-label", "Open " + s.name);
        open.dataset.member = s.name;
        const total = names(s).length;
        return el(
          "div",
          { class: "service-row" },
          el(
            "div",
            { class: "service-summary" },
            el("span", { class: "service-symbol" }, icon(s.identity ? "encrypted" : "terminal")),
            el(
              "div",
              { class: "member-info" },
              el("div", { class: "member-title" }, el("strong", {}, s.name), serviceState(s)),
              el("p", {}, summary(s)),
              el("span", { class: "member-modules" }, icon("cube"), total + (total === 1 ? " module" : " modules")),
            ),
          ),
          el("div", { class: "member-actions" }, setup, open),
        );
      }),
    );
    if (!results.length)
      list.append(el("p", { class: "empty", role: "status" }, "No services match this search."));
    const count = $("#member-list h2 small");
    if (count)
      count.textContent = term
        ? results.length + " of " + view.services.length
        : String(view.services.length);
  }
  filter.oninput = updateList;
  filter.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) list.querySelector(".member-open")?.click();
    if (event.key === "Escape") clear.click();
  };
  function directory(resume) {
    heading("Service workspace", add);
    filter.value = history.state?.filter || "";
    const issuer = owner();
    const local = accessLink();
    const identityAction = issuer
      ? button("Open IAM", "arrow", () => openService(issuer.name))
      : view.enterprise
        ? null
        : button("Set up IAM", "plus", () => start("setup-iam"));
    if (identityAction && !issuer) identityAction.disabled = !setupAllowed();
    const identity = panel(
      "Identity & access",
      "encrypted",
      local ? actions(local, identityAction) : identityAction,
      el(
        "div",
        { class: "identity-mode" },
        el(
          "strong",
          { class: "workspace-badge" },
          issuer
            ? issuer.name === "identity" && !issuer.owns.length
              ? "Standalone IAM"
              : "Embedded IAM"
            : "External identity",
        ),
        el(
          "p",
          {},
          issuer
            ? issuer.name +
                " manages users, roles and sessions." +
                (canShare() ? " For a fresh local setup, choose Local sign-in before starting services." : "")
            : view.enterprise
              ? "This enterprise workspace uses external identity."
              : setupAllowed()
                ? "Manage sign-ins and permissions in one service, or keep your external provider."
                : "No service is available for IAM. Check database support and the identity service name.",
        ),
      ),
    );
    identity.id = "workspace-identity";
    identity.tabIndex = -1;
    const members = panel("Services", "layers", search, list, view.services.length);
    members.id = "member-list";
    members.append(
      el(
        "footer",
        { class: "workspace-sync" },
        note(
          view.drift
            ? "Module ownership changed. Review it to update services.json."
            : "Check which service owns each module and review new permission names.",
        ),
        actions(sync, button("Source history", "timestamp", async ({currentTarget}) => {
          try {
            const {sourceHistory} = await import("./source-history.js");
            sourceHistory(currentTarget, request, workspaceName, true);
          } catch {
            alert(feedback,"Restart the builder to load source history.");
          }
        })),
      ),
    );
    if(view.transferUndo){
      const {source,target,names,receipt}=view.transferUndo;
      main.append(panel(
        "Last module move","workflow",
        button("Review rollback","undo",async()=>{
          const current=epoch;
          try{
            const {transferGuide}=await import("./module-transfer.js");
            if(current===epoch)await review({operation:"rollback-module",receipt},null,null,transferGuide);
          }catch{alert(feedback,"Restart the builder to load the rollback review.")}
        }),
        group(
          el("strong",{},source+" → "+target+" · "+names.join(", ")),
          note("You can restore the previous source in this session while both services and the backup are unchanged. Database records stay in place."),
        ),
      ));
    }
    main.append(members, identity);
    updateList();
    if (!resume) return;
    editor.scrollTop = history.state?.top || 0;
    const { workspaceAction: action, selectedService: selected } = history.state || {};
    const open = Array.from(list.querySelectorAll(".member-open")).find((b) => b.dataset.member === selected);
    const trigger =
      action === "create"
        ? add
        : action === "access"
          ? local
          : action === "iam"
            ? identityAction
            : action === "setup"
              ? open?.parentNode.querySelector(".member-setup")
              : open;
    if (trigger && !trigger.disabled) {
      trigger.focus({ preventScroll: true });
      if (!trigger.getClientRects().length) currentHeading().focus({ preventScroll: true });
    } else if (selected) {
      feedback.textContent = "The previous service is no longer in these results.";
      filter.focus();
    }
  }
  function start(task, replace = false, fromArchitecture = null) {
    if (unresolved) return;
    if (fromArchitecture) remembered({ returnToCreate: true, mapTop: editor.scrollTop });
    else if (!replace) rememberList(task === "create-service" ? "create" : "iam");
    visit({ task, step: rootStep(task) }, replace, { fromArchitecture, returnToCreate: false, creatingService: null });
    render();
  }
  function defaults(task) {
    const first = view.services[0];
    const ports = new Set(view.services.map((s) => s.port));
    let port = firstServicePort;
    while (ports.has(port)) port++;
    return {
      name: "",
      module: "",
      placement: eligible().length ? "embedded" : "standalone",
      target: eligible()[0]?.name || "",
      runtime: first.runtime,
      database: Object.hasOwn(nodeDatabases, first.database) ? first.database : "postgres",
      port: String(port),
    };
  }
  function readDraft(task) {
    const initial = defaults(task);
    const clean = { ...initial, task, dirty: false, revision: view.revision };
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey));
      if (!saved || saved.task !== task) return clean;
      if (
        typeof saved.revision !== "string" ||
        !Object.keys(initial).every((k) => typeof saved[k] === "string" && saved[k].length <= 63) ||
        !Object.hasOwn(runtimeNames, saved.runtime) ||
        !Object.hasOwn(nodeDatabases, saved.database) ||
        !["standalone", "embedded"].includes(saved.placement)
      )
        throw Error();
      const restored = Object.fromEntries(Object.keys(initial).map((k) => [k, saved[k]]));
      return { ...restored, revision: saved.revision, task, dirty: true };
    } catch {
      return { ...clean, invalid: true, dirty: true };
    }
  }
  function persist() {
    staged = undefined;
    draft.dirty = true;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      feedback.textContent =
        "This tab cannot keep your draft on reload. Allow tab storage before applying changes.";
    }
  }
  function step(next) {
    if (next !== "review") staged = undefined;
    visit({ task: route.task, step: next }, true);
    render();
  }
  function value() {
    if (route.task === "setup-iam" && draft.placement === "embedded")
      return { operation: "embedded", name: draft.target };
    const fields = { database: draft.database, runtime: draft.runtime, port: Number(draft.port) };
    return route.task === "setup-iam"
      ? { operation: "standalone", ...fields }
      : { operation: "service", ...fields, name: draft.name.trim(), module: draft.module.trim(),
        ...(history.state?.fromArchitecture ? { projectId:history.state.fromArchitecture } : {}) };
  }
  function problem() {
    const data = value();
    if (data.operation === "service") {
      if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(data.name))
        return ["name", "Start the service name with a letter. Use up to 63 letters, digits or hyphens."];
      if (view.services.some((s) => s.name.toLowerCase() === data.name.toLowerCase()))
        return ["name", "This service already exists. Choose a different name."];
      if (!/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(data.module))
        return ["module", "Start the module name with a letter. Use up to 63 letters or digits."];
      if (/^(users?|roles?|sessions?|auth|iam|admins?)$/i.test(data.module))
        return ["module", "This name is reserved for identity and access. Choose a different module name."];
      const existing = view.services.find((s) =>
        s.owns.some((m) => m.toLowerCase() === data.module.toLowerCase()),
      );
      if (existing && (owner() || view.enterprise))
        return ["module", existing.name + " already uses this permission name. Choose another module name."];
      if (existing && !view.architecture && !data.projectId)
        return ["module", existing.name + " already owns this module. Create the service from Architecture to keep both names."];
    }
    if (data.operation === "embedded") {
      if (!eligible().some((s) => s.name === data.name)) return ["target", "Choose an available service."];
      return;
    }
    if (data.operation === "standalone" && !independent())
      return [
        "placement",
        "A separate identity service needs an available service slot and the name identity.",
      ];
    if (!/^[1-9][0-9]{0,4}$/.test(draft.port) || data.port > 65535)
      return ["port", "Choose a local port from 1 to 65535."];
    const assigned = view.services.find((s) => s.port === data.port);
    if (assigned)
      return [
        "port",
        "Port " + data.port + " is already assigned to " + assigned.name + ". Choose a different port.",
      ];
  }
  function progress(index, identity) {
    const labels = [
      identity ? "Placement" : "Service & module",
      identity && draft.placement === "embedded" ? "Service" : "Configuration",
      "Review",
    ];
    return el(
      "ol",
      { class: "workspace-progress", "aria-label": "Setup progress" },
      ...labels.map((text, i) =>
        el(
          "li",
          { "aria-current": i === index ? "step" : undefined },
          el("span", { "aria-hidden": true }, i < index ? icon("check") : i + 1),
          text,
        ),
      ),
    );
  }
  function placement() {
    const mode = el("div", {
      class: "views workspace-placement",
      role: "group",
      "aria-label": "IAM placement",
    });
    const hint = note("");
    hint.setAttribute("aria-live", "polite");
    function reflect() {
      for (const child of mode.querySelectorAll(":scope > [data-mode]")) {
        const selected = child.dataset.mode === draft.placement;
        child.setAttribute("aria-pressed", String(selected));
        child.tabIndex = selected ? 0 : -1;
      }
      hint.textContent =
        draft.placement === "embedded"
          ? "Use an existing service and its database for users, roles and sessions. This is the simplest option for one application."
          : "Create a separate identity service and database. Several applications can share one sign-in.";
    }
    for (const [id, title] of [
      ["embedded", "Embedded"],
      ["standalone", "Standalone"],
    ]) {
      const option = button(title, null, () => {
        draft.placement = id;
        persist();
        reflect();
      });
      option.dataset.mode = id;
      option.disabled = id === "embedded" ? !eligible().length : !independent();
      option.onkeydown = (e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const selected =
          e.key === "Home"
            ? mode.firstChild
            : e.key === "End"
              ? mode.querySelector('[data-mode="standalone"]')
              : [...mode.querySelectorAll(":scope > [data-mode]")].find((b) => b !== option);
        if (!selected.disabled) {
          selected.click();
          selected.focus();
        }
      };
      mode.append(option);
    }
    reflect();
    return group(
      responsiveChoices(mode),
      hint,
      !independent()
        ? note("A standalone service needs a free service slot and an unused identity directory.")
        : null,
      !eligible().length ? note("No existing service uses a database supported for IAM.") : null,
    );
  }
  function wizard() {
    const { task } = route;
    const identity = task === "setup-iam";
    if (!draft || draft.task !== task) draft = readDraft(task);
    const title = tasks[task];
    heading(title);
    if (draft.invalid || draft.revision !== view.revision) {
      const old = draft;
      main.append(
        panel(
          "Check your draft",
          "refresh",
          null,
          group(
            note(
              draft.invalid
                ? "This tab could not restore the draft. Check browser storage before continuing."
                : "The workspace changed after you started. Review these settings against the new source before applying any changes.",
            ),
            draft.invalid
              ? null
              : note(
                  identity
                    ? draft.placement === "embedded"
                      ? "IAM service · " + draft.target
                      : "Standalone IAM"
                    : "Service · " + (draft.name || "—") + " / First module · " + (draft.module || "—"),
                ),
            actions(
              button("Cancel", null, () => backToList()),
              draft.invalid
                ? null
                : button(
                    "Review draft",
                    "arrow",
                    () => {
                      old.revision = view.revision;
                      if (!eligible().some((s) => s.name === old.target)) old.target = "";
                      if (!independent() && old.placement === "standalone") old.placement = "embedded";
                      if (!eligible().length) old.placement = "standalone";
                      persist();
                      step(rootStep(task));
                    },
                    "primary",
                  ),
            ),
          ),
        ),
      );
      return;
    }
    if (route.step === "review" && !staged) {
      visit({ task, step: "configuration" }, true);
      notice.textContent = "Run the review again to check the current files before applying.";
    }
    if (route.step === "configuration") {
      const error = problem();
      if ((error && ["name", "module", "placement"].includes(error[0])) || (!draft.dirty && !unresolved)) {
        visit({ task, step: rootStep(task) }, true);
        notice.textContent = "Complete the first step before continuing.";
      }
    }
    const first = route.step === rootStep(task);
    const index = first ? 0 : route.step === "review" ? 2 : 1;
    main.append(progress(index, identity));
    if (index === 2) return showReview();
    const fields = {};
    const error = el("p", { role: "alert", id: "workspace-error", tabindex: -1 });
    function clearError() {
      for (const control of Object.values(fields)) control.removeAttribute("aria-invalid");
      error.textContent = "";
    }
    function change(key, v) {
      draft[key] = v;
      clearError();
      persist();
    }
    const field = (key, name, control, help) => {
      fields[key] = control;
      control.setAttribute("aria-describedby", "workspace-" + key + "-hint workspace-error");
      return el(
        "div",
        { class: "workspace-field" },
        label(name, control),
        el("p", { class: "workspace-note", id: "workspace-" + key + "-hint" }, help),
      );
    };
    const entry = (key, attrs) =>
      input(draft[key], { ...attrs, required: "", oninput: (event) => change(key, event.target.value) });
    let contents, headingText;
    if (first && identity) {
      headingText = "Where should people sign in?";
      contents = placement();
    } else if (first) {
      headingText = "Choose names";
      contents = group(
        el(
          "div",
          { class: "workspace-fields" },
          field(
            "name",
            "Service name",
            entry("name", { placeholder: "billing" }),
            "A separate application in the services folder.",
          ),
          field(
            "module",
            "First module",
            entry("module", { placeholder: "invoice" }),
            "Start with one type of record. Add fields after creation.",
          ),
        ),
      );
    } else if (identity && draft.placement === "embedded") {
      headingText = "Choose the service that manages accounts";
      const info = note("");
      info.setAttribute("aria-live", "polite");
      const reflect = () => {
        const s = member(draft.target);
        info.textContent = s ? summary(s) : "Choose a service in this workspace.";
      };
      reflect();
      const select = picker(
        "Service",
        Object.fromEntries(eligible().map((s) => [s.name, s.name])),
        draft.target,
        (v) => {
          change("target", v);
          reflect();
        },
      );
      contents = group(
        field("target", "Service", select, "IAM adds account, role and session modules to this service."),
        info,
      );
    } else {
      headingText = identity ? "Configure the identity service" : "Configure " + draft.name.trim();
      const db = identity ? "IAM database" : "Database";
      const runtime = identity
        ? issuerPicker(draft.runtime, (v) => change("runtime", v)).querySelector("button")
        : picker("Runtime", runtimeNames, draft.runtime, (v) => change("runtime", v));
      contents = group(
        el(
          "div",
          { class: "workspace-fields" },
          field(
            "runtime",
            identity ? "IAM runtime" : "Runtime",
            runtime,
            "The language used to generate the service.",
          ),
          field(
            "database",
            db,
            picker(db, nodeDatabases, draft.database, (v) => change("database", v)),
            "Use a separate database for this service.",
          ),
          field(
            "port",
            "Local port",
            entry("port", { inputmode: "numeric", maxlength: 5 }),
            "A suggested port for local development.",
          ),
        ),
        identity
          ? note("Creates services/identity. Existing accounts stay where they are.")
          : note("The first module includes a required text field called name."),
      );
    }
    const submit = el(
      "button",
      { type: "submit", class: "primary" },
      first ? "Continue" : identity ? "Review IAM" : "Review service",
      icon("arrow"),
    );
    const form = el(
      "form",
      { class: "workspace-form", novalidate: "" },
      el(
        "section",
        {},
        el(
          "header",
          {},
          el("h2", {}, headingText),
          el("span", { class: "step-count" }, "Step " + (index + 1) + " of 3"),
        ),
        contents,
        el(
          "footer",
          {},
          button("Cancel", null, () => backToList(), "plain"),
          first ? null : button("Back", null, () => step(rootStep(task))),
          submit,
        ),
      ),
    );
    contents.append(error);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (reviewing || unresolved) return;
      clearError();
      const invalid = problem();
      if (invalid && (!first || ["name", "module", "placement"].includes(invalid[0]))) {
        const [key, text] = invalid;
        error.textContent = text;
        if (fields[key]) {
          fields[key].setAttribute("aria-invalid", "true");
          focus(fields[key]);
        } else focus(error);
        return;
      }
      persist();
      if (first) return step("configuration");
      await review(value(), form, error);
    };
    main.append(form);
  }
  function transferTargets(source) {
    if(source.identity||!source.owns.some(m=>!m.includes("/")))return [];
    return view.services.filter(target=>!target.identity&&target.name!==source.name&&
      target.runtime===source.runtime&&target.database===source.database);
  }
  async function startTransfer(source,previous){
    const before=epoch;
    try{
      const {sourceTransferDialog}=await import("./module-transfer.js");
      if(epoch!==before||reviewing||unresolved)return;
      sourceTransferDialog({source,targets:transferTargets(source),previous,review});
    }catch{alert(feedback,"Restart the builder to load service ownership tools.")}
  }
  async function review(data, form, error, transferGuide) {
    if (unresolved || reviewing) return;
    const map = data.operation === "architecture";
    const move = data.operation === "move-module";
    const sync = data.operation === "sync" || map || move || data.operation==="rollback-module";
    const ticket = epoch;
    const pending = sync && !move
      ? modal(
          map ? "Review architecture" : "Review ownership",
          el("div", { class: "body", role: "status" }, map ? "Checking ownership and the project record…" : "Reviewing module ownership and permission names…"),
        )
      : null;
    if (form) {
      form.inert = true;
      notice.textContent = "Checking the workspace and preparing the file list…";
    }
    reviewing = true;
    let plan;
    try {
      plan = await request("/review", { revision: view.revision, task: "workspace", design: data });
    } catch (e) {
      if (ticket !== epoch) return;
      const message = e.httpStatus
        ? e.message
        : "Connection lost during review. No changes were sent for application.";
      if (form) {
        form.inert = false;
        alert(error, message);
      } else if (pending.open)
        pending.querySelector(".body").replaceChildren(el("p", { role: "alert" }, message));
      return;
    } finally {
      if (ticket === epoch) {
        reviewing = false;
        notice.textContent = "";
        if (form) form.inert = false;
      }
    }
    if (ticket !== epoch || (pending && !pending.open)) return;
    if (!plan.files.length) {
      const message = "The workspace is up to date. No files need to change.";
      if (pending) pending.querySelector(".body").textContent = message;
      else alert(error, message);
      return;
    }
    if (!sync) {
      staged = { plan, data };
      step("review");
      return;
    }
    pending?.close();
    if(move)form.closest("dialog")?.close();
    showReview({ plan, data, transferGuide });
  }
  function deliveryChanges(before,after) {
    const existing = new Map(before.map(link=>[link.id,link]));
    const changed=[];
    for(const link of after){
      const old=existing.get(link.id);
      existing.delete(link.id);
      if (JSON.stringify(old)===JSON.stringify(link)) continue;
      const verb=link.enabled!==old?.enabled ? link.enabled?"Enable delivery":old?"Disable delivery":"Add disabled contract":"Update contract";
      changed.push(note(verb+" · "+link.id+" v"+link.version+" · "+link.source+"."+link.sourceModule+" → "+link.target+"."+link.targetModule+" · "+link.mappings.length+" mapped fields"));
    }
    for(const link of existing.values())changed.push(note("Remove contract · "+link.id+" · "+link.source+" → "+link.target));
    return changed.length ? [note("Regenerate delivery contracts and clients for the named services. Applying these files does not send requests or grant permissions."),...changed]:
      [note("Saves project metadata only. No calls, migrations or permission changes.")];
  }
  function relationChanges(before,after) {
    const prior=new Map(before.map(e=>[e.id,e]));
    const next=new Map(after.map(e=>[e.id,e]));
    const summary=e=>[e.kind,e.contract,e.version,e.method,e.path].filter(Boolean).join(" · ");
    return [...new Set([...prior.keys(),...next.keys()])].flatMap(id=>{
      const a=prior.get(id),b=next.get(id);
      return JSON.stringify(a)===JSON.stringify(b)?[]:[note((a?summary(a):"New")+" → "+(b?summary(b):"Removed"))];
    });
  }
  function catalogueChanges(before,after) {
    const changes=projectModel.catalogueChanges(before,after);
    return changes.length?[note(changes.length+(changes.length===1?" catalogue change":" catalogue changes")),...changes.map(text=>note(text))]:[];
  }
  function showReview({ plan, data, transferGuide } = staged) {
    const map = data.operation === "architecture";
    const restore=data.operation==="rollback-module";
    const move=data.operation==="move-module"||restore;
    const sync = data.operation === "sync" || map || move;
    const name = data.operation === "standalone" ? "identity" : data.name;
    const title = move ? (restore?"Restore ":"Move ")+plan.transfer.names.length+" module"+(plan.transfer.names.length===1?"":"s") :
      map ? "Save architecture" : sync
      ? "Update workspace"
      : data.operation === "embedded"
        ? "Add IAM to " + name
        : "Create " + name;
    // The on-screen services already reflect the source tree. Compare with
    // the saved manifest, including owners that disappeared from the source.
    const changed = plan.services.flatMap((service) => {
      const previous = plan.previous.find((old) => old.name === service.name);
      const after = names(service);
      const before = previous && names(previous);
      if (
        before &&
        JSON.stringify(before) === JSON.stringify(after) &&
        service.identity === previous.identity
      )
        return [];
      return [
        el(
          "section",
          { class: "ownership-change" },
          el("strong", {}, service.name),
          el("p", {}, summary(service)),
          el(
            "dl",
            {},
            el(
              "div",
              {},
              el("dt", {}, "Before"),
              el("dd", {}, before ? before.join(", ") || "No modules" : "New service"),
            ),
            el("div", {}, el("dt", {}, "After"), el("dd", {}, after.join(", ") || "No modules")),
          ),
        ),
      ];
    });
    const files = el(
      "ul",
      { class: "files", tabindex: 0, "aria-label": "Reviewed files" },
      ...plan.files.map((file) => el("li", {}, el("b", {}, file.action), file.path)),
    );
    const body = el(
      "div",
      { class: "body" },
      el(
        "strong",
        {},
        title + " · " + plan.files.length + " " + (plan.files.length === 1 ? "file" : "files"),
      ),
      ...(move ? [transferGuide(plan.transfer)] : map ? [...deliveryChanges(view.architecture?.integrations||[],data.architecture.integrations),
        ...relationChanges(view.architecture?.relations||[],data.architecture.relations||[]),
        ...catalogueChanges(view.architecture,data.architecture)] : changed),
      el("p", { class: "source-in-place" }, "Replaced files will be backed up. No records or accounts will be transferred."),
      plan.permissions.length
        ? el(
            "details",
            {},
            el("summary", {}, plan.permissions.length + " added permission names", icon("down")),
            el(
              "p",
              {},
              "Existing role assignments stay unchanged. Review broad permissions before deploying.",
            ),
            el("ul", {}, ...plan.permissions.map((p) => el("li", {}, p))),
          )
        : null,
      move ? el("details",{class:"wf-details"},el("summary",{},"Reviewed files ("+plan.files.length+")",icon("down")),files) : files,
    );
    const change = plan.services.find((s) => s.name === name);
    if (!sync && change) {
      const details = el(
        "dl",
        { class: "workspace-values" },
        line("Service", name),
        ...(data.operation === "service"
          ? [line("First module", data.module)]
          : [line("IAM placement", data.operation === "standalone" ? "Standalone" : "Embedded")]),
        line("Runtime", runtimeNames[change.runtime]),
        line("Database", databases[change.database]),
        line("Local port", change.port),
      );
      body.prepend(details);
      files.replaceWith(
        el(
          "details",
          {},
          el("summary", {}, "Reviewed files (" + plan.files.length + ")", icon("down")),
          files.cloneNode(true),
        ),
      );
    }
    const dialog = sync ? modal("Review workspace changes", body) : null;
    const panel =
      dialog ||
      el(
        "section",
        {},
        el(
          "header",
          {},
          el("h2", {}, "Review workspace changes"),
          el("span", { class: "step-count" }, "Step 3 of 3"),
        ),
        body,
      );
    panel.classList.add("workspace-review");
    if (dialog) dialog.classList.add("source-review", "source-confirm");
    if(move)dialog.classList.add("domain-form","domain-drawer");
    const back = button(move && !restore ? "Back" : sync ? "Cancel" : "Back to settings", null, () =>
      move && !restore ? (dialog.close(),startTransfer(member(data.source),data)) :
      dialog ? dialog.close() : step("configuration"),
    );
    function start(copy) {
      if (unresolved || (!sync && staged?.plan !== plan)) return;
      try {
        if (!copy && data.operation === "service" && data.projectId) remembered({ creatingService: data.name });
        if (copy) sessionStorage.setItem(key + ".copy", plan.id);
        sessionStorage.setItem(key, plan.id);
      } catch {
        const error = el("p", { role: "alert" });
        body.prepend(error);
        alert(error, "Allow tab storage so this change can be recovered before applying.");
        return;
      }
      dialog?.close();
      receipt(plan.id, true, false, copy);
    }
    const commit = button(title, "check", () => start(false), "primary");
    if (plan.copyAvailable)
      body.querySelector(".source-in-place").before(sourceDestination(plan, commit, () => start(true), true));
    panel.append(el("footer", {}, back, commit));
    if (!dialog) main.append(panel);
  }
  function receipt(id, start = false, lookup = false, copy = copyPending(key, id)) {
    unresolved = true;
    const body = group();
    // On short screens the receipt scrolls independently of its actions.
    body.tabIndex = 0;
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", copy ? "Source copy details" : "Workspace change details");
    const dialog = modal(copy ? "Source copy" : "Workspace change", body);
    dialog.classList.add("domain-form", "workspace-prompt");
    if (copy) dialog.classList.add("source-review", "source-confirm", "source-copy-receipt");
    const close = dialog.querySelector("header button");
    const footer = el("footer");
    dialog.append(footer);
    function finish(saved) {
      unresolved = false;
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(key + ".copy");
      if (saved) {
        if(route.map) sessionStorage.removeItem(graphKey());
        view = saved;
        graph = undefined;
        workspaceName=view.architecture?.project.name || view.services[0].name;
        dropDraft();
        const creation = route.task === "create-service" && history.state?.fromArchitecture;
        const created = creation && saved.architecture?.project.id === creation &&
          saved.architecture.services.find(s => s.name === history.state.creatingService);
        if (created)
          visit({ map: "architecture", projectId: creation, node: created.id }, true,
            { fromArchitecture: null, creatingService: null, createdNode: created.id, step: null, graph: null });
        else if(!route.map && route.task !== "operations") visit({}, true, { workspaceParent: false, step: null });
      } else if (route.task && route.task !== "operations") {
        staged = undefined;
        visit({ task: route.task, step: rootStep(route.task) }, true);
      }
      render();
      close.hidden = false;
      dialog.oncancel = null;
      const done = button("Done", null, () => dialog.close(), "primary");
      footer.replaceChildren(done);
      body.scrollTop = 0;
      done.focus();
    }
    function check(text, ready) {
      body.replaceChildren(workflowState("unknown",copy ? "Source copy pending" : "Workspace change pending",
        text + (copy ? " " + copyLocation(id) : "") +
        " Checking status does not resend the change."));
      const lookupButton = button("Check status", "search", () => send("/apply/status"), "primary");
      footer.replaceChildren(
        button("Hide", null, () => dialog.close()),
        ...(ready ? [button("Cancel pending change", null, () => send("/apply/cancel"))] : []),
        lookupButton,
      );
      close.hidden = false;
      dialog.oncancel = null;
      body.scrollTop = 0;
      lookupButton.focus();
    }
    dialog.addEventListener(
      "close",
      () => {
        if (unresolved) {
          render();
          focus(main.querySelector(".workspace-receipt button"));
        } else if (document.activeElement === document.body) currentHeading().focus({ preventScroll: true });
      },
      { once: true },
    );
    async function send(url) {
      close.hidden = true;
      dialog.oncancel = (e) => e.preventDefault();
      const progress=url === "/apply/copy"
        ? workflowState("loading","Publishing a source copy…","Choose a private folder on this computer and keep the workspace open.")
        : workflowState("loading",url==="/apply"?"Applying reviewed files…":url==="/apply/cancel"?"Cancelling the pending change…":"Checking the saved receipt…",
        url==="/apply"?"Keep the workspace open while the builder checks the revision and writes your files.":"Checking this attempt without applying the files again.");
      progress.tabIndex=-1;
      body.replaceChildren(progress);
      footer.replaceChildren();
      body.firstChild.focus();
      try {
        const result = await request(url, { id });
        if (["saved", "newer"].includes(result.state)) {
          body.replaceChildren(
            workflowState("success",result.state === "saved"
                ? "Workspace updated."
                : "This change was saved. The workspace has changed again since then.", "Source backup"),
            el("code", {}, result.backup),
          );
          finish(result);
        } else if (result.state === "copied") {
          dialog.setAttribute("aria-label", "Source copy ready");
          dialog.querySelector("header h2").textContent = "Source copy ready";
          body.replaceChildren(sourceCopyResult(result));
          finish();
        } else if (result.state === "rejected") {
          body.replaceChildren(el("p", { role: "alert" }, result.message));
          finish();
        } else if (result.state === "running") check(copy ? "Choose the folder or wait for the copy to finish." : "The host is applying the reviewed change.");
        else if (result.state === "ready")
          check("The write has not started. Cancel it to prevent a delayed request.", true);
        else check("Outcome unknown. Inspect the source and its backup before continuing.");
      } catch (e) {
        if ((url === "/apply" || url === "/apply/copy") && e.httpStatus === 422) {
          body.replaceChildren(el("p", { role: "alert" }, e.message));
          finish();
        } else check("Outcome unknown. Check the saved receipt before continuing.");
      }
    }
    if (start) send(copy ? "/apply/copy" : "/apply");
    else if (lookup) send("/apply/status");
    else check("Outcome unknown. Check the saved receipt before continuing.");
  }
  function render(resume = false) {
    mapController?.abort();
    epoch++;
    opening = reviewing = false;
    editor.scrollTop = 0;
    feedback.textContent = "";
    notice.textContent = "";
    main.replaceChildren(feedback, notice);
    const tools = $("#top .tools");
    tools.replaceChildren();
    status.replaceChildren(icon("check"), "Workspace open");
    if (unresolved) {
      heading("Workspace change");
      const id = sessionStorage.getItem(key);
      main.append(
        el(
          "div",
          { class: "workspace-receipt" },
          el(
            "p",
            { role: "status" },
            "A workspace change needs verification. Check its status before editing.",
          ),
          button("Check status", "search", () => receipt(id, false, true), "primary"),
        ),
      );
    } else if (
      route.invalid ||
      (route.member && !member(route.member)) ||
      (route.task === "local-sign-in" && !canShare()) ||
      (route.task === "setup-iam" && !setupAllowed())
    ) {
      heading("Workspace selection unavailable");
      main.append(
        el(
          "p",
          { role: "alert" },
          "This link does not match an available service or action in " + workspaceName + ".",
        ),
        actions(button("Back to services", null, () => backToList())),
      );
    } else if(route.map) {
      mapPage();
    } else if (route.task === "operations") {
      operationsPage();
    } else if (route.task === "local-sign-in") {
      accessPage();
    } else if (route.task) {
      status.replaceChildren(icon("pen"), "Draft");
      wizard();
    } else if (route.member) guideService(member(route.member), resume);
    else {
      tools.append(refresh);
      directory(resume);
    }
    navigation($("#rail"));
    if (!resume) currentHeading().focus({ preventScroll: true });
  }
  // Let the active control handle Escape before it can leave the workspace
  // map. Search results, layout tools and full screen each own a local exit.
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector("dialog[open],.options,:popover-open") ||
        unresolved
      )
        return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        find();
      } else if (isHelpShortcut(event)) {
        event.preventDefault();
        explain();
      } else if (event.key === "Escape" && (route.task || route.member || route.invalid || route.map)) {
        event.preventDefault();
        if (route.task === "local-sign-in") returnFromAccess();
        else backToList();
      }
    },
  );
  window.addEventListener("beforeunload", (e) => {
    if (!draft?.dirty || unresolved) return;
    e.preventDefault();
    e.returnValue = "";
  });
  // Wizard steps replace the current entry. Leaving the task returns to the
  // exact list entry. On engines without cancellable traversal, restore that
  // entry before asking about a draft.
  let restore;
  window.navigation?.addEventListener("navigate", (e) => {
    if (e.navigationType !== "traverse" || !e.destination.sameDocument || !e.cancelable) return;
    if (document.querySelector("dialog[open]") || unresolved) return e.preventDefault();
    if (!draft?.dirty) return;
    e.preventDefault();
    canLeave(() => window.navigation.traverseTo(e.destination.key));
  });
  window.addEventListener("popstate", () => {
    if (restore) {
      const run = restore;
      restore = null;
      run();
      return;
    }
    if (unresolved || document.querySelector("dialog[open]") || draft?.dirty) {
      const delta = previous() ? 1 : -1;
      restore = () => {
        if (!unresolved && !document.querySelector("dialog[open]")) canLeave(() => history.go(delta));
      };
      history.go(-delta);
      return;
    }
    route = parseRoute();
    draft = staged = undefined;
    render(true);
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  if (!route.invalid) visit(route, true);
  let pending;
  try {
    pending = sessionStorage.getItem(key);
  } catch {}
  unresolved = !!pending;
  render(true);
  if (pending) receipt(pending);
  return { navigation, canLeave, find, explain };
}
