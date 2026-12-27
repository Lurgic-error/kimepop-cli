// A workspace session is created only when the operator selects a generated
// services.json root. Opening an individual member may check its placement
// in that manifest but never authorizes opening siblings or changing the root.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const consumerPermissions = require("../utils/consumerPermissions");
const { commit } = require("./source-files");
const project = require("./project");
const architecture = require("./workspace-architecture");

const namePattern = /^[A-Za-z][A-Za-z0-9-]{0,62}$/;
const modulePattern = /^[A-Za-z][A-Za-z0-9]{0,62}(?:\/[A-Za-z][A-Za-z0-9]{0,62})*$/;
const reserved = /^(users?|roles?|sessions?|auth|iam|admins?)(?:$|\/)/i;
const databases = ["postgres", "mysql", "mongodb", "sqlite"];
const iam = ["users", "roles", "sessions"];
function fail(message) {
  throw new UserError(message);
}
function isName(value, pattern = namePattern) {
  return typeof value === "string" && value.length <= 127 && pattern.test(value);
}
function exact(data, keys) {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    !same(Object.keys(data).sort(), keys.split(" ").sort())
  )
    fail("Check the workspace selection and try again.");
}
function distinct(values) {
  return new Set(values).size === values.length;
}
function verifyManifest(manifest) {
  exact(manifest, "services");
  const list = manifest.services;
  if (!Array.isArray(list) || !list.length) fail("Choose a workspace with at least one service.");
  for (const entry of list) {
    exact(entry, "name runtime port database owns identity");
    const { name, runtime, port, database, owns, identity } = entry;
    if (
      !isName(name) ||
      !["go", "node"].includes(runtime) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      (!databases.includes(database) && !(runtime === "go" && ["oracle", "sqlserver"].includes(database))) ||
      typeof identity !== "boolean" ||
      !Array.isArray(owns) ||
      !owns.every((m) => isName(m, modulePattern)) ||
      !distinct(owns)
    )
      fail("Check service names, runtimes, databases, ports and module ownership in services.json.");
  }
  if (!distinct(list.map((s) => s.name.toLowerCase())) || !distinct(list.map((s) => s.port)))
    fail("Choose distinct service names and local ports.");
  if (list.filter((s) => s.identity).length > 1) fail("Choose one identity owner per workspace.");
  return list;
}
function member(dir) {
  const cli = fs.existsSync(path.join(dir, "kimepop.json"))
    ? [process.env.KIMEPOP_GO || "kimepop-go"]
    : [process.execPath, require.resolve("../bin/cli")];
  return project(dir, cli);
}
function directory(root, name) {
  const target = path.join(root, name);
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory())
    fail("Every service must be a local directory without symbolic links.");
  return target;
}
function json(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + "\n");
}
function summary(entry, design) {
  const db = design.runtime === "go" ? design.database : design.nodeDatabase;
  if (design.name !== entry.name || design.runtime !== entry.runtime || db !== entry.database)
    fail("A service identity, runtime or database differs from services.json. Check the selected workspace.");
  const owned = design.modules.filter((m) => m.domain === "iam");
  const identity = iam.every((name) => owned.some((m) => m.name === name));
  if ((owned.length && !identity) || (entry.identity && !identity))
    fail("Check the identity owner and its account, role and session modules.");
  const actual = design.modules.filter((m) => m.domain !== "iam").map((m) => m.name);
  const active = new Set(actual);
  const previous = new Set(entry.owns);
  const owns = [...entry.owns.filter((m) => active.has(m)), ...actual.filter((m) => !previous.has(m))];
  return { ...entry, identity, owns };
}
function compareRevision(current, expected) {
  if (current !== expected)
    fail("A service or the manifest changed on disk. Refresh the workspace and review again.");
}
function selected(list, name) {
  const found = list.find((s) => s.name === name);
  if (!found) fail("Select a service from this workspace.");
  return found;
}
function readManifest(root) {
  const file = path.join(root, "services.json");
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > 16 << 20)
    fail("Choose a generated services.json file up to 16 MiB without links.");
  const data = fs.readFileSync(file);
  let manifest;
  try {
    manifest = JSON.parse(data);
  } catch {
    fail("Check the JSON in services.json.");
  }
  return { entries: verifyManifest(manifest), old: { data, mode: info.mode & 0o777 } };
}

module.exports = function workspace(directoryName, generate, managedServer) {
  const root = fs.realpathSync(directoryName);
  let pending;
  let undo;
  let previousGraph;
  let summaries = new Map();
  function inspect({ list = false, reuse = false } = {}) {
    if (fs.realpathSync(root) !== root) fail("Reopen the workspace from its original location.");
    const { entries, old } = readManifest(root);
    const parent = directory(root, "services");
    const hash = createHash("sha256").update(old.data);
    const sources = new Map();
    const next = new Map();
    const services = entries.map((entry) => {
      const dir = directory(parent, entry.name);
      const app = list ? null : member(dir);
      const snap = list ? project.workspaceSummary(dir, reuse && summaries.get(dir)) : app.read();
      if (list) next.set(dir, snap);
      hash.update(snap.revision);
      sources.set(entry.name, { dir, app, snap });
      return summary(entry, snap.design);
    });
    verifyManifest({ services });
    if (list) summaries = next;
    const metadata = architecture.record(root, services, hash, sources);
    const revision = hash.digest("hex");
    const enterprise = [...sources.values()].some((s) => s.snap.design.enterprise);
    return {
      parent,
      old,
      sources,
      entries,
      metadata,
      view: { services, revision, enterprise, drift: !same(entries, services),
        ...(metadata.architecture ? {architecture:metadata.architecture,architectureDrift:metadata.drift} : {}) },
    };
  }
  function read() {
    const { view, sources } = inspect({ list: true, reuse: true });
    // Ephemeral process state stays out of services.json and source hashes.
    const managed = [];
    for (const [name, { dir, snap }] of sources) {
      const status = managedServer?.(dir, snap.revision);
      if (status) managed.push({ name, ...status });
    }
    return { ...view, managed, ...(undo?.revision===view.revision?{transferUndo:undo.public}:{}) };
  }
  // A terminal comparison has no host session. Use the same checked snapshot as
  // the service list and export only service identities and module ownership.
  function inventory({ contracts = false, implementations = false } = {}) {
    const snapshot = inspect({ list: true });
    const { entries, view } = snapshot;
    const services = view.services.map(({ name, runtime, database, port, identity, owns }, index) => {
      const before = entries[index];
      const previous = new Set(before.owns);
      const current = new Set(owns);
      const changes = {
        added: owns.filter(key => !previous.has(key)),
        removed: before.owns.filter(key => !current.has(key)),
        identityChanged: before.identity !== identity,
      };
      return { name, runtime, database, port, identity, owns, changes };
    });
    return {
      version: 1,
      drift: view.drift,
      architecture: !view.architecture ? "not-saved" : view.architectureDrift ? "review-required" : "current",
      services,
      ...(contracts ? { contracts: architecture.contractInventory(snapshot) } : {}),
      ...(implementations ? { implementations: require("./implementation-map").inventory(snapshot) } : {}),
    };
  }
  function service(body) {
    exact(body, "revision name");
    const { view, sources } = inspect({ list: true });
    compareRevision(view.revision, body.revision);
    const entry = selected(view.services, body.name);
    return sources.get(entry.name).dir;
  }
  function graph(body) {
    const links = body?.implementations === true;
    exact(body, links ? "revision implementations" : "revision");
    const snapshot = inspect({list:true,reuse:true});
    compareRevision(snapshot.view.revision,body.revision);
    if (links) {
      const files = require("./implementation-map").sourceFiles(snapshot);
      compareRevision(read().revision,body.revision);
      return { revision:body.revision, files };
    }
    const prior = previousGraph?.revision===body.revision ? previousGraph.architecture : undefined;
    const graph=architecture.projectView(snapshot,prior);
    previousGraph={revision:graph.revision,architecture:graph.architecture};
    return graph;
  }
  // A member view may show siblings only while both grants still identify
  // the same selection. The response contains no member sessions or paths.
  function memberDirectory(body, authorize) {
    exact(body, "action name member");
    if (typeof body.member !== "string" || !body.member) fail("Open this service from its workspace.");
    const { view, sources } = inspect({ list: true });
    const entry = selected(view.services, body.name);
    authorize(sources.get(entry.name).dir, body.member);
    if (body.action === "role-grants") {
      if (view.drift || !entry.identity) fail("Check the IAM owner and refresh the workspace.");
      return {
        revision: view.revision,
        services: view.services.map((s) => s.name),
        catalogue(name) {
          const { dir, snap } = sources.get(selected(view.services, name).name);
          return require("./admin").catalogue(dir, snap.design, "/api/v1");
        },
      };
    }
    if (body.action === "endpoints") {
      const services = view.services.map(({ name, runtime }) => {
        const { dir, snap } = sources.get(name);
        // Only generated operation names enter the shared directory. The
        // selected child resolves its real API prefix in its own session.
        const { routes } = require("./admin").catalogue(dir, snap.design, "/api/v1");
        const resources = view.architectureDrift ? [] : view.architecture?.resources || [];
        const endpoints = require("./architecture").operationDirectory(resources, name, routes);
        return { name, runtime, revision: snap.revision, endpoints };
      });
      return { revision: view.revision, services };
    }
    return { services: view.services };
  }
  async function review(revision, input, task) {
    pending = null;
    if (task !== "workspace") fail("Select a service before editing its project.");
    const snapshot = inspect();
    const { view, sources, old, parent, entries } = snapshot;
    compareRevision(view.revision, revision);
    const services = structuredClone(view.services);
    const changes = [];
    let owner = services.find((s) => s.identity),
      next,
      reserve;
    const op = input?.operation;
    if (op === "regenerate") {
      exact(input, Object.hasOwn(input, "selectionScope") ? "operation selection selectionScope" : "operation selection");
      if (view.drift || view.architectureDrift) fail("Reconcile service ownership before generation.");
      const selectionScope = operations.selectionScope(view);
      if (Object.hasOwn(input, "selectionScope") && input.selectionScope !== selectionScope)
        fail("The workspace changed. Reload before generating a preview.");
      const members = input.selection;
      require("./workspace-operations").validateSelection(services, members);
      require("./module-transfer").requireStopped(read().managed, members);
      const result = await require("./workspace-source").regenerate(sources, members);
      const current = read();
      compareRevision(current.revision, revision);
      if (selectionScope !== operations.selectionScope(current))
        fail("A service folder changed. Reload before generating a preview.");
      const id = randomUUID();
      if (result.changes.length)
        pending = { id, revision, changes:result.changes, members, selectionScope, pages:result.pages };
      return { id, revision, selectionScope, files:result.files, regenerate:members, previous:entries, services, permissions:[] };
    }
    if (op === "move-module") {
      exact(input,"operation source target module");
      if (!isName(input.module,modulePattern)||input.module.includes("/")||reserved.test(input.module)||input.source===input.target)
        fail("Choose a top-level business module and a different service.");
      const members=[input.source,input.target];
      const source=selected(view.services,input.source),target=selected(view.services,input.target);
      const transfer=require("./module-transfer");
      transfer.requireStopped(read().managed,members);
      const result=await transfer.review(root,snapshot,source,target,input.module);
      compareRevision(read().revision,revision);
      const id=randomUUID();
      pending={id,revision,changes:result.changes,members,move:result.transfer,previous:entries};
      return {id,permissions:[],services:result.services,previous:entries,transfer:result.transfer,
        files:result.changes.map(({rel,old,next})=>({path:rel,action:!old?"Add":!next?"Remove":"Update"}))};
    }
    if(op==="rollback-module"){
      exact(input,"operation receipt");
      if(!undo||input.receipt!==undo.public.receipt||undo.revision!==revision)
        fail("Review the most recent move from its unchanged workspace and original session.");
      const transfer=require("./module-transfer");
      transfer.requireStopped(read().managed,undo.members);
      const changes=transfer.recover(root,undo);
      const id=randomUUID();
      pending={id,revision,changes,members:undo.members,restore:undo};
      return {id,permissions:[],services:undo.services,previous:entries,transfer:undo.transfer,
        files:changes.map(({rel,old,next})=>({path:rel,action:!old?"Add":!next?"Remove":"Update"}))};
    }
    if (op === "architecture") {
      exact(input, "operation architecture");
      const changes = architecture.architectureReview(root,snapshot,input.architecture);
      compareRevision(read().revision,revision);
      const id=randomUUID();
      if(changes.length)pending={id,revision,changes};
      return {id,permissions:[],services,previous:entries,files:changes.map(({rel,old,next})=>({
        path:rel,action:!old?"Add":!next?"Remove":"Update"
      }))};
    }
    if (op === "service" || op === "standalone") {
      const identity = op === "standalone";
      exact(
        input,
        identity ? "operation runtime database port" :
          "operation runtime database port name module" + (Object.hasOwn(input, "projectId") ? " projectId" : ""),
      );
      if (!identity && Object.hasOwn(input, "projectId") &&
          (!input.projectId || input.projectId !== (snapshot.metadata.architecture ||
            (previousGraph?.revision === revision && previousGraph.architecture))?.project?.id))
        fail("The project map changed. Reopen it before creating the service.");
      if (identity && (owner || view.enterprise)) fail("This workspace already has an identity provider.");
      const name = identity ? "identity" : input.name;
      if (!isName(name) || !databases.includes(input.database))
        fail("Choose a valid service name and supported database.");
      if (
        !identity &&
        (!isName(input.module, modulePattern) || input.module.includes("/") || reserved.test(input.module))
      )
        fail("Enter a top-level module name outside the IAM namespace.");
      next = {
        name,
        runtime: input.runtime,
        database: input.database,
        port: input.port,
        identity,
        owns: identity ? [] : [input.module],
      };
      services.push(next);
      verifyManifest({ services });
      if (fs.readdirSync(parent).some((s) => s.toLowerCase() === name.toLowerCase()))
        fail("This service directory already exists.");
      reserve = "services/" + name;
      if (identity) owner = next;
    } else if (op === "embedded") {
      exact(input, "operation name");
      if (owner || view.enterprise) fail("This workspace already has an identity provider.");
      owner = selected(services, input.name);
      owner.identity = true;
    } else if (op === "sync") exact(input, "operation");
    else fail("Choose a supported workspace change.");
    const modules = services.flatMap((s) => s.owns.map((n) => n.toLowerCase()));
    // Local names are scoped by the saved service and resource UUIDs. Legacy
    // manifests lack these IDs and issuer grants still use module:action.
    if (!distinct(modules)) {
      if (owner || view.enterprise)
        fail("Shared permission names would overlap. Use distinct modules before configuring IAM.");
      if (!snapshot.metadata.architecture && !input.projectId)
        fail("Create this service from Architecture to scope duplicate module names to separate services.");
    }
    if (owner && services.some((s) => s !== owner && s.owns.some((m) => reserved.test(m))))
      fail("Consumer modules must stay outside the IAM namespace.");
    const grants = new Set();
    function include(source) {
      const { permissions } = source.app.issuer(source.snap.revision);
      for (const permission of permissions) grants.add(permission);
    }
    if (owner) {
      for (const [name, source] of sources) if (name !== owner.name) include(source);
    }
    if (next) {
      const design = {
        name: next.name,
        runtime: next.runtime,
        database: next.database,
        enterprise: false,
        iam: next.identity ? "embedded" : "none",
        modules: next.owns.map((name) => ({ name, domain: "", fields: "name:string!", statuses: "" })),
      };
      await generate(design, AbortSignal.timeout(300000), next.identity ? grants : undefined, (dir) => {
        const app = member(dir),
          snap = app.read();
        if (!same(summary(next, snap.design), next))
          fail("The generated service does not match the reviewed settings.");
        if (next.identity) consumerPermissions(dir);
        else if (owner) include({ app, snap });
        // Commit membership, generated source and project identities together.
        // A workspace without a project record can still use the legacy flow.
        if (snapshot.metadata.architecture || input.projectId) {
          const current = architecture.projectView(snapshot, snapshot.metadata.architecture || previousGraph.architecture);
          if (current.drift) fail("Review the changed source in Architecture before adding a service.");
          const proposed = {
            ...snapshot,
            view: { ...view, services },
            sources: new Map(sources).set(next.name, { dir, snap }),
          };
          const graph = architecture.projectView(proposed, current.architecture);
          changes.push(...architecture.architectureReview(root, proposed, graph.architecture));
        }
        for (const [rel, file] of project.sourceFiles(dir))
          changes.push({ rel: reserve + "/" + rel, next: file });
      });
    }
    let permissions = [...grants].sort();
    if (owner && owner !== next) {
      const { app, dir, snap } = sources.get(owner.name);
      const prior = consumerPermissions(dir);
      permissions = permissions.filter((p) => !prior.includes(p));
      if (op === "embedded" || permissions.length) {
        const delta = await app.review(
          snap.revision,
          snap.design,
          op === "embedded" ? "add-iam" : "generate",
          [...prior, ...permissions].sort(),
        );
        for (const c of delta) changes.push({ ...c, rel: "services/" + owner.name + "/" + c.rel });
      }
    }
    if (next || op === "embedded" || view.drift) {
      const data = json({ services });
      if (data.length > 16 << 20) fail("The updated services.json would exceed 16 MiB.");
      changes.push({ rel: "services.json", old, next: { data, mode: old.mode } });
    }
    compareRevision(read().revision, revision);
    const id = randomUUID();
    if (changes.length) pending = { id, revision, changes, reserve };
    return {
      id,
      permissions,
      services,
      previous: entries,
      files: changes.map(({ rel, old, next }) => ({
        path: rel,
        action: !old ? "Add" : !next ? "Remove" : "Update",
      })),
    };
  }
  function apply(id, onPrepared, copyParent) {
    const unchanged = (message) => Object.assign(new UserError(message), { beforeWrite: true });
    if (!pending || pending.id !== id) throw unchanged("Review this workspace change again.");
    const { revision, changes, reserve, members, move, previous, restore, selectionScope } = pending;
    pending = null;
    const lock = path.join(root, ".kimepop-workspace.lock");
    let token;
    try {
      if (copyParent) {
        // Publishing elsewhere must not leave a stale lock on this checkout
        // if the host stops. Recheck the full revision before publication.
        if (fs.lstatSync(lock, { throwIfNoEntry: false })) throw Error();
      } else token = fs.openSync(lock, "wx", 0o600);
    } catch {
      throw unchanged("Another change holds the workspace lock. Check its status before continuing.");
    }
    try {
      try {
        const current=read();
        compareRevision(current.revision, revision);
        if (selectionScope && operations.selectionScope(current) !== selectionScope)
          fail("A service folder changed. Reload and review the generated source again.");
        if(members)require("./module-transfer").requireStopped(current.managed,members);
        if (restore && copyParent) fail("Restore a module in its original workspace.");
        if(restore)require("./module-transfer").recover(root,restore);
      } catch (error) {
        throw unchanged(
          error instanceof UserError
            ? error.message
            : "Reopen the workspace and check its source files before applying.",
        );
      }
      if (copyParent) {
        try {
          const state = inspect({ list: true });
          compareRevision(state.view.revision, revision);
          const files = new Map([["services.json", state.old]]);
          if (state.metadata.old) files.set("project.kimepop.json", state.metadata.old);
          const charge = require("./source-budget")();
          // A workspace grants only its manifests and the declared service
          // roots. Adjacent checkouts and other local files stay private.
          for (const [name, { dir, snap }] of state.sources) {
            for (const [rel, file] of project.checkedSnapshot(dir, snap.revision).files) {
              const target = "services/" + name + "/" + rel;
              charge(file.data.length, target);
              files.set(target, file);
            }
          }
          return require("./source-copy")({
            root, id, destination: copyParent, files, changes,
            check() {
              if (fs.lstatSync(lock, { throwIfNoEntry: false }))
                fail("Another change holds the workspace lock. Check its status before continuing.");
              compareRevision(inspect({ list: true }).view.revision, revision);
            },
          });
        } catch (error) {
          if (error?.publicationUnknown) throw error;
          throw unchanged(error instanceof UserError ? error.message : "Check the workspace and review the copy again.");
        }
      }
      const backup = commit(root, id, changes, reserve, onPrepared);
      undo=undefined;
      const result=read();
      if(move){
        undo=require("./module-transfer").undoRecord(id,result.revision,previous,move,changes);
        result.transferUndo=undo.public;
      }
      return { ...result, backup };
    } finally {
      if (token !== undefined) {
        fs.closeSync(token);
        fs.unlinkSync(lock);
      }
    }
  }
  // Private sign-in reviews belong to this root session. Rendering the
  // ordinary directory never opens a member's saved sign-in settings.
  let accessHandler;
  function access(body) {
    accessHandler ??= require("./workspace-access")({ root, inspect });
    return accessHandler(body);
  }
  // This accessor never crosses HTTP. Only sessions opened through the trusted
  // root can coordinate members. An operation cannot supply a filesystem path.
  // Bind each queued command to the reviewed root files. A check must not
  // rescan every service's source or open new sessions for unselected peers.
  function checkTargets({old, metadata, view, sources}) {
    if (fs.realpathSync(root) !== root || !same(old, readManifest(root).old) ||
        !same(metadata.old, architecture.record(root, view.services, createHash("sha256"), sources).old))
      fail("The workspace changed. Refresh the project before running more steps.");
    return name => {
      const {dir, snap} = sources.get(name);
      return managedServer?.(dir, snap.revision) || {status: "Stopped"};
    };
  }
  function sourcePreview(query) {
    const scope = pending?.pages?.get(query.index);
    if (
      !scope ||
      pending.id !== query.id ||
      pending.selectionScope !== query.selectionScope ||
      pending.revision !== query.revision ||
      exposed.sourceReceipts?.status(query.id)?.state !== "ready"
    )
      fail("Choose a comparison from the current source review.");
    const current = read();
    compareRevision(current.revision, pending.revision);
    if (operations.selectionScope(current) !== pending.selectionScope)
      fail("A service folder changed. Reload and review the generated source again.");
    const dir = directory(directory(root, "services"), scope.owner);
    const snapshot = project.checkedSnapshot(dir, summaries.get(dir)?.revision);
    return require("./workspace-preview").page(query, scope, pending.changes[query.index], snapshot);
  }
  const operations = require("./workspace-operations")({root, inspect, read, checkTargets, sourcePreview});
  const exposed = { isWorkspace: true, read, inventory, service, graph, memberDirectory, review, apply, access, operations };
  return exposed;
};

// Only inspect the fixed, generated layout. Do not open a sibling or trust
// a path, owner or workspace identifier supplied by a browser. A broken
// manifest must not silently turn a member into an independent IAM issuer.
module.exports.membership = function membership(root, design, expected, bindSource = false) {
  const services = path.dirname(root);
  const outside = expected ? { invalid: true } : null;
  if (path.basename(services) !== "services") return outside;
  const parent = path.dirname(services);
  try {
    if (!fs.lstatSync(path.join(parent, "services.json"), { throwIfNoEntry: false })) return outside;
    const { entries, old } = readManifest(parent);
    const entry = entries.find((s) => s.name === path.basename(root));
    if (!entry) return { invalid: true };
    const current = summary(entry, design);
    if (current.identity !== entry.identity) return { invalid: true };
    if (bindSource) {
      // The selected module must still be owned by the same saved service.
      // Retain this fingerprint in the host only, never in the public design.
      if (!same(current.owns, entry.owns)) return { invalid: true };
      return { manifest: createHash("sha256").update(old.data).digest("hex") };
    }
    return { owner: entries.find((s) => s.identity)?.name || null };
  } catch {
    return { invalid: true };
  }
};

// CLI and trusted local folder picker. Membership is explicit and limited to the canonical services/
// directory. Never derive a path from a display label or read another root.
module.exports.associate = function associate(folder, assignments, confirmation) {
  const root = fs.realpathSync(folder);
  const parent = directory(root, "services");
  const target = path.join(root, "services.json");
  const ensureNew = () => {
    for (const name of ["services.json", "project.kimepop.json", ".kimepop/state.json"])
      if (fs.lstatSync(path.join(root, name), { throwIfNoEntry:false }))
        fail("Open the existing workspace instead. Association never replaces a project or manifest.");
  };
  ensureNew();
  if (!Array.isArray(assignments) || !assignments.length)
    fail("Supply the service names and local ports to associate.");
  const fingerprint = createHash("sha256").update(root);
  const services = assignments.map(value=>{
    const match = /^([A-Za-z][A-Za-z0-9-]{0,62})=([0-9]{1,5})$/.exec(value);
    if (!match) fail("Use name=port for each selected service.");
    const [,name,port] = match;
    const snapshot = project.workspaceSummary(directory(parent,name));
    const {design} = snapshot;
    fingerprint.update(snapshot.revision);
    return summary({name,runtime:design.runtime,database:design.runtime==="go"?design.database:design.nodeDatabase,
      port:Number(port),identity:false,owns:[]},design);
  });
  verifyManifest({services});
  const bytes = json({services});
  const revision = fingerprint.update(bytes).digest("hex");
  if (confirmation !== undefined) {
    compareRevision(revision,confirmation);
    ensureNew();
    // Publish a complete file with exclusive creation, even if two operators
    // confirmed the same proposal at the same time.
    const tmp = path.join(root,".kimepop-associate-"+randomUUID());
    const fd = fs.openSync(tmp,"wx",0o600);
    try {
      fs.writeFileSync(fd,bytes);
      fs.fsyncSync(fd);
      fs.linkSync(tmp,target);
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(tmp);
    }
  }
  return {services,revision};
};
