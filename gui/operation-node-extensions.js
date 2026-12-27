// The Node profile accepts a data-only subset of Kimepop's signed extension
// format. The operator supplies the keys. No project module is loaded here.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, createPublicKey, randomUUID, verify } = require("node:crypto");
const { UserError } = require("../utils/project");
const { normalizeField } = require("../utils/spec");
const current = "v" + require("../package.json").version;
const deny = (message = "Check the signed Node bundle, publisher, expiry and compatibility.") => {
  throw new UserError(message);
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const id = (value) =>
  typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(value) && !(value in Object.prototype);
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function shape(data, keys) {
  if (!object(data) || Object.keys(data).some((k) => !keys.includes(k))) deny();
}
function bytes(value, max) {
  if (typeof value !== "string" || value.length > Math.ceil(max / 3) * 4) deny();
  const raw = Buffer.from(value, "base64");
  if (raw.length > max || raw.toString("base64") !== value) deny();
  return raw;
}
function parse(raw) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  const result = JSON.parse(text);
  // JSON.parse accepts duplicate keys. Require unambiguous maps, including
  // keys with equivalent escape sequences, before interpreting signed data.
  const stack = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gu)) {
    const key = token[0];
    if (key === "{" || key === "[") {
      if (stack.length >= 16) deny();
      stack.push(new Set());
    } else if (key === "}" || key === "]") stack.pop();
    else if (/^\s*:/u.test(text.slice(token.index + key.length))) {
      const value = JSON.parse(key),
        seen = stack.at(-1);
      if (seen.has(value)) deny();
      seen.add(value);
    }
  }
  if (!object(result)) deny();
  return result;
}
function version(v) {
  if (typeof v !== "string" || !/^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v)) deny();
  const [major, minor, patch] = v.slice(1).split(".").map(BigInt);
  return (major * 1000000000n + minor) * 1000000000n + patch;
}
function fields(source) {
  if (!object(source) || Object.keys(source).length > 32) deny();
  return Object.entries(source).map(([name, raw]) => {
    if (typeof raw === "string") {
      if (!/^[a-zA-Z]+(?:\[\])?!?$/.test(raw)) deny();
    } else {
      shape(raw, ["type", "required", "array"]);
      if (
        typeof raw.type !== "string" ||
        [raw.required, raw.array].some((v) => v !== undefined && typeof v !== "boolean")
      )
        deny();
    }
    const f = normalizeField(name, raw);
    if (
      !["string", "text", "integer", "number", "boolean", "date", "email", "phone", "uuid", "url"].includes(
        f.type,
      )
    )
      deny();
    return { name, type: f.type, required: !!f.required, array: !!f.array, arg: "" };
  });
}
function inspectPacket(packet) {
  shape(packet, ["key", "manifest", "signature"]);
  const trust = parse(Buffer.from(process.env.KIMEPOP_EXTENSION_KEYS || "{}"));
  if (!id(packet.key) || !Object.hasOwn(trust, packet.key)) deny();
  const raw = bytes(packet.manifest, 256 << 10);
  const pub = bytes(trust[packet.key], 32);
  if (pub.length !== 32) deny();
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: pub.toString("base64url") },
    format: "jwk",
  });
  if (
    !verify(
      null,
      Buffer.concat([Buffer.from("kimepop-extension-v1\0"), raw]),
      key,
      bytes(packet.signature, 64),
    )
  )
    deny();
  const m = parse(raw);
  shape(m, ["name", "version", "minimum", "maximum", "description", "requires", "expires", "fragment"]);
  if (
    !id(m.name) ||
    typeof m.description !== "string" ||
    !m.description.trim() ||
    m.description.length > 1024 ||
    /[\x00-\x1f\x7f]/u.test(m.description)
  )
    deny();
  version(m.version);
  if (version(m.minimum) > version(current) || version(m.maximum) <= version(current)) deny();
  if (m.expires !== undefined) {
    if (
      typeof m.expires !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(m.expires) ||
      !(Date.parse(m.expires) > Date.now()) ||
      new Date(m.expires).toISOString() !== m.expires.replace(/(T\d{2}:\d{2}:\d{2})Z$/, "$1.000Z")
    )
      deny("The signed extension has expired or has an invalid expiry.");
  }
  const requires = m.requires === undefined ? {} : m.requires;
  if (!object(requires) || Object.keys(requires).length > 64) deny();
  for (const [dep, pin] of Object.entries(requires)) {
    if (!id(dep)) deny();
    version(pin);
  }
  shape(m.fragment, ["fields", "response"]);
  const items = fields(m.fragment.fields === undefined ? {} : m.fragment.fields);
  const response = m.fragment.response === undefined ? [] : m.fragment.response;
  if (
    !Array.isArray(response) ||
    response.length > 3 ||
    new Set(response).size !== response.length ||
    response.some((x) => !["noIndex", "noStore", "requestId"].includes(x)) ||
    (!response.length && !items.length)
  )
    deny();
  return {
    name: m.name,
    version: m.version,
    publisher: packet.key,
    sha256: digest(raw),
    description: m.description,
    expires: m.expires,
    requires,
    fields: items,
    response,
  };
}

function verifyPin(name, pin) {
  shape(pin, ["bundle", "version", "sha256"]);
  const entry = inspectPacket(pin.bundle);
  if (entry.name !== name || entry.sha256 !== pin.sha256 || entry.version !== pin.version)
    deny("Extension digest, name or version changed.");
  return entry;
}
function verifyPins(pins) {
  const manifests = new Map();
  for (const [name, pin] of Object.entries(pins)) manifests.set(name, verifyPin(name, pin));
  const visiting = new Set(),
    checked = new Set();
  function visit(name) {
    if (checked.has(name)) return;
    if (visiting.has(name)) deny("Extension dependencies contain a cycle.");
    visiting.add(name);
    for (const [dep, pin] of Object.entries(manifests.get(name).requires)) {
      if (manifests.get(dep)?.version !== pin)
        deny("Install the required signed extension " + dep + " " + pin + " first.");
      visit(dep);
    }
    visiting.delete(name);
    checked.add(name);
  }
  for (const name of manifests.keys()) visit(name);
  for (const entry of manifests.values()) {
    if (!entry.response.length) continue;
    const seen = new Set();
    function include(pin) {
      if (seen.has(pin.name)) return;
      seen.add(pin.name);
      if (
        pin.expires &&
        (!entry.responseExpiry || Date.parse(pin.expires) < Date.parse(entry.responseExpiry))
      )
        entry.responseExpiry = pin.expires;
      for (const dep of Object.keys(pin.requires)) include(manifests.get(dep));
    }
    include(entry);
  }
  return manifests;
}

module.exports = function nodeExtensions({ root, read }) {
  const directory = path.join(root, ".kimepop"),
    file = path.join(directory, "extensions.lock.json");
  let pending;
  function load() {
    if (fs.existsSync(directory) && !fs.lstatSync(directory).isDirectory())
      deny("Unsafe extension directory.");
    if (!fs.existsSync(file)) return { pins: {}, hash: null };
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 8 << 20) deny("Check the extension lock size and file type.");
    const raw = fs.readFileSync(file),
      pins = parse(raw);
    if (Object.keys(pins).length > 64 || Object.keys(pins).some((name) => !id(name))) deny();
    return { pins, hash: digest(raw) };
  }
  function verified() {
    try {
      return verifyPins(load().pins);
    } catch (error) {
      if (error instanceof UserError) throw error;
      deny("The extension lock cannot be verified. Restore its trusted version.");
    }
  }
  function installed() {
    try {
      const { pins } = load();
      try {
        return [...verifyPins(pins).values()];
      } catch {
        return Object.entries(pins).map(([name, p]) => ({
          name,
          version: typeof p?.version === "string" ? p.version.slice(0, 64) : "—",
          sha256: typeof p?.sha256 === "string" && /^[a-f0-9]{64}$/.test(p.sha256) ? p.sha256 : "—",
          untrusted: true,
        }));
      }
    } catch {
      return [{ invalid: true }];
    }
  }
  function removal(pins, d) {
    if (d.recovery === undefined) {
      const item = verifyPins(pins).get(d.name);
      if (!item || item.sha256 !== d.sha256) deny("Review the original extension again.");
      const remaining = { ...pins };
      delete remaining[d.name];
      try {
        verifyPins(remaining);
      } catch {
        deny("Other extensions depend on this version. Remove those first.");
      }
      return { remove: [item], keep: Object.keys(remaining) };
    }
    if (d.recovery !== true || d.name !== undefined || d.sha256 !== undefined)
      deny("Select one recovery operation.");
    // Recover a whole invalid dependency chain together. No unverified
    // metadata is allowed to decide which trusted pins are retained.
    const valid = new Map(),
      keep = new Set(),
      remove = [];
    for (const [name, pin] of Object.entries(pins)) {
      try {
        valid.set(name, verifyPin(name, pin));
      } catch {
        /* invalid pins are explicitly listed for review */
      }
    }
    for (let n = 0; n < valid.size; n++) {
      const before = keep.size;
      for (const [name, item] of valid) {
        if (
          Object.entries(item.requires).every(
            ([dep, version]) => keep.has(dep) && valid.get(dep)?.version === version,
          )
        )
          keep.add(name);
      }
      if (keep.size === before) break;
    }
    for (const [name, pin] of Object.entries(pins)) {
      if (keep.has(name)) continue;
      remove.push({
        name,
        version: typeof pin?.version === "string" && /^v[0-9.]{1,32}$/.test(pin.version) ? pin.version : "—",
        dependent: valid.has(name),
      });
    }
    if (!remove.length) deny("All installed extensions are valid. Refresh the extension list.");
    verifyPins(Object.fromEntries([...keep].map((name) => [name, pins[name]])));
    return { remove, keep: [...keep].sort() };
  }
  function reviewRemoval(d) {
    pending = null;
    const { pins, hash } = load();
    const result = removal(pins, d);
    pending = {
      id: randomUUID(),
      revision: d.revision,
      hash,
      until: Date.now() + 300000,
      name: d.name,
      recovery: d.recovery,
      sha256: d.sha256,
      remove: result.remove.map((p) => p.name),
    };
    return { id: pending.id, ...result };
  }
  function check(d) {
    if (d.confirmed !== true) deny("Confirm the extension change.");
    if (d.action === "addBundle") {
      if (
        !pending?.pins ||
        pending.id !== d.review ||
        pending.revision !== d.revision ||
        pending.until <= Date.now()
      )
        deny("Review the signed extension again.");
      return;
    }
    const { pins, hash } = load();
    if (
      !pending?.remove ||
      pending.id !== d.review ||
      pending.until <= Date.now() ||
      pending.revision !== d.revision ||
      pending.name !== d.name ||
      pending.recovery !== d.recovery ||
      pending.hash !== hash
    )
      deny("Review the exact installed extensions again.");
    const now = removal(pins, pending).remove.map((p) => p.name);
    if (JSON.stringify(now) !== JSON.stringify(pending.remove))
      deny("The affected extensions changed. Review removal again.");
  }
  function inspect({ bundle, revision }) {
    pending = null;
    try {
      const { pins, hash } = load(),
        entry = inspectPacket(bundle);
      if (Object.hasOwn(pins, entry.name) || Object.keys(pins).length >= 64)
        deny("The name is installed or the registry is full.");
      pins[entry.name] = { bundle: structuredClone(bundle), sha256: entry.sha256, version: entry.version };
      const verifiedEntry = verifyPins(pins).get(entry.name);
      if (read().revision !== revision) deny("Reopen the project before reviewing this extension.");
      pending = { id: randomUUID(), hash, pins, revision, until: Date.now() + 300000 };
      return { ...verifiedEntry, id: pending.id };
    } catch (e) {
      if (e instanceof UserError) throw e;
      deny();
    }
  }
  function change(d, signal) {
    check(d);
    const review = pending;
    pending = null;
    let { pins, hash } = load();
    if (d.action === "addBundle") {
      if (hash !== review.hash) deny("The lock changed. Review the bundle again.");
      pins = review.pins;
    } else {
      if (hash !== review.hash) deny("The extension lock changed. Review removal again.");
      for (const name of review.remove) delete pins[name];
    }
    verifyPins(pins);
    const raw = JSON.stringify(pins, null, 2) + "\n";
    if (Buffer.byteLength(raw) > 8 << 20 || signal.aborted || read().revision !== d.revision)
      deny("Reopen the project and verify the lock size.");
    fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    if (!fs.lstatSync(directory).isDirectory()) deny("Unsafe extension directory.");
    const guard = path.join(directory, ".extension-update"),
      tmp = path.join(directory, ".extension-" + randomUUID());
    try {
      fs.writeFileSync(guard, "", { mode: 0o600, flag: "wx" });
    } catch {
      deny("The extension lock is busy. Check for another editor.");
    }
    try {
      fs.writeFileSync(tmp, raw, { mode: 0o600, flag: "wx", flush: true });
      if (load().hash !== hash || signal.aborted) deny("The extension lock changed. Reopen the project.");
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
      fs.rmSync(guard, { force: true });
    }
  }
  function extract({ name, sha256, revision }) {
    const m = verified().get(name);
    if (!m || m.sha256 !== sha256 || read().revision !== revision || !m.fields.length)
      deny("Review the installed field definitions again.");
    return { fields: m.fields };
  }
  function policy() {
    const entries = [...verified().values()].filter((m) => m.response.length);
    const response = [...new Set(entries.flatMap((m) => m.response))];
    const dates = entries.filter((m) => m.responseExpiry).map((m) => Date.parse(m.responseExpiry));
    return { response, until: dates.length ? Math.min(...dates) : null };
  }
  return { installed, inspect, check, change, extract, verify: verified, policy, reviewRemoval };
};

// Reuse the same conservative field subset for independent Go draft copies.
module.exports.fields = fields;

// Read-only discovery uses the same manifest parser, trust roots, signature
// verification, expiry and generator bounds as an installation preview.
module.exports.search = function search(directory, term="") {
  const entries=[],publishers=new Map(),seen=new Set();
  try {
    if(!fs.lstatSync(directory).isDirectory()||term.length>256) deny();
    const files=fs.readdirSync(directory).filter(name=>name.endsWith(".json"));
    if(files.length>256) deny();
    for(const file of files){
      if(/[\x00-\x1f\x7f]/u.test(file)) deny();
      const target=path.join(directory,file);
      if(!fs.lstatSync(target).isFile()) deny();
      const fd=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      let item;
      try {
        const stat=fs.fstatSync(fd);
        if(!stat.isFile()||stat.size>512*1024) deny();
        item=inspectPacket(parse(fs.readFileSync(fd)));
      } finally {fs.closeSync(fd)}
      const {name,version,publisher,description}=item;
      const key=name+"@"+version;
      if(seen.has(key)||publishers.has(name)&&publishers.get(name)!==publisher) deny();
      seen.add(key); publishers.set(name,publisher);
      if([name,version,publisher,description].some(v=>v.toLowerCase().includes(term.toLowerCase())))
        entries.push({name,version,publisher,description,file});
    }
  } catch {
    deny("Check the catalogue directory, signed bundles, versions and trusted publishers.");
  }
  return entries.sort((a,b)=>a.name===b.name ? (version(a.version)>version(b.version)?-1:1) : a.name<b.name?-1:1);
};
