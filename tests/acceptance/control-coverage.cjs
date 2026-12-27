const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { inspect, reconcile, render, writeNew, check } = require("../../scripts/acceptance/control-coverage.cjs");

const source = [
  'import { button as create, el, input as entry } from "./ui.js";',
  'const primary = (name, fn) => create(name, "plus", fn, "primary");',
  'const save = () => request("/operations", { action: "start" });',
  'if (canRun) {',
  '  const run = primary("Start service", save);',
  '  run.disabled = !ready;',
  '}',
  'const name = entry("", { "aria-label": "Service name" });',
  'name.oninput = update;',
  'const missing = create("Unwired", null, () => {});',
  'const link = el("a", { href: "/docs" }, "Documentation");',
  'const details = el("summary", {}, "Effects");',
  'document.addEventListener("keydown", navigate);',
  'const custom = document.createElement("textarea");',
  'const elsewhere = { onclick: () => request("/operations", { action: "status" }) };',
].join("\n");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-inventory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const save = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const test = "tests/service.cjs";
  save(test, "synthetic assertions");
  save("gui/server.js", 'const accepted = ["/operations"].includes(req.url);');
  save("gui/operations.js", 'if (action === "start" || action === "status") dispatch();');
  save("gui/web/index.html", '<a href="#editor" class="skip">Skip to editor</a>');
  save("gui/web/view.js", source);
  const index = inspect(root);
  const start = index.sites.find(s => s.name === "Start service");
  assert.ok(start, "a helper does not hide each use of a button");
  const observation = {
    version: 1, test, testHash: createHash("sha256").update("synthetic assertions").digest("hex"),
    signature: index.signature, webSignature: index.webSignature, workerExit: 0,
    pages: 1, samples: 1, errors: [],
    events: [{ kind: "click", trusted: true, disabled: false, stack: ["view.js:2:31", start.id], count: 1 }],
    executed: { "view.js": [source.indexOf("() => request")] },
    network: [{ route: "/operations", action: "start", status: 200, stack: ["view.js:3:20"] }],
  };
  return { root, save, index, start, observation };
}

test("the inventory renders identically on runtimes without Object.groupBy", t => {
  const { root, index } = fixture(t);
  const { execFileSync } = require("node:child_process");
  const result = execFileSync(process.execPath, [
    "-e", `
      delete Object.groupBy;
      const { inspect, reconcile, render } = require(process.argv[1]);
      process.stdout.write(JSON.stringify(render(reconcile(inspect(process.argv[2]), []))));
    `, require.resolve("../../scripts/acceptance/control-coverage.cjs"), root,
  ], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(result), render(reconcile(index, [])));
});

test("freeze the real declaration, condition, handler, accessibility, and unmatched controls", t => {
  const { root, save, index, start } = fixture(t);
  assert.equal(start.kind, "button");
  assert.equal(start.id, "view.js:5:15");
  assert.ok(start.gates.includes("canRun") && start.gates.includes("ready"));
  assert.match(start.handler, /save/);
  assert.ok(index.sites.some(row => row.name === "Unwired" && row.effect === "empty"));
  assert.ok(index.sites.some(row => row.kind === "input" && /update/.test(row.handler)));
  for (const kind of ["a", "summary", "textarea", "skip"])
    assert.ok(index.sites.some(row => row.kind === kind), kind);
  assert.ok(index.listeners.some(l => l.event === "keydown"));
  assert.deepEqual([...index.routes], ["/operations"]);
  save("gui/web/view.js", source + '\ncreate("Additional", null, save);');
  assert.notEqual(inspect(root).signature, index.signature);
  assert.equal(inspect(root).sites.length, index.sites.length + 1);
});

test("detached download machinery keeps its site ID and never hides a visible link", t => {
  const { root, save } = fixture(t);
  save("gui/web/view.js", source + `
    function download(file) {
      const internal = el("a", { href: file, download: "first.zip" });
      internal.click();
      URL.revokeObjectURL(internal.href);
      el("a", { href: file, download: "second.zip" }).click();
      const mounted = el("a", { href: file, download: "visible.zip" });
      document.body.append(mounted);
      mounted.click();
      const shared = el("a", { href: file, download: "shared.zip" });
      shared.click();
      const rendered = el("a", { href: file, download: "rendered.zip" }, "Download");
      rendered.click();
      const ambiguous = el("a", { href: file, download: "spread.zip", ...otherProps });
      ambiguous.click();
      const handler = el("a", { href: file, download: "handler.zip", onclick: save });
      handler.click();
      return shared;
    }
  `);
  const report = reconcile(inspect(root), []);
  const anchors = report.sites.filter(s => s.kind === "a");
  assert.equal(anchors.length, 8);
  assert.deepEqual(anchors.filter(s => s.internal).map(s => s.name), ["internal", "a"]);
  assert.equal(anchors.filter(s => s.primary).length, 6);
  assert.equal(report.summary.internal, 2);
  assert.equal(report.summary.primary + report.summary.shared + report.summary.internal, report.sites.length);
  for (const site of anchors) {
    const row = render(report)["sites.tsv"].split("\n").find(line => line.startsWith(site.id+"\t"));
    assert.equal(row.split("\t")[1], site.internal ? "internal" : "primary");
    assert.equal(row.split("\t")[5], site.internal ? "scripted download" : "native");
  }
});

test("include application startup imports and forwarded buttons without losing native form submission", t => {
  const { root, save } = fixture(t);
  save("gui/web/view.js", [
    'const [{ button }] = await Promise.all([import("./ui.js")]).catch(fail);',
    'function saveButton(...args) { const item = button(...args); item.disabled = busy(); return item; }',
    'const send = button("Continue", null, () => {});',
    'send.type = "submit";',
    'saveButton("Restore copy", null, restore);',
    'saveButton("Export", null, download);',
    'function unrelated(button) { return button("Do not count this"); }',
  ].join("\n"));
  const active = inspect(root).sites.filter(s => s.primary && s.kind === "button");
  assert.deepEqual(active.map(s => s.name), ["Continue", "Restore copy", "Export"]);
  assert.equal(active[0].effect, "native");
  assert.match(active[1].gates, /busy/);
  assert.match(active[1].handler, /restore/);
});

test("only the direct event and handler in the same successful worker can support a request", t => {
  const { index, start, observation } = fixture(t);
  const row = (...runs) => reconcile(index, runs).sites.find(r => r.id === start.id);
  const result = row(observation);
  assert.equal(result.level, "request");
  assert.deepEqual(result.requests, ["/operations start 200"]);
  assert.deepEqual(result.tests, ["tests/service.cjs"]);
  const unrelated = { ...observation.network[0], stack: ["view.js:15:34"] };
  assert.equal(row({ ...observation, network: [unrelated] }).level, "handler");
  assert.equal(row({ ...observation, executed: {}, network: [] }, { ...observation, events: [] }).level, "gesture");
  for (const status of [403, 422, "interrupted", null]) {
    const failure = row({ ...observation, network: [{ ...observation.network[0], status }] });
    assert.equal(failure.level, "request");
    assert.equal(failure.accepted, false);
  }
  for (const disabled of [true, false]) {
    const event = { ...observation.events[0], trusted: disabled, disabled };
    assert.equal(row({ ...observation, events: [event] }).level, "unverified");
  }
  assert.equal(row({ ...observation, workerExit: 1 }).level, "unverified");
  assert.equal(row({ ...observation, errors: ["network"] }).level, "unverified");
});

test("reject untrusted or stale observations, never emit arbitrary browser content", t => {
  const { index, observation, save } = fixture(t);
  for (const overrides of [
    { signature: "stale" }, { webSignature: "stale" }, { testHash: "other" },
    { test: "tests/../outside.cjs" }, { version: 3 },
    { network: [{ ...observation.network[0], action: "unlisted-secret" }] },
    { network: [{ ...observation.network[0], route: "/unexpected" }] },
    { events: [{ ...observation.events[0], stack: ["outside.js:1:2"] }] },
  ]) assert.throws(() => reconcile(index, [{ ...observation, ...overrides }]));
  const rendered = render(reconcile(index, [{ ...observation, privateValue: "do-not-retain" }]));
  assert.doesNotMatch(JSON.stringify(rendered), /do-not-retain/);
  save(observation.test, "assertions changed");
  assert.throws(() => reconcile(index, [observation]));
});

test("mounted instances, potential availability, trusted inputs and handlers have separate counts", t => {
  const { index, start, observation } = fixture(t);
  const restricted = index.sites.find(s => s.name === "Unwired");
  const hidden = index.sites.find(s => s.name === "Documentation");
  const bindings = [
    {state: "enabled", stack: ["view.js:2:31", start.id]},
    {state: "enabled", stack: ["view.js:2:31", start.id]},
    {state: "disabled", stack: [restricted.id]},
    {state: "hidden", stack: [hidden.id]},
  ];
  const sample = { ...observation, version: 2, bindings, events: [], executed: {}, network: [] };
  const report = reconcile(index, [sample]);
  assert.equal(report.summary.mounted, 3);
  assert.equal(report.summary.enabled, 1);
  assert.equal(report.summary.activatedEnabled, 0);
  assert.equal(report.summary.observed.unverified, report.summary.primary);
  assert.match(render(report)["bindings.tsv"], /view\.js:5:15\tenabled\ttests\/service.cjs/);
  assert.equal(reconcile(index, [observation]).summary.mounted, null, "a legacy trace did not sample mounts");
  assert.equal(reconcile(index, [sample, observation]).summary.activatedEnabled, 0, "do not borrow old input");
  assert.equal(reconcile(index, [{ ...sample, events: observation.events }]).summary.activatedEnabled, 1);
  for (const bad of [
    {version: 1}, {bindings:null}, {bindings:[{state:"private-value",stack:[]}]},
    {bindings:[{state:"enabled",stack:["untrusted.js:1:2"]}]},
    {network:[{route:"/operations",action:"login",stack:[],status:200}]},
  ]) assert.throws(() => reconcile(index, [{ ...sample, ...bad }]));
});

test("never overwrite old receipts, detect inventory drift and refuse route omissions", t => {
  const { index, root, observation, save } = fixture(t);
  const output = path.join(root, "review");
  const rows = render(reconcile(index, [observation]));
  writeNew(output, rows);
  check(output, rows);
  assert.throws(() => writeNew(output, rows));
  save("gui/web/view.js", source + '\ncreate("Extension scope", null, save);');
  assert.throws(() => check(output, render(reconcile(inspect(root), []))));
  save("gui/server.js", 'const accepted = ["/new-action"].includes(req.url);');
  assert.throws(() => inspect(root), /route/i);
});

test("all live route policies include privilege, dependency and unavailable behavior", () => {
  const index = inspect(path.resolve(__dirname, "../.."));
  assert.ok(index.sites.length >= 1400);
  assert.ok(index.sites.some(s => s.id.startsWith("source-graph.js:")));
  assert.ok(index.sites.some(s => s.id.startsWith("app.js:") && s.name === "Choose folder…"));
  for (const name of ["Switch project", "startup", "upload"])
    assert.ok(index.sites.some(s => s.name === name && s.effect === "delegated"), name);
  assert.ok(index.sites.some(s => s.name.startsWith("Schema ·") && s.effect === "callback"));
  assert.ok(index.sites.some(s => s.name === "[submit]" && s.effect === "native"));
  assert.deepEqual(index.sites.filter(s => s.primary && s.effect === "empty").map(s => s.id), []);
  const action = (path, name) => index.policy[path].actions[name];
  assert.equal(index.policy["/source/upgrade-report"].mode, "read");
  for (const [name, mode] of Object.entries({
    inspect: "read", review: "preview", apply: "write", check: "receipt",
  })) assert.equal(action("/oidc-profile", name), mode);
  for (const [name, mode] of Object.entries({
    preview: "preview", apply: "write", cancel: "write", status: "receipt", open: "session",
  })) assert.equal(action("/go-init", name), mode);
  for (const name of ["cancel-change", "change-status"]) {
    assert.ok(action("/settings", name));
    assert.equal(action("/database", name), undefined);
  }
  for (const name of ["security","devices","login-history","sessions"]) assert.equal(action("/admin", name), "read");
  for (const name of ["delegate","approve-grant","renew-grant","revoke-grant"]) assert.equal(action("/admin", name), "write");
  assert.equal(action("/operations","deploy"), undefined);
  assert.equal(action("/go-workspace","apply"), "write");
  assert.equal(action("/go-workspace","status"), "receipt");
  assert.equal(index.policy["/cli-reference"].mode, "read");
  for (const key of ["buildExport","removeBuild","checkRelease"])
    assert.equal(action("/operations",key), "write");
  assert.equal(action("/operations","downloadBuild"), "export");
  assert.equal(action("/operations","extensionDocs"), "export");
  assert.equal(action("/operations","reviewReleaseCheck"), "preview");
  for (const path of ["operation-builds.js","release-checks.js"])
    assert.ok(index.policy["/operations"].implementation.includes(path));
  assert.equal(action("/service","select"), undefined);
  assert.equal(action("/service","operations.status"), "receipt");
  assert.ok(index.policy["/service"].tests.includes("tests/browser/workspace-action-controls.cjs"));
  for (const name of ["actions", "attachments", "extension-controls", "receipts", "recovery"])
    assert.ok(index.policy["/operations"].tests.includes("tests/browser/operation-" + name + ".cjs"));
  for (const name of ["storage", "transfer-controls", "requests"])
    assert.ok(index.policy["/operations"].tests.includes("tests/operations-" + name + ".cjs"));
  assert.equal(action("/api-keys","check"), "receipt");
  assert.equal(action("/associate","apply"), "write");
  assert.equal(action("/source/privacy","inventory"), "read");
  for (const key of ["discover","register","release","anonymize","pseudonymize","fixtures"])
    assert.equal(action("/source/privacy",key), "export");
  for (const route of index.routes) {
    for (const key of ["provider", "access", "unavailable", "tests"])
      assert.ok(index.policy[route][key].length, route + " · " + key);
  }
});

test("live worker evidence binds the imported UI tests and staged helpers", t => {
  const { save, index, observation } = fixture(t);
  const { liveInputs } = require("../../scripts/acceptance/observe-controls.cjs");
  const test = "scripts/gui-live/record-files.cjs";
  const script = 'require(process.env.R + "/tests/operations-record-files.cjs")';
  const delegate = "tests/operations-record-files.cjs";
  save(test, script);
  save("scripts/gui-live/env.cjs", "fixture helper");
  save(delegate, 'page.route("**/admin", recordFailure)');
  const staged = { ...observation, version: 2, bindings: [], test,
    testHash: createHash("sha256").update(script).digest("hex"),
    liveHash: liveInputs(index.root, test).hash };
  const result = reconcile(index, [staged]);
  assert.equal(result.workers[0].interception, true);
  assert.ok(render(result)["workers.tsv"].includes(staged.liveHash));
  assert.throws(() => reconcile(index, [{ ...staged, liveHash: "incorrect" }]));
  assert.throws(() => reconcile(index, [{ ...observation, liveHash: staged.liveHash }]));
  save(delegate, 'page.click("test")');
  assert.throws(() => reconcile(index, [staged]));
  save(delegate, 'page.route("**/admin", recordFailure)');
  save("scripts/gui-live/env.cjs", "different fixture helper");
  assert.throws(() => reconcile(index, [staged]));
});


test("unclassified payloads never expand the declared operation count or mask absent outcomes", t => {
  const { index, observation } = fixture(t);
  const before = Object.keys(index.policy["/operations"].actions).length;
  const send = (action, status, editor = true) =>
    ({ ...observation.network[0], action, status, stack: editor ? observation.network[0].stack : [] });
  const report = reconcile(index, [
    { ...observation, network: [
      send("start", 200), send("start", 202), send("start", 409), send("start", "interrupted"),
      send("status", null), send("status", 200, false), send("*", 422, false), send("*", 422, false),
    ] },
    { ...observation, workerExit: 1, network: [send("status", 200), send("*", 400)] },
  ]);
  assert.deepEqual(report.summary.declared, {
    operations: before, observed: 2, successfulHTTP: 2, successfulEditorHTTP: 1,
    errorHTTP: 1, uncertain: 2, unclassifiedRequests: 2,
  });
  assert.equal(report.summary.unknownActions, 1, "keep unclassified rows available for review");
  assert.equal(report.summary.operations, before + 1, "keep historical row totals comparable");
  const rows = render(report)["outcomes.tsv"].trimEnd().split("\n").map(line => line.split("\t"));
  assert.deepEqual(rows.find(r => r[1] === "start").slice(0, 7),
    ["/operations", "start", "write", "2", "2", "1", "1"]);
  assert.deepEqual(rows.find(r => r[1] === "status").slice(3, 7), ["1", "0", "0", "1"]);
  assert.equal(rows.some(r => r[1] === "*"), false);
  assert.equal(rows.length, before + 1, "one line per declared operation plus header");
});

test("a single-operation route uses its declared wildcard and a lost reply stays unknown", t => {
  const { root, save, observation } = fixture(t);
  save("gui/server.js", 'const accepted = ["/review"].includes(req.url);');
  const index = inspect(root);
  const event = status => ({ route:"/review", action:"*", stack:[], status });
  const report = reconcile(index, [{ ...observation, signature:index.signature, network:[event(302), event(null)] }]);
  assert.deepEqual(report.summary.declared, {
    operations:1, observed:1, successfulHTTP:0, successfulEditorHTTP:0,
    errorHTTP:0, uncertain:1, unclassifiedRequests:0,
  });
  assert.deepEqual(render(report)["outcomes.tsv"].split("\n")[1].split("\t").slice(0,2), ["/review", "*"]);
});
