// Opt-in Node preload for the project's disposable Chromium tests only.
// No route interception, handler wrapping, retries, screenshots or form data.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { forSource } = require("./control-policies.cjs");
const root = path.resolve(__dirname, "../..");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function surface(directory = root) {
  const web = path.join(directory, "gui/web");
  const host = fs.readFileSync(path.join(directory, "gui/server.js"), "utf8");
  const names = fs.readdirSync(web).filter(f => /\.(?:m?js|css|html)$/.test(f)).sort();
  const files = new Set(names);
  const routes = new Set([...host.matchAll(/"(\/[a-z][a-z\/-]*)"/g)].map(m => m[1]));
  const actions = new Set();
  const hash = createHash("sha256");
  function add(name) {
    const source = fs.readFileSync(path.join(directory, "gui", name), "utf8");
    hash.update(name).update("\0").update(source).update("\0");
    for (const match of source.matchAll(/\b(?:action|task|operation)\s*(?::|===|!==)\s*["']([a-zA-Z][\w-]{0,50})["']/g))
      actions.add(match[1]);
    for (const group of source.matchAll(/\[([^\[\]]{1,5000})\]\.includes\((?:\w+\.)?(?:action|operation|task)\)/g))
      for (const item of group[1].matchAll(/["']([a-zA-Z][\w-]{0,50})["']/g)) actions.add(item[1]);
  }
  for (const file of names) add("web/" + file);
  const webSignature = hash.copy().digest("hex");
  const modules = fs.readdirSync(path.join(directory, "gui")).sort()
    .filter(file => /\.(?:m?js|go)$/.test(file) && !file.endsWith("_test.go"));
  for (const file of modules) add(file);
  const scope = { files, routes, actions, host: new Set(modules), webSignature, signature: hash.digest("hex") };
  scope.policy = forSource(scope);
  return scope;
}

function unchanged(signature, directory = root) {
  try {
    return surface(directory).signature === signature;
  } catch {
    return false;
  }
}

// Record only a reviewed operation for this route. Keys and values outside
// the finite catalogue, as well as large bodies, stay unclassified.
function identify(route, body, policy = surface().policy) {
  const actions = policy[route]?.actions;
  if (!actions || typeof body !== "string" || body.length > 8192) return "*";
  try {
    const data = JSON.parse(body);
    if (!data || Array.isArray(data) || typeof data !== "object") return "*";
    let name = data.action;
    if (route === "/service") {
      if (Object.keys(data).sort().join() === "name,revision") name = "open";
      else if (name === "operations" && typeof data.verb === "string") name += "." + data.verb;
      else if (!["directory", "endpoints"].includes(name)) return "*";
    }
    if (typeof name === "string" && Object.hasOwn(actions, name)) return name;
  } catch {}
  return "*";
}

// Runs before app.js. Store creation sites weakly. Never collect field values,
// key names, text, attributes containing IDs or request / response contents.
function browserEvents(binding) {
  if (top !== window || !/^(?:http:\/\/127\.0\.0\.1|https:\/\/localhost):\d+$/.test(location.origin)) return;
  function ready() {
    if (!document.querySelector('script[src="/app.js"]') || !document.getElementById("editor")) return;
    const site = new WeakMap();
    const create = document.createElement;
    const tags = new Set(["a", "button", "input", "select", "textarea", "summary", "form"]);
    document.createElement = function (...args) {
      const element = Reflect.apply(create, this, args);
      if (tags.has(element.localName)) site.set(element, new Error());
      return element;
    };
    const send = (...parts) => window[binding](...parts).catch(() => {});
    send("ready");
    const selector = "button,a,input,select,textarea,summary,form,[role=button],[role=option],[role=tab]";
    function stackFor(element) {
      const creation = site.get(element);
      if (Array.isArray(creation)) return creation;
      const stack = [...(creation?.stack || "").matchAll(/(?:http:\/\/127\.0\.0\.1|https:\/\/localhost):\d+\/([\w.-]+\.m?js:\d+:\d+)/g)]
        .map(m => m[1]);
      if (!stack.length && element.closest("#startup")) stack.push("index.html:startup");
      if (!stack.length && element.classList.contains("skip")) stack.push("index.html:skip");
      if (!stack.length && element.matches("input#upload")) stack.push("index.html:upload");
      site.set(element, stack);
      return stack;
    }
    // Examine connected nodes after a DOM change, without forcing layout.
    // The state describes DOM eligibility, not paint, visibility or focus.
    const seen = new Set();
    function mount(elements) {
      const batch = [];
      function add(el) {
        const stack = stackFor(el);
        const state = el.closest("[hidden],[inert],dialog:not([open]),input[type=hidden]") ? "hidden"
          : el.matches(":disabled") || el.closest('[aria-disabled="true"]') ? "disabled" : "enabled";
        const key = state + ":" + stack.join(",");
        if (seen.has(key)) return;
        seen.add(key);
        batch.push({ stack, state });
      }
      for (const node of elements) {
        if (node.nodeType !== 1 || !node.isConnected) continue;
        if (node.matches(selector)) add(node);
        for (const el of node.querySelectorAll(selector)) add(el);
      }
      if (batch.length) send("mounted", batch);
    }
    new MutationObserver(records => {
      const nodes = new Set();
      for (const record of records)
        if (record.type === "attributes") nodes.add(record.target);
        else for (const node of record.addedNodes) nodes.add(node);
      mount(nodes);
    }).observe(document, {
      childList: true, subtree: true,
      attributeFilter: ["disabled", "inert", "open", "hidden", "aria-disabled"],
    });
    mount([document.documentElement]);
    function observe(event) {
      if (event.type === "keydown" && !["Enter", "Escape", " "].includes(event.key)) return;
      const element = event.target.closest?.(selector);
      if (!element) return;
      send(event.type, stackFor(element), event.isTrusted, !!(element.matches(":disabled") ||
        element.closest('[inert],[aria-disabled="true"]')));
    }
    for (const type of ["click", "input", "change", "submit", "keydown"])
      document.addEventListener(type, observe, { capture: true, passive: true });
  }
  if (document.readyState === "loading") document.addEventListener("readystatechange", ready, { once: true });
  else ready();
}

// verify-gui-live.sh stages the entire set beside a private setup.json. Match
// only the reviewed browser entry points. Never open setup.json or copy its
// contents, private locations or environment values into the observation.
const liveBrowser = {
  "audit.cjs": ["tests/operations-audit.cjs"],
  "csv.cjs": [],
  "formulas.cjs": [],
  "go-doc-iam.cjs": ["tests/browser/admin-mfa.cjs", "tests/browser/admin-passkeys.cjs"],
  "go-numbers.cjs": [],
  "iam-designs.cjs": [],
  "live.cjs": [],
  "record-files.cjs": ["tests/operations-record-files.cjs"],
  "tenants.cjs": ["tests/browser/tenant-indexes.cjs", "tests/browser/tenant-deployments.cjs"],
  "workspace-iam.cjs": ["tests/browser/workspace-access-live.cjs"],
};

// The entry point may only load a separate suite. Pin those suites as well
// and conservatively flag any interception in either supported branch.
function liveInputs(base, test, staged) {
  const entry = path.basename(test);
  if (!Object.hasOwn(liveBrowser, entry) || test !== "scripts/gui-live/" + entry) return null;
  const helperDir = path.join(base, "scripts/gui-live");
  const helpers = fs.readdirSync(helperDir).filter(f => f.endsWith(".cjs")).sort();
  if (!helpers.includes(entry)) return null;
  const hash = createHash("sha256");
  let interception = false;
  for (const name of [...helpers.map(file => "scripts/gui-live/" + file), ...liveBrowser[entry]]) {
    const file = path.join(base, name);
    if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) return null;
    const bytes = fs.readFileSync(file);
    if (staged && name.startsWith("scripts/gui-live/")) {
      const copy = path.join(staged, path.basename(file)), info = fs.lstatSync(copy);
      if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
          info.size !== bytes.length || !bytes.equals(fs.readFileSync(copy))) return null;
    }
    if (name === test || name.startsWith("tests/"))
      interception ||= /\.(route|fulfill|abort)\s*\(/.test(bytes.toString());
    hash.update(name).update("\0").update(digest(bytes));
  }
  return { hash: hash.digest("hex"), interception };
}

function liveSource(file, cwd, env) {
  const parent = env.KP_CONTROL_LIVE_ROOT;
  if (!parent || parent !== env.TMPDIR || !env.KP_CONTROL_EVIDENCE ||
      env.KP_LIVE_FIXTURE !== "1" || env.R !== root || typeof file !== "string" ||
      !Object.hasOwn(liveBrowser, path.basename(file)) || file !== path.join(cwd, path.basename(file)) ||
      path.dirname(cwd) !== parent || !/^kp-gui-live\.[a-zA-Z0-9]{8}$/.test(path.basename(cwd)) ||
      typeof process.getuid !== "function") return null;
  function privateDirectory(dir) {
    const info = fs.lstatSync(dir);
    return info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077) &&
      path.isAbsolute(dir) && fs.realpathSync(dir) === dir;
  }
  const test = "scripts/gui-live/" + path.basename(file);
  function fingerprint() {
    try {
      if (![parent, cwd, env.KP_CONTROL_EVIDENCE].every(privateDirectory)) return null;
      return liveInputs(root, test, cwd)?.hash;
    } catch {
      return null;
    }
  }
  const start = fingerprint();
  return start ? { file: path.join(root, test), hash: start, unchanged: () => fingerprint() === start } : null;
}

function install(directory, file, playwright, staged) {
  const { files, routes, policy, webSignature, signature } = surface();
  if (!path.isAbsolute(directory) || !fs.lstatSync(directory).isDirectory())
    throw new Error("Choose a private absolute directory for KP_CONTROL_EVIDENCE.");
  const test = path.relative(root, file).split(path.sep).join("/");
  const result = { version: 2, signature, webSignature, test, testHash: digest(fs.readFileSync(file)), events: [], network: [],
    executed: {}, pages: 0, samples: 0, errors: [] };
  if (staged) result.liveHash = staged.hash;
  const observed = new WeakSet(), pending = new Map(), functions = new Map(), events = new Map();
  const bindings = new Map();
  const binding = "__kp_" + randomUUID().replaceAll("-", "");
  const origin = url => {
    try { const u = new URL(url); return /^(?:http:\/\/127\.0\.0\.1|https:\/\/localhost):\d+$/.test(u.origin) ? u : null; }
    catch { return null; }
  };
  function location(url) {
    const name = origin(url)?.pathname.slice(1);
    return files.has(name) ? name : null;
  }
  function capture({ page, frame }, kind, stack, trusted, disabled) {
    if (frame !== page.mainFrame() || !origin(frame.url())) return;
    if (kind === "ready") {
      observed.add(page);
      result.pages++;
      return;
    }
    if (!observed.has(page) || !Array.isArray(stack)) return;
    const filter = points => points.filter(s => typeof s === "string" && (
      /^index\.html:(skip|startup|upload)$/.test(s) ||
      (/^[\w.-]+\.m?js:\d{1,6}:\d{1,6}$/.test(s) && files.has(s.split(":")[0]))
    )).slice(0, 10);
    if (kind === "mounted") {
      for (const item of stack) {
        if (!["enabled", "disabled", "hidden"].includes(item?.state) || !Array.isArray(item.stack)) continue;
        const row = {stack: filter(item.stack), state: item.state};
        bindings.set(JSON.stringify(row), row);
      }
      return;
    }
    if (!["click", "input", "change", "submit", "keydown"].includes(kind)) return;
    const row = { kind, stack: filter(stack), trusted: trusted === true, disabled: disabled === true };
    const key = JSON.stringify(row);
    if (!events.has(key)) events.set(key, { ...row, count: 0 });
    events.get(key).count++;
  }
  function outgoing(page, request, initiator) {
    const url = origin(request.url);
    if (!observed.has(page) || !url || request.method !== "POST" || !routes.has(url.pathname) ||
        url.origin !== origin(page.url())?.origin) return;
    const action = identify(url.pathname, request.postData, policy);
    const stack = [];
    for (const frame of initiator?.stack?.callFrames || []) {
      const name = location(frame.url);
      if (name) stack.push(name + ":" + (frame.lineNumber + 1) + ":" + (frame.columnNumber + 1));
      if (stack.length === 8) break;
    }
    const row = { route: url.pathname, action, stack, status: null };
    result.network.push(row);
    return row;
  }
  async function connect(context, page) {
    try {
      const cdp = await context.newCDPSession(page);
      const requests = new Map();
      cdp.on("Network.requestWillBeSent", ({requestId, request, initiator}) => {
        const entry = outgoing(page, request, initiator);
        if (entry) requests.set(requestId, entry);
      });
      cdp.on("Network.responseReceived", ({requestId, response}) => {
        if (requests.has(requestId)) requests.get(requestId).status = response.status;
        requests.delete(requestId);
      });
      cdp.on("Network.loadingFailed", ({requestId}) => {
        if (requests.has(requestId)) requests.get(requestId).status = "interrupted";
        requests.delete(requestId);
      });
      await cdp.send("Network.enable", { maxPostDataSize: 8192 });
      return cdp;
    } catch { result.errors.push("network"); }
  }
  async function finish(page) {
    const connection = pending.get(page);
    if (!connection) return;
    pending.delete(page);
    if (!observed.has(page) || page.isClosed()) return;
    try {
      const cdp = await connection;
      // Best effort is deliberate. Precise coverage disables optimizations.
      // GC and navigation can discard counters. Absence is never a pass.
      const { result: scripts } = await cdp.send("Profiler.getBestEffortCoverage");
      result.samples++;
      for (const script of scripts) {
        const name = location(script.url);
        if (!name) continue;
        if (!functions.has(name)) functions.set(name, new Set());
        for (const fn of script.functions) {
          const range = fn.ranges[0];
          if (range?.count) functions.get(name).add(range.startOffset);
        }
      }
    } catch { result.errors.push("functions"); }
  }
  function beforeClose(object, pages) {
    const close = object.close;
    object.close = async function (...args) {
      await Promise.all(pages().map(finish));
      return close.apply(this, args);
    };
  }
  const launch = playwright.chromium.launch;
  playwright.chromium.launch = async function (...args) {
    const browser = await launch.apply(this, args);
    const create = browser.newContext;
    browser.newContext = async function (...options) {
      const context = await create.apply(this, options);
      await context.exposeBinding(binding, capture);
      await context.addInitScript(browserEvents, binding);
      context.on("page", page => {
        pending.set(page, connect(context, page));
        beforeClose(page, () => [page]);
      });
      beforeClose(context, () => context.pages());
      return context;
    };
    beforeClose(browser, () => browser.contexts().flatMap(c => c.pages()));
    return browser;
  };
  process.once("exit", code => {
    if (!result.pages && !result.errors.length) return;
    if (!unchanged(signature) || (staged && !staged.unchanged())) result.errors.push("input");
    result.events = [...events.values()];
    result.bindings = [...bindings.values()];
    for (const [name, offsets] of functions) result.executed[name] = [...offsets].sort((a,b) => a-b);
    result.workerExit = code;
    const name = randomUUID() + ".json";
    fs.writeFileSync(path.join(directory, name), JSON.stringify(result) + "\n", { mode: 0o600, flag: "wx" });
    // Receipt-aware tests can attest exact downstream outcomes separately.
    require.cache[path.join(__dirname, "control-receipt.cjs")]?.exports.save(directory, name, result);
  });
}

if (process.env.KP_CONTROL_EVIDENCE && process.argv[1]) {
  const suite = path.relative(root, process.argv[1]).split(path.sep).join("/");
  if (/^(tests|scripts\/(?:acceptance|gui-live))\/(?:[\w-]+\/)*[\w.-]+\.cjs$/.test(suite)) {
    install(process.env.KP_CONTROL_EVIDENCE, process.argv[1], require("playwright"));
  } else if (process.env.KP_CONTROL_LIVE_ROOT) {
    const staged = liveSource(process.argv[1], process.cwd(), process.env);
    if (staged) install(process.env.KP_CONTROL_EVIDENCE, staged.file, require("playwright"), staged);
  }
}
module.exports = { surface, unchanged, identify, liveSource, liveInputs };
