// Static GUI inventory + passive Chromium observation reconciliation.
// Run in a trusted Kimepop checkout with the GUI test dependencies. This code
// reads the source copy as text. It never imports code from the inspected tree.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { discover, delegates } = require("./control-sites.cjs");
const { surface, liveInputs } = require("./observe-controls.cjs");

const levels = ["unverified", "gesture", "handler", "request"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const unique = items => [...new Set(items)].sort();
function counts(items, key) {
  const totals = new Map();
  for (const item of items) {
    const group = String(key(item));
    totals.set(group, (totals.get(group) ?? 0) + 1);
  }
  return Object.fromEntries(totals);
}

function inspect(root) {
  const scope = surface(root);
  const files = new Map(), sites = [], listeners = [];
  const read = file => fs.readFileSync(path.join(root, "gui/web", file), "utf8");
  for (const route of scope.routes) {
    const rule = scope.policy[route];
    if (!rule) throw new Error("Unreviewed route " + route);
    rule.tests = rule.tests.filter(test => fs.existsSync(path.join(root, test)));
  }
  for (const file of scope.files) {
    if (!/\.(?:m?js|html)$/.test(file)) continue;
    const source = read(file);
    const data = discover(file, source);
    sites.push(...data.sites);
    listeners.push(...data.listeners);
    const offsets = [0];
    for (const newline of source.matchAll(/\n/g)) offsets.push(newline.index + 1);
    files.set(file, { offsets, functions: data.functions, size: source.length });
  }
  delegates(sites, listeners, read);
  if (unique(sites.map(s => s.id)).length !== sites.length) throw new Error("Review duplicate control sites.");
  return { ...scope, root: fs.realpathSync(root), scripts: files, sites, listeners };
}

// Script positions come only from the pinned editor. Dynamic frames never
// become labels or test names. Verify input before deriving any output rows.
function validate(index, sample) {
  function requireMatch(condition) {
    if (!condition) throw new Error("Unrecognized or stale control observation.");
  }
  const { signature, webSignature, test, testHash, version, workerExit, errors, events, network, executed } = sample;
  requireMatch([1, 2].includes(version) && signature === index.signature && webSignature === index.webSignature);
  requireMatch(typeof test === "string" && /^(?:tests|scripts\/(?:acceptance|gui-live))\/(?:[\w-]+\/)*[\w.-]+\.cjs$/.test(test));
  const file = path.join(index.root, test);
  requireMatch(fs.realpathSync(file) === file && fs.lstatSync(file).isFile());
  const code = fs.readFileSync(file);
  requireMatch(sha(code) === testHash && Number.isInteger(workerExit) && Array.isArray(errors));
  let live;
  if (Object.hasOwn(sample, "liveHash")) {
    live = liveInputs(index.root, test);
    requireMatch(version === 2 && live && live.hash === sample.liveHash);
  }
  requireMatch(errors.every(item => ["network", "functions", "input"].includes(item)));
  for (const key of ["pages","samples"]) requireMatch(Number.isSafeInteger(sample[key]) && sample[key] >= 0);
  const stack = entries => {
    requireMatch(Array.isArray(entries) && entries.length <= 10);
    for (const site of entries) {
      if (site === "index.html:skip" || site === "index.html:startup" || site === "index.html:upload") continue;
      const match = typeof site === "string" && /^([\w.-]+\.m?js):([1-9]\d{0,5}):([1-9]\d{0,5})$/.exec(site);
      requireMatch(match && index.scripts.has(match[1]));
      const source = index.scripts.get(match[1]);
      const start = source.offsets[Number(match[2]) - 1];
      requireMatch(start + Number(match[3]) - 1 < (source.offsets[Number(match[2])] ?? source.size));
    }
  };
  if (version === 1) requireMatch(!Object.hasOwn(sample, "bindings"));
  else {
    requireMatch(Array.isArray(sample.bindings));
    for (const binding of sample.bindings) {
      stack(binding.stack);
      requireMatch(["enabled", "disabled", "hidden"].includes(binding.state));
    }
  }
  for (const ev of events) {
    stack(ev.stack);
    requireMatch(["click", "input", "change", "keydown", "submit"].includes(ev.kind));
    requireMatch(typeof ev.trusted === "boolean" && typeof ev.disabled === "boolean");
    requireMatch(Number.isSafeInteger(ev.count) && ev.count > 0);
  }
  for (const event of network) {
    stack(event.stack);
    requireMatch(index.routes.has(event.route) && typeof event.action === "string" &&
      (event.action === "*" || (version === 1 ? index.actions.has(event.action)
        : Object.hasOwn(index.policy[event.route].actions, event.action))));
    requireMatch(event.status === null || event.status === "interrupted" ||
      (Number.isInteger(event.status) && event.status >= 100 && event.status <= 599));
  }
  for (const [file, offsets] of Object.entries(executed))
    requireMatch(index.scripts.has(file) && Array.isArray(offsets) &&
      offsets.every(n => Number.isSafeInteger(n) && n >= 0 && n <= index.scripts.get(file).size));
  return { interception: live?.interception || /\.(route|fulfill|abort)\s*\(/.test(code.toString()) };
}

// The innermost function owns a request frame. Do not credit a containing
// renderer, another handler, a different test worker or a constructed element.
function initiator(index, point) {
  const [file, line, column] = point.split(":");
  const source = index.scripts.get(file);
  const off = source?.offsets[line - 1] + Number(column) - 1;
  let owner;
  for (const fn of source.functions)
    if (fn.start <= off && off < fn.end && (!owner || fn.start > owner.start)) owner = fn;
  return owner && file + ":" + owner.start;
}

function reconcile(index, samples) {
  const sites = index.sites.map(s => ({ ...s, level: levels[0], tests: [], requests: [], gestures: [], accepted: false }));
  const bindings = new Map();
  const enabled = new Set(), activated = new Set();
  const {policy} = index;
  const listeners = index.listeners.map(row => ({ ...row, tests: [] }));
  const named = new Map(sites.map(s => [s.id, s]));
  const workers = [], operations = new Map(), refs = new Map();
  const operation = (route, action) => {
    const key = route + " " + action;
    const p = policy[route];
    const mode = p.actions[action] || (p.mode === "multi" ? "review" : p.mode);
    if (!operations.has(key)) operations.set(key, { route, action, mode, status: [], tests: [], frames: [], direct: [] });
    return operations.get(key);
  };
  for (const route of index.routes) {
    const p = policy[route];
    if (p.mode === "multi") {
      for (const action of Object.keys(p.actions)) operation(route, action);
    } else operation(route, "*");
  }
  // Keep the denominator from the policy. An unclassified request can add
  // a diagnostic row below, but never a new operation or an editor success.
  const outcomes = new Map([...operations.values()].map(entry => [
    entry, { success: 0, editor: 0, error: 0, uncertain: 0 },
  ]));
  let unclassifiedRequests = 0;
  for (const sample of samples) {
    const { interception } = validate(index, sample);
    const { test, pages, samples: captures, workerExit, network, events, executed, errors, testHash } = sample;
    const included = !workerExit && !errors.length;
    const worker = { test, testHash, liveHash: sample.liveHash, pages, captures, workerExit, errors, included, interception,
      version: sample.version, mounts: sample.bindings?.length, unmatchedMounts: 0,
      inputs: events.length, requests: network.length, unattributed: 0 };
    workers.push(worker);
    if (!included) continue;
    const available = new Set();
    const match = event => event.stack.map(p => named.get(p)).find(site => site?.primary);
    for (const event of sample.bindings || []) {
      const target = match(event);
      if (!target) { worker.unmatchedMounts++; continue; }
      if (!bindings.has(target.id)) bindings.set(target.id, new Map());
      const conditions = bindings.get(target.id);
      if (!conditions.has(event.state)) conditions.set(event.state, new Set());
      conditions.get(event.state).add(test);
      if (event.state === "enabled") {
        enabled.add(target.id);
        available.add(target.id);
      }
    }
    const byFunction = new Map();
    for (const request of network) {
      const entry = operation(request.route, request.action);
      entry.tests.push(test);
      entry.status.push(request.status ?? "unknown");
      if (request.stack.length) entry.frames.push(test);
      const outcome = outcomes.get(entry);
      if (!outcome) unclassifiedRequests++;
      else if (request.status === null || request.status === "interrupted") outcome.uncertain++;
      else if (request.status >= 400) outcome.error++;
      else if (request.status >= 200 && request.status < 300) {
        outcome.success++;
        // Do not borrow a frame from a separate failed request.
        if (request.stack.length) outcome.editor++;
      }
      for (const frame of request.stack) {
        if (!refs.has(frame)) refs.set(frame, initiator(index, frame));
        const key = refs.get(frame);
        if (key) {
          if (!byFunction.has(key)) byFunction.set(key, new Set());
          byFunction.get(key).add(request);
        }
      }
    }
    const ran = (file, offset) => executed[file]?.includes(offset);
    for (const item of listeners)
      if (ran(item.id.split(":")[0], item.start)) item.tests.push(test);
    for (const event of events) {
      if (event.disabled || !event.trusted) continue;
      const target = match(event);
      if (!target) { worker.unattributed += event.count; continue; }
      if (available.has(target.id)) activated.add(target.id);
      target.gestures.push(event.kind);
      target.tests.push(test);
      let score = 1;
      const file = target.id.split(":")[0];
      for (const { start } of target.functions) {
        if (!ran(file, start)) continue;
        score = Math.max(score, 2);
        for (const request of byFunction.get(file + ":" + start) || []) {
          score = 3;
          operation(request.route, request.action).direct.push(target.id);
          target.requests.push([request.route, request.action, request.status ?? "unknown"].join(" "));
          if (request.status >= 200 && request.status < 300) target.accepted = true;
        }
      }
      target.level = levels[Math.max(levels.indexOf(target.level), score)];
    }
  }
  for (const item of [...sites, ...listeners, ...operations.values()]) {
    for (const key of ["tests", "requests", "gestures", "frames", "direct"]) if (item[key]) item[key] = unique(item[key]);
  }
  const primary = sites.filter(s => s.primary);
  const internal = sites.filter(s => s.internal).length;
  const monitored = workers.filter(w => w.included && w.version === 2).length;
  const dispatch = [...operations.values()].sort((a,b) => (a.route+" "+a.action).localeCompare(b.route+" "+b.action));
  const declared = dispatch.filter(entry => outcomes.has(entry));
  const reached = key => declared.filter(entry => outcomes.get(entry)[key] > 0).length;
  const summary = {
    signature: index.signature, webSignature: index.webSignature,
    primary: primary.length, shared: sites.length - primary.length - internal, internal, listeners: listeners.length,
    byKind: counts(primary, s => s.kind), byEffect: counts(primary, s => s.effect),
    observed: counts(primary, s => s.level), workers: workers.length, excluded: workers.filter(w => !w.included).length,
    monitored, mounted: monitored ? bindings.size : null, enabled: monitored ? enabled.size : null,
    activatedEnabled: monitored ? activated.size : null,
    observedListeners: listeners.filter(item => item.tests.length).length,
    routes: index.routes.size, observedRoutes: new Set(dispatch.filter(o => o.tests.length).map(o => o.route)).size,
    operations: dispatch.length, observedOperations: dispatch.filter(o => o.tests.length).length,
    unknownActions: dispatch.filter(o => o.mode === "review").length,
    declared: {
      operations: declared.length, observed: declared.filter(entry => entry.status.length).length,
      successfulHTTP: reached("success"), successfulEditorHTTP: reached("editor"),
      errorHTTP: reached("error"), uncertain: reached("uncertain"), unclassifiedRequests,
    },
  };
  return { index, sites, listeners, workers, bindings, activated, operations: dispatch, outcomes, summary };
}

function table(headers, rows) {
  return [headers, ...rows].map(row => row.map(value => {
    const text = Array.isArray(value) ? value.join("; ") : String(value ?? "");
    return text ? text.replace(/[\t\r\n]/g, " ") : "—";
  }).join("\t")).join("\n") + "\n";
}

function render(report) {
  const { index, summary, listeners, sites, workers, operations, bindings, activated } = report;
  const live = workers.some(w => w.liveHash);
  const compare = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  const labels = ["site", "category", "kind", "name or expression", "owner", "declared behavior", "handler", "local conditions"];
  const countsOf = list => Object.entries(counts(list, s => s)).map(([a,n]) => a + " × " + n).sort();
  return {
    "summary.json": JSON.stringify(summary, null, 2) + "\n",
    "sites.tsv": table(labels, sites.map(s => [s.id, s.primary ? "primary" : s.internal ? "internal" : "shared", s.kind, s.name, s.owner, s.effect, s.handler, s.gates])),
    "bindings.tsv": table(["site", "DOM state", "worker files", "trusted input in same worker as enabled instance"],
      [...bindings].flatMap(([id, states]) => [...states].map(([state, tests]) =>
        [id, state, unique([...tests]), state === "enabled" ? activated.has(id) : null])).sort(compare)),
    "observed.tsv": table(["site", "strongest observation", "input kinds", "worker files", "request and status"],
      sites.filter(s => s.primary).map(s => [s.id, s.level, s.gestures, s.tests, s.requests])),
    "listeners.tsv": table(["site", "event", "owner", "target", "handler sampled in"],
      listeners.map(s => [s.id, s.event, s.owner, s.target, s.tests])),
    "routes.tsv": table(["route", "implementation", "access boundary", "provider", "missing or stale", "related browser targets"],
      [...index.routes].sort().map(route => {
        const p = index.policy[route];
        return [route, p.implementation, p.access, p.provider, p.unavailable, p.tests];
      })),
    "operations.tsv": table(["route", "action", "declared effect", "statuses", "workers", "editor frame in", "direct handler sites"],
      operations.map(o => [o.route, o.action, o.mode, countsOf(o.status), o.tests, o.frames, o.direct])),
    "outcomes.tsv": table(["route", "action", "declared effect", "HTTP 2xx", "2xx with editor frame",
                           "HTTP 4xx or 5xx", "unknown or interrupted", "all requests", "statuses"],
      operations.filter(o => report.outcomes.has(o)).map(o => {
        const { success, editor, error, uncertain } = report.outcomes.get(o);
        return [o.route, o.action, o.mode, success, editor, error, uncertain, o.status.length, countsOf(o.status)];
      })),
    "workers.tsv": table(["test", "SHA-256", "pages", "coverage samples", "exit", "instrumentation errors", "included",
                          "interception possible", "event groups", "requests", "unattributed trusted events",
                          "trace version", "observed mount groups", "unattributed mount groups",
                          ...(live ? ["live group SHA-256"] : [])],
      workers.map(w => [w.test, w.testHash, w.pages, w.captures, w.workerExit, w.errors,
        w.included, w.interception, w.inputs, w.requests, w.unattributed,
        w.version, w.mounts, w.version === 2 ? w.unmatchedMounts : null, ...(live ? [w.liveHash] : [])]).sort(compare)),
  };
}

function writeNew(directory, report) {
  fs.mkdirSync(directory, { mode: 0o700 });
  for (const [file, text] of Object.entries(report))
    fs.writeFileSync(path.join(directory, file), text, { mode: 0o600, flag: "wx" });
}

function check(directory, report) {
  for (const [file, text] of Object.entries(report)) {
    if (text !== fs.readFileSync(path.join(directory, file), "utf8"))
      throw new Error("Control evidence changed in " + file + ".");
  }
}

if (require.main === module) {
  const { values } = parseArgs({ options: {
    source: { type: "string", default: path.resolve(__dirname, "../..") },
    trace: { type: "string", multiple: true, default: [] },
    out: { type: "string" }, check: { type: "string" },
  } });
  const index = inspect(values.source);
  const logs = values.trace.flatMap(dir => fs.readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith(".json"))
    .map(file => JSON.parse(fs.readFileSync(path.join(dir, file.name), "utf8"))));
  const result = reconcile(index, logs);
  const report = render(result);
  if (values.out && values.check) throw new Error("Choose one of --out and --check.");
  if (values.out) writeNew(values.out, report);
  if (values.check) check(values.check, report);
  console.log(JSON.stringify(result.summary, null, 2));
}

module.exports = { inspect, reconcile, render, writeNew, check };
