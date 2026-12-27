// Go remains the authority for signatures, command templates, examples,
// dependency pins and source references. Never evaluate a project template in JS.
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID, createHash } = require("node:crypto");
const { tool, toolEnvironment } = require("./operation-runtime");
const { UserError } = require("../utils/project");
const namePattern = /^[A-Za-z][A-Za-z0-9-]*$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};
const names = (map) => Object.keys(map || {}).sort();

function describe(bundle) {
  const raw = Buffer.from(bundle.manifest, "base64");
  const m = JSON.parse(raw);
  // Go accepts title-case keys as well as lower-case names in manifests.
  const manifest = Object.fromEntries(Object.entries(m).map(([k, v]) => [k.toLowerCase(), v]));
  if (!namePattern.test(manifest.name)) throw Error();
  const fragment = manifest.fragment;
  const fieldCount = names(fragment?.fields).length;
  let fields = [];
  if (fieldCount && names(fragment).length === 1) {
    try {
      // Never flatten a hidden field, formula, validator or richer schema.
      fields = require("./operation-node-extensions").fields(fragment.fields);
    } catch {
      /* Complex imports stay under the native generator's rules. */
    }
  }
  return {
    name: manifest.name,
    version: manifest.version,
    minimum: manifest.minimum,
    maximum: manifest.maximum,
    tests: Array.isArray(manifest.tests) ? manifest.tests.length : 0,
    operations: names(fragment?.customActions),
    grants: names(fragment?.customActions).map(name => fragment.customActions[name]?.permission).filter(value => typeof value === "string"),
    stages: Array.isArray(fragment?.statuses) ? fragment.statuses.filter(v=>typeof v==="string") : [],
    publisher: bundle.key,
    description: manifest.description,
    sha256: digest(raw),
    fields,
    fieldCount,
    rules: Array.isArray(fragment?.workflowPolicy?.rules) ? fragment.workflowPolicy.rules.map(r=>r?.id).filter(v=>typeof v==="string") : [],
    register: typeof fragment?.portal?.title==="string"?fragment.portal.title:undefined,
    fragment: names(fragment),
    requires: manifest.requires || {},
    commands: names(manifest.commands),
    types: names(manifest.types),
    providers: names(manifest.providers),
  };
}

module.exports = function extensions({ root, stateDir, cli, env, read }) {
  if (!fs.existsSync(path.join(root, "kimepop.json")))
    return require("./operation-node-extensions")({ root, read });
  let pending, catalogue;
  function load() {
    const lock = path.join(root, ".kimepop/extensions.lock.json");
    if (!fs.existsSync(lock)) return { pins: {}, hash: null };
    if (
      !fs.lstatSync(path.dirname(lock)).isDirectory() ||
      !fs.lstatSync(lock).isFile() ||
      fs.statSync(lock).size > 8 << 20
    )
      fail("Unsafe extensions lock.");
    const raw = fs.readFileSync(lock),
      pins = JSON.parse(raw);
    if (!pins || typeof pins !== "object" || Array.isArray(pins) || names(pins).length > 64)
      fail("Check the extension lock.");
    for (const [name, pin] of Object.entries(pins)) {
      if (!namePattern.test(name) || typeof pin.version !== "string" || !/^[a-f0-9]{64}$/.test(pin.sha256))
        fail("Check the extension lock in your source tree.");
    }
    return { pins, hash: digest(raw) };
  }
  const trust = () => digest(process.env.KIMEPOP_EXTENSION_KEYS || "");
  function installed() {
    try {
      const { pins, hash } = load();
      if (catalogue?.hash === hash && catalogue.trust === trust()) {
        const { consumers } = read({extensionAccess:true});
        return catalogue.entries.map(item => ({ ...item, consumers: consumers?.get(item.name) || [] }));
      }
      return Object.entries(pins).map(([name, pin]) => ({
        name,
        version: pin.version,
        sha256: pin.sha256,
        untrusted: true,
      }));
    } catch {
      return [{ invalid: true }];
    }
  }
  async function invoke(args, signal, collect = false) {
    const environment = toolEnvironment(env());
    if (process.env.KIMEPOP_EXTENSION_KEYS)
      environment.KIMEPOP_EXTENSION_KEYS = process.env.KIMEPOP_EXTENSION_KEYS;
    return tool(cli[0], [...cli.slice(1), ...args], {
      cwd: root,
      env: environment,
      signal,
      collect,
      limit: 30000,
    });
  }
  async function verifyCatalogue() {
    try {
      const { pins, hash } = load(),
        keys = trust();
      if (!hash || (catalogue?.hash === hash && catalogue.trust === keys)) return;
      await invoke(["extension", "test"]);
      const entries = Object.entries(pins).map(([name, pin]) => {
        const item = describe(pin.bundle);
        if (pin.disabled === true) item.disabled = true;
        if (item.sha256 !== pin.sha256 || item.name !== name || item.version !== pin.version) throw Error();
        return item;
      });
      catalogue = { hash, trust: keys, entries };
    } catch {
      catalogue = undefined;
    }
  }
  async function active(d, allowDisabled = false) {
    await verifyCatalogue();
    const item = installed().find(
      (p) => p.name === d.name && !p.untrusted && !p.invalid && p.sha256 === d.sha256,
    );
    if (!item || item.disabled && !allowDisabled || read().revision !== d.revision)
      fail("Verify the installed bundle and reopen the saved project.");
    return item;
  }
  async function extract(d) {
    const item = await active(d);
    if (!item.fields.length) fail("Use the native import for this extension's full schema.");
    return { fields: item.fields };
  }
  async function render(d) {
    const item = await active(d);
    if (typeof d.command !== "string" || !namePattern.test(d.command) || !item.commands.includes(d.command))
      fail("Select one verified template.");
    try {
      const result = await invoke(["extension", "run", item.name, d.command], undefined, true);
      if (read().revision !== d.revision || Buffer.byteLength(result.output) > 1 << 20) throw Error();
      return { output: result.output };
    } catch {
      fail("Template rendering failed. Verify the extension and saved project.");
    }
  }
  async function documentation(d) {
    try {
      const project = read();
      const { hash } = load();
      const keys = trust();
      if (!hash || project.revision !== d.revision || Object.keys(d).sort().join() !== "action,revision")
        throw Error();
      // The same Go command that verifies the lock, keys and manifests
      // determines the order and exact content of the Markdown download.
      const { output } = await invoke(["extension", "docs"], undefined, true);
      const content = Buffer.from(output, "utf8");
      if (!content.length || content.length > 1 << 20 || hash !== load().hash ||
          keys !== trust() || read().revision !== d.revision)
        throw Error();
      return {
        name: project.design.name + "-extensions.md",
        size: content.length,
        sha256: digest(content),
        data: content.toString("base64"),
      };
    } catch {
      fail("Check the saved project, trusted publishers and enabled extensions. Documentation can be up to 1 MiB.");
    }
  }
  async function add(bundle, dry, signal, upgrade=false) {
    const dir = fs.mkdtempSync(path.join(stateDir, "extension-"));
    const filename = path.join(dir, "bundle.json");
    try {
      fs.writeFileSync(filename, JSON.stringify(bundle), { mode: 0o600, flag: "wx" });
      await invoke([...(upgrade?["extension","upgrade"]:["add"]),filename, ...(dry ? ["--dry-run"] : [])], signal);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  async function inspect({ bundle, revision }) {
    pending = undefined;
    try {
      if (names(bundle).join(",") !== "key,manifest,signature") throw Error();
      const {hash,pins}=load();
      const name=describe(bundle).name;
      const previous=Object.hasOwn(pins,name)?pins[name]:undefined;
      await add(bundle,true,undefined,!!previous);
      const item = describe(bundle);
      if(previous){
        item.previousVersion=previous.version;
        item.previousHash=previous.sha256;
        const keys=p=>names(JSON.parse(Buffer.from(p.manifest,"base64")).fragment?.fields);
        const old=new Set(keys(previous.bundle));
        item.addedFields=keys(bundle).filter(k=>!old.has(k));
      }
      if (read().revision !== revision || load().hash !== hash) throw Error();
      pending = {
        upgrade:!!previous,
        bundle: structuredClone(bundle),
        id: randomUUID(),
        revision,
        hash,
        until: Date.now() + 300000,
      };
      return { ...item, id: pending.id };
    } catch {
      fail(
        "Check the extension signature, operator keys, dependencies and generator version. No changes applied.",
      );
    }
  }
  async function reviewBinding(d) {
    pending = undefined;
    const item = await active(d);
    if (!item.fragment.length || typeof d.module !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(d.module))
      fail("Choose a new module name starting with a lowercase letter. Use letters and digits only.");
    const hash = load().hash;
    const keys = trust();
    const args = ["extension", "bind", item.name, d.module];
    try {
      const { output } = await invoke([...args, "--dry-run"], undefined, true);
      const paths = output.trim().split(/\r?\n/).map(line => {
        const match = /^would (create|update) ([a-zA-Z0-9_.@/-]+)$/.exec(line);
        if (!match || match[2].split("/").some(s => !s || s === "." || s === "..")) throw Error();
        return {change:match[1],file:match[2]};
      });
      if (!paths.some(p=>p.change==="create" && p.file.startsWith("internal/modules/"+d.module+"/") && p.file.endsWith(".spec.json")) ||
          read().revision !== d.revision || load().hash !== hash || trust() !== keys) throw Error();
      pending = {id:randomUUID(), binding:args, keys, hash, revision:d.revision, until:Date.now()+300000};
      return {id:pending.id, paths};
    } catch {
      fail("Choose a new module name and check the saved source, extension signature and dependencies. No changes applied.");
    }
  }
  async function reviewToggle(d) {
    pending = undefined;
    const item = await active(d,true);
    const op = item.disabled ? "enable" : "disable";
    const { hash } = load();
    const keys = trust();
    if (d.operation !== op) fail("Reload the installed extension state.");
    try {
      const args = ["extension",op,item.name];
      await invoke([...args,"--dry-run"]);
      if (read().revision !== d.revision || load().hash !== hash || trust() !== keys) throw Error();
      pending = { id:randomUUID(), toggle:args, keys, hash, revision:d.revision, until:Date.now()+300000 };
      return { id:pending.id, operation:op };
    } catch {
      fail("Check extension consumers, dependencies and provider bindings. No changes applied.");
    }
  }
  async function reviewRemoval(d) {
    pending = undefined;
    if (d.recovery !== undefined) fail("Use the original publisher keys for Go extension removal.");
    const item = await active(d, true),
      hash = load().hash;
    try {
      await invoke(["remove", item.name, "--dry-run"]);
      if (read().revision !== d.revision || load().hash !== hash) throw Error();
    } catch {
      fail("The extension has active references or dependencies. Verify the lock and remove those first.");
    }
    pending = { id: randomUUID(), name: item.name, hash, revision: d.revision, until: Date.now() + 300000 };
    return { id: pending.id, remove: [item] };
  }
  async function reviewPackage(d) {
    pending = undefined;
    try {
      const { output } = await invoke(["extension", "install", d.name, "--dry-run"], undefined, true);
      const paths = output
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const match = line.match(/^would (?:create|update) (.+)$/);
          if (!match) throw Error();
          const file = match[1];
          if (
            file !== ".kimepop/state.json" &&
            !(d.name === "adapters" && (file === "go.mod" || file === "go.sum")) &&
            (path.posix.dirname(file) !== "internal/addons/" + d.name ||
              !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(path.basename(file)))
          )
            throw Error();
          return file;
        });
      if (read().revision !== d.revision) throw Error();
      if (paths.length)
        pending = { id: randomUUID(), package: d.name, revision: d.revision, until: Date.now() + 300000 };
      return { id: pending?.id, paths };
    } catch {
      fail(
        "Cannot update " +
          d.name +
          ". Review modified package files, extension trust and the saved project. Authored files are preserved.",
      );
    }
  }
  function check(d) {
    if (d.action === "toggleBundle") {
      if (!pending?.toggle || pending.id !== d.review || pending.until <= Date.now() || d.confirmed !== true ||
          pending.keys !== trust() || pending.hash !== load().hash || pending.revision !== d.revision ||
          read().revision !== d.revision || pending.toggle[1] !== d.operation || pending.toggle[2] !== d.name)
        fail("Review the extension state again.");
      return;
    }
    if (d.action === "bindBundle") {
      if (!pending?.binding || pending.id !== d.review || pending.until <= Date.now() ||
          d.confirmed !== true || pending.keys !== trust() || pending.hash !== load().hash ||
          pending.revision !== d.revision || read().revision !== d.revision ||
          pending.binding[2] !== d.name || pending.binding[3] !== d.module)
        fail("Review the module binding again. The source, selection or trust settings changed.");
      return;
    }
    if (d.action === "extension") {
      if (
        !pending?.package ||
        d.confirmed !== true ||
        d.review !== pending.id ||
        d.revision !== pending.revision ||
        d.name !== pending.package ||
        pending.until <= Date.now()
      )
        fail("Review the requested package again.");
      pending = undefined;
      return;
    }

    if (d.confirmed !== true || d.recovery !== undefined) fail("Confirm the extension change.");
    if (
      !pending ||
      pending.until <= Date.now() ||
      d.review !== pending.id ||
      d.revision !== pending.revision ||
      pending.hash !== load().hash ||
      (d.action === "addBundle" ? !pending.bundle : !pending.name || pending.name !== d.name)
    )
      fail("Review the signed extension again.");
    if (d.action === "removeBundle" && !installed().some((p) => p.name === d.name))
      fail("Choose an installed extension.");
  }
  async function change(d, signal) {
    check(d);
    const preview = pending;
    pending = undefined;
    try {
      if (d.action === "toggleBundle") await invoke(preview.toggle, signal);
      else if (d.action === "bindBundle") await invoke(preview.binding, signal);
      else if (d.action === "addBundle") await add(preview.bundle, false, signal, preview.upgrade);
      else await invoke(["remove", d.name], signal);
    } catch {
      fail("Extension change failed. Check signatures, active references and dependencies.");
    }
  }
  return {
    inspect,
    check,
    change,
    installed,
    verifyCatalogue,
    extract,
    render,
    documentation,
    reviewToggle,
    reviewBinding,
    reviewRemoval,
    reviewPackage,
  };
};
