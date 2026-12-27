const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  generateKimepopReference,
  FIELD_OPTIONS,
  ACTION_ROUTES,
  MODULE_OPTIONS,
  CUSTOM_ACTION_OPTIONS,
} = require("../generators/kimepopReference");
const { normalizeSpec, FIELD_TYPES, ALL_ACTIONS, ACTION_TO_PERMISSION } = require("../utils/spec");

test("every option normalizeField returns is described in the reference", () => {
  const spec = normalizeSpec({ name: "asset", fields: { title: { type: "string" } } });
  const keys = Object.keys(spec.fields[0]).filter((k) => !["name", "type"].includes(k));
  const undocumented = keys.filter((k) => !FIELD_OPTIONS[k]);
  assert.deepEqual(undocumented, [], `describe these in generators/kimepopReference.js: ${undocumented}`);
  const stale = Object.keys(FIELD_OPTIONS).filter((k) => !keys.includes(k));
  assert.deepEqual(stale, [], `no longer field options: ${stale}`);
});

test("every action has a documented route", () => {
  assert.deepEqual(Object.keys(ACTION_ROUTES).sort(), [...ALL_ACTIONS].sort());
});

test("MODULE_OPTIONS matches every raw.<key> normalizeSpec reads", () => {
  // A source scan rather than an import of the raw spec keys: normalizeSpec
  // has no list of "the keys I read" to import — the keys are just property
  // accesses scattered through the function — so the drift check has to look
  // at the source text itself, the same way the FIELD_OPTIONS test above
  // gets its keys from a real normalizeField() call.
  const src = fs.readFileSync(path.join(__dirname, "../utils/spec.js"), "utf8");
  const used = [...new Set([...src.matchAll(/raw\.(\w+)/g)].map((m) => m[1]))];
  const documented = MODULE_OPTIONS.map(([key]) => key);

  const undocumented = used.filter((k) => !documented.includes(k));
  assert.deepEqual(
    undocumented,
    [],
    `describe these module options in generators/kimepopReference.js: ${undocumented}`
  );

  const stale = documented.filter((k) => !used.includes(k));
  assert.deepEqual(stale, [], `normalizeSpec no longer reads these module options: ${stale}`);
});

test("CUSTOM_ACTION_OPTIONS matches every raw.<key> normalizeOne reads in utils/customActions.js", () => {
  // Same source-scan approach as the MODULE_OPTIONS test above, applied to
  // the file that normalises one customActions entry (variable name "raw"
  // there too). Comments are stripped first: utils/customActions.js's own
  // header comment mentions "raw.customActions" in prose, which is not an
  // action key and would otherwise show up as a false "undocumented" key.
  const src = fs.readFileSync(path.join(__dirname, "../utils/customActions.js"), "utf8");
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const used = [...new Set([...stripped.matchAll(/raw\.(\w+)/g)].map((m) => m[1]))];
  const documented = CUSTOM_ACTION_OPTIONS.map(([key]) => key);

  const undocumented = used.filter((k) => !documented.includes(k));
  assert.deepEqual(
    undocumented,
    [],
    `describe these customActions options in generators/kimepopReference.js: ${undocumented}`
  );

  const stale = documented.filter((k) => !used.includes(k));
  assert.deepEqual(stale, [], `normalizeOne no longer reads these customActions options: ${stale}`);
});

test("the reference lists every field type, option and action", () => {
  const ref = generateKimepopReference();
  for (const heading of [
    "Spec file",
    "Field types",
    "Field options",
    "Statuses and transitions",
    "Actions",
    "Custom actions",
    "References between modules",
    "Module options",
    "kimepop.config.js",
  ]) {
    assert.match(ref, new RegExp(`^## ${heading.replace(".", "\\.")}$`, "m"));
  }
  for (const type of Object.keys(FIELD_TYPES)) assert.match(ref, new RegExp(`\\| \`${type}\` \\|`));
  for (const option of Object.keys(FIELD_OPTIONS)) assert.match(ref, new RegExp(`\`${option}\``));
  for (const action of ALL_ACTIONS) {
    assert.match(ref, new RegExp(`\\| \`${action}\` \\|.*\`<camel>:${ACTION_TO_PERMISSION[action]}\``));
  }
  for (const word of ["managedStatuses", "initialStatus", "transitions", "/status", "archived", "actor"]) {
    assert.match(ref, new RegExp(word));
  }
});

test("the reference and the agent guide tell a policy how to deny and use enforcePolicy", () => {
  const md = generateKimepopReference();
  assert.match(md, /## Policies/);
  assert.match(md, /A policy may be sync or async/);
  assert.match(md, /await enforcePolicy\(assertCanAccessAsset\(actor, previous\)/);
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  assert.match(agents, /await enforcePolicy\(assertCanAccessInvoice\(actor, previous\)/);
  assert.doesNotMatch(agents, /^assertCanAccessInvoice\(actor, previous\);/m);
  const stub = fs.readFileSync(path.join(__dirname, "../templates/module/policies/__camelSingular__.policy.js.ejs"), "utf8");
  assert.match(stub, /Only `false` denies/);
});

test("the reference, the agent guide and UPGRADING say undeclared actions are never auto-routed", () => {
  assert.match(generateKimepopReference(), /A controller for an action the spec does not declare is not routed/);
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  assert.match(agents, /a controller outside the declared actions has no permission and is never auto-routed/);
  const upgrading = fs.readFileSync(path.join(__dirname, "../docs/UPGRADING.md"), "utf8");
  assert.match(upgrading, /Controllers outside the spec's declared actions are\s+never auto-routed/);
});

test("policy docs state the strict-boolean contract", () => {
  const phrase = /return `?true`? or `?false`? \(a strict boolean\), or throw; `?null`?\/`?undefined`? allow/i;
  assert.match(generateKimepopReference(), phrase);
  assert.match(fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8"), phrase);
  const stub = fs.readFileSync(path.join(__dirname, "../templates/module/policies/__camelSingular__.policy.js.ejs"), "utf8");
  assert.match(stub, phrase);
  assert.match(stub, /return Boolean\(actor && /);
});

test("the reference and the agent guide say a transactional hook may run twice and how to call an action inside a transaction", () => {
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  for (const doc of [generateKimepopReference(), agents]) {
    const flat = doc.replace(/\s+/g, " ");
    assert.match(flat, /driver may retry a transaction callback on transient errors/);
    assert.match(flat, /must be safe to run more than once/);
    assert.match(flat, /external side effects \(email, HTTP calls\) in event handlers, which run after commit/);
    assert.match(flat, /saleActions\.releaseSale\(\{ saleId, actor, input, session, correlationId \}\)/);
    assert.doesNotMatch(flat, /refundSale\(\{ saleId, actor, input, session \}\)/);
  }
  const design = fs.readFileSync(path.join(__dirname, "../docs/ACTIONS.md"), "utf8");
  assert.match(design.replace(/\s+/g, " "), /saleActions\.releaseSale\(\{ saleId, actor, input, session, correlationId \}\)/);
});

test("the reference and the agent guide give a hand-written transaction the pendingEvents contract", () => {
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  for (const doc of [generateKimepopReference(), agents]) {
    const flat = doc.replace(/\s+/g, " ");
    assert.match(flat, /a session not opened by a kimepop action/);
    assert.match(flat, /if \(session\) session\.pendingEvents = \[\];/);
    assert.match(flat, /for \(const e of events\) eventsHandler\.publish\(e\.eventName, e\);/);
  }
});

test("the reference and the agent guide say repository reads are safe on a session, one operation at a time", () => {
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  for (const doc of [generateKimepopReference(), agents]) {
    const flat = doc.replace(/\s+/g, " ");
    assert.match(flat, /`findAll\(\{ session \}\)`/);
    assert.match(flat, /safe as the first operation of a transaction/);
    assert.match(flat, /one operation at a time/);
    assert.match(flat, /`Promise\.all`/);
    assert.match(flat, /`TransientTransactionError`/);
    assert.match(flat, /`UnknownTransactionCommitResult`/);
  }
});

test("the reference says what archive and restore do to a record's status", () => {
  const md = generateKimepopReference();
  const section = md.slice(md.indexOf("## Statuses and transitions"), md.indexOf("## Actions"));
  const flat = section.replace(/\s+/g, " ");
  assert.match(flat, /Archive does not consult `transitions`/);
  assert.match(flat, /restore returns the record to `initialStatus`/);
  assert.match(flat, /out of a terminal status/);
  assert.match(flat, /leave `archive` and `restore` out of `actions`/);
});

test("the reference says a field's example is the value the derived fixtures use", () => {
  const flat = generateKimepopReference().replace(/\s+/g, " ");
  assert.match(flat, /the fixture value in the derived tests/);
  assert.match(flat, /`endsAt` after `startsAt`/);
});

test("the reference says a uses call validates input but does not check the route permission", () => {
  const flat = generateKimepopReference().replace(/\s+/g, " ");
  assert.match(flat, /runs its input validation, the record policy, `from` preconditions and events, but not the route permission/);
  assert.match(flat, /The calling action's own permission is what authorised the request/);
  assert.doesNotMatch(flat, /same policy, same preconditions, same events/);
});

test("every in-page anchor in UPGRADING.md resolves to a heading's GitHub slug", () => {
  const md = fs.readFileSync(path.join(__dirname, "../docs/UPGRADING.md"), "utf8");
  const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
  const slugs = new Set(md.split("\n").filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ""))));
  assert.ok(slugs.has("310--the-safety-release"));
  const anchors = [...md.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(anchors.length > 0);
  for (const anchor of anchors) assert.ok(slugs.has(anchor), `#${anchor} matches no heading`);
});

test("generated-vs-authored says every module has an actions registry", () => {
  const md = fs.readFileSync(path.join(__dirname, "../docs/generated-vs-authored.md"), "utf8").replace(/\s+/g, " ");
  assert.doesNotMatch(md, /`_generated\/actions\.js` only exist/);
  assert.match(md, /Every module has `_generated\/actions\.js`/);
});

test("the reference documents which hook events are audited and what create and restore still set", () => {
  const flat = generateKimepopReference().replace(/\s+/g, " ");
  assert.match(flat, /audited only if their names are in some module's event constants/);
  assert.match(flat, /`custom\(\{ subscribe \}\)` to another module's event runs this module's audit middleware too/);
  assert.match(flat, /still set by create when it is `initialStatus`, and by restore/);
  const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8").replace(/\s+/g, " ");
  assert.match(readme, /still set by create when it is `initialStatus`, and by restore/);
});

test("the reference and the agent guide teach ref, display, lookup and where the checks run", () => {
  const agents = fs.readFileSync(path.join(__dirname, "../templates/project/AGENTS.md.ejs"), "utf8");
  const md = generateKimepopReference();

  const flat = md.replace(/\s+/g, " ");
  assert.match(flat, /## References between modules/);
  // Where the checks run, and on what.
  assert.match(flat, /on the value in effect after the write/);
  assert.match(flat, /only when its hook's `changes` include a ref field/);
  assert.match(flat, /\*\*Queries\*\* and collection actions check nothing/);
  assert.match(flat, /A delete counts archived referrers as well; an archive counts only live ones/);
  // The three derived files and the lookup contract.
  for (const file of ["_generated/references.js", "_generated/referencedBy.js", "_generated/copySync.js"]) {
    assert.match(flat, new RegExp(file.replace(/[/.]/g, "\\$&")));
  }
  assert.match(flat, /GET \/api\/v1\/invoices\/lookup\?ids=a,b/);
  assert.match(flat, /Exactly one of `ids` or `q` \(400 otherwise\), permission `<camel>:read`/);
  // The label is every display field joined, not the first one alone; only
  // the search and the index are limited to the first.
  assert.match(flat, /lookup `label` joins every display field in order, space-separated, skipping empty ones/);
  assert.match(flat, /`label` joins every `display` field in order/);
  assert.match(flat, /Only the first display field is searched by `q`, and the schema generator indexes it/);
  assert.doesNotMatch(flat, /the first labels a record/);
  assert.match(flat, /without moving `version`/);
  // Converting a hand-copied name field.
  assert.match(flat, /Converting a hand-copied name field/);
  assert.match(flat, /copy: \{ clientName: "name" \}/);
  // The injection seam the derived tests use, so nobody mistakes it for an
  // application-level argument.
  assert.match(flat, /passes an optional `repositories` override/);
  assert.match(flat, /Nothing in the application passes it/);

  const agentsFlat = agents.replace(/\s+/g, " ");
  assert.match(agentsFlat, /\*\*Reference another module\*\*/);
  assert.match(agentsFlat, /never `objectId`, whose `Schema.Types.ObjectId` cannot store a kimepop uuid/);
  assert.match(agentsFlat, /Never hand-roll a reference/);
  assert.match(agentsFlat, /GET \/api\/v1\/clients\/lookup\?ids=a,b/);
});
