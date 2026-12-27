// An offline Go keyring, owned by one trusted project. The browser sees the
// output of api-key list and relative delivery instructions, never private
// registry contents, signing material, CLI arguments or client files.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { executable } = require("./go-declarations");
const { UserError } = require("../utils/project");

const name = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const grant = /^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const reviewID = /^[a-f0-9]{64}$/;
const hash = (data) => createHash("sha256").update(data).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};
const unsafe = () => fail("Check the private API key directory and owner-only file permissions.");
const changed = () => fail("The service or local registry changed. Refresh API keys and review again.");
const invalid = () => fail("Check the key ID, lifetime and selected permissions.");
const exact = (value, ...fields) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((f) => Object.hasOwn(value, f))
  )
    invalid();
};
const own = (stat) =>
  typeof process.getuid === "function" && stat.uid === process.getuid() && !(stat.mode & 0o077);
function folder(dir, create = false) {
  if (create) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || !own(stat) || dir !== fs.realpathSync(dir)) unsafe();
  return dir;
}
function read(file, limit = 96000) {
  const s = fs.lstatSync(file);
  if (!s.isFile() || !own(s) || s.nlink !== 1 || s.size < 1 || s.size > limit) unsafe();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (
      opened.dev !== s.dev ||
      opened.ino !== s.ino ||
      opened.size !== s.size ||
      opened.nlink !== 1 ||
      !opened.isFile() ||
      !own(opened)
    )
      unsafe();
    const data = Buffer.alloc(s.size);
    if (fs.readSync(fd, data, 0, data.length, 0) !== data.length || fs.fstatSync(fd).size !== data.length)
      unsafe();
    return data;
  } finally {
    fs.closeSync(fd);
  }
}
function json(file) {
  const data = read(file, 64000);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
}
const save = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: "wx", flush: true });
const present = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false });
const child = (parent, file) => folder(path.join(parent, file), true);
function run(binary, dir, args) {
  try {
    return JSON.parse(
      execFileSync(binary, ["api-key", ...args], {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10000,
        maxBuffer: 512 * 1024,
        env: {},
        encoding: "utf8",
      }),
    );
  } catch {
    fail("The Go CLI could not validate this registry. Check the file and installed CLI.");
  }
}
function list(binary, dir, file) {
  const rows = run(binary, dir, ["list", "--input", file]);
  if (!Array.isArray(rows)) unsafe();
  for (const row of rows) {
    exact(row, "id", "expires", "permissions", "signed");
    if (
      typeof row.id !== "string" ||
      !name.test(row.id) ||
      !Number.isSafeInteger(row.expires) ||
      row.expires <= 0 ||
      row.expires > 8640000000000 ||
      typeof row.signed !== "boolean" ||
      !Array.isArray(row.permissions) ||
      !row.permissions.length ||
      row.permissions.length > 128 ||
      row.permissions.some((p) => typeof p !== "string" || !grant.test(p))
    )
      unsafe();
  }
  return rows;
}
function state(ctx) {
  const saved = ctx.read();
  const { design } = saved;
  if (ctx.deployment || design?.runtime !== "go" || design.enterprise || ctx.settings?.oidcStatus?.())
    fail("Open a saved standard Go service without a discovery provider to manage API keys.");
  const dir = fs.realpathSync(ctx.stateDir);
  if (
    dir === ctx.root ||
    dir.startsWith(ctx.root + path.sep) ||
    !own(fs.lstatSync(ctx.stateDir)) ||
    fs.lstatSync(ctx.stateDir).isSymbolicLink()
  )
    unsafe();
  const binary = executable(ctx.root, ctx.cli);
  const base = child(folder(dir), "machine-keys");
  const plans = child(base, "reviews");
  const revisions = child(base, "revisions");
  const seed = path.join(child(base, "import"), "registry.json");
  const editions = fs.readdirSync(revisions);
  const edition = editions.length;
  if (!editions.every((f) => /^[1-9][0-9]*$/.test(f) && Number(f) <= edition)) unsafe();
  let input,
    checksum = "",
    keys = [];
  if (edition) {
    const last = folder(path.join(revisions, String(edition)));
    const manifest = json(path.join(last, "receipt.json"));
    input = path.join(last, "registry.json");
    checksum = hash(read(input));
    if (manifest.edition !== edition || manifest.registry !== checksum) unsafe();
    keys = list(binary, base, input);
    if (hash(read(input)) !== checksum) changed();
  }
  const { routes } = require("./admin").catalogue(ctx.root, design, "/api/v1");
  const names = new Set(design.modules.filter((m) => m.domain !== "iam").map((m) => m.name));
  const grants = [
    ...new Set(
      routes
        .filter(
          (r) =>
            !r.synthetic &&
            names.has(r.module) &&
            grant.test(r.permission) &&
            !r.permission.startsWith("console:"),
        )
        .map((r) => r.permission),
    ),
  ].sort();
  return {
    binary,
    base,
    plans,
    revisions,
    seed,
    input,
    checksum,
    view: {
      revision: saved.revision,
      edition,
      keys,
      grants,
      canImport: !edition && present(seed),
      folder:
        (process.env.KIMEPOP_GUI_HOME ? "$KIMEPOP_GUI_HOME/" : "~/.kimepop/console/") +
        path.basename(dir) +
        "/machine-keys",
    },
  };
}
function review(state, body, planDir) {
  const { view, seed, checksum, binary, base } = state;
  const { revision, edition, operation, id, permissions, minutes, signed } = body;
  if (revision !== view.revision || edition !== view.edition) changed();
  const fields = ["action", "revision", "edition", "operation"];
  let keys,
    source = checksum;
  if (operation === "issue") {
    exact(body, ...fields, "id", "permissions", "minutes", "signed");
    if (
      typeof id !== "string" ||
      !name.test(id) ||
      typeof signed !== "boolean" ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 525600 ||
      !Array.isArray(permissions) ||
      !permissions.length ||
      permissions.length > 128 ||
      new Set(permissions).size !== permissions.length ||
      permissions.some((p) => !view.grants.includes(p))
    )
      invalid();
    if (view.keys.some((k) => k.id.toLowerCase() === id.toLowerCase()))
      fail("That key ID is already in the registry. Choose another ID.");
    keys = [{ id, permissions, signed }];
  } else if (operation === "revoke") {
    exact(body, ...fields, "id");
    keys = view.keys.filter((k) => k.id === id);
    if (keys.length !== 1) changed();
  } else if (operation === "import" && view.canImport) {
    exact(body, ...fields);
    const content = read(seed);
    try {
      source = hash(content);
      const sourceFile = path.join(planDir, "inspection.json");
      save(sourceFile, content);
      try {
        keys = list(binary, base, sourceFile);
      } finally {
        fs.unlinkSync(sourceFile);
      }
    } finally {
      content.fill(0);
    }
    if (!keys.length) fail("This registry contains no API keys.");
  } else invalid();
  return { keys, source };
}
const rejection = Object.freeze({ state: "rejected" });
function receipt(planDir, store, id, plan) {
  const edition = plan.change.edition + 1;
  if (!Number.isSafeInteger(edition) || edition < 1) unsafe();
  if (present(path.join(planDir, "rejected"))) return rejection;
  if (edition > store.view.edition) return null;
  const location = folder(path.join(store.revisions, String(edition)));
  const record = json(path.join(location, "receipt.json"));
  if (record.review !== id) return rejection;
  if (record.edition !== edition || record.registry !== hash(read(path.join(location, "registry.json"))))
    unsafe();
  const { operation, id: key } = plan.change;
  return { state: "saved", review: id, operation, edition, ...(key && { id: key }), count: record.count };
}
function submit(ctx, store, body) {
  exact(body, "action", "review");
  if (typeof body.review !== "string" || !reviewID.test(body.review)) invalid();
  const id = body.review;
  const planDir = folder(path.join(store.plans, id));
  // The confirmation names the exact, randomised preview. A replacement
  // review must never authorize a different ID, grant set or service.
  const raw = read(path.join(planDir, "review.json"), 64000);
  if (hash(raw) !== id) changed();
  const plan = JSON.parse(raw.toString("utf8"));
  if (plan.owner !== hash(ctx.root)) changed();
  const result = receipt(planDir, store, id, plan);
  if (result) return result;
  const { operation, id: key, signed, permissions, minutes } = plan.change;
  const { binary, base, input, view, seed, revisions } = store;
  const edition = view.edition + 1;
  const destination = path.join(revisions, String(edition));
  const staging = path.join(planDir, "output");
  const journal = require("./activity")(ctx.stateDir, ctx.root);
  const event = { id: plan.nonce, description: "API key registry " + operation };
  // A status lookup holds the same exclusive lock. If it wins the race
  // with the original write, the delayed request cannot commit afterwards.
  if (body.action === "check" || present(path.join(planDir, "started")) || Date.now() > plan.expires) {
    save(path.join(planDir, "rejected"), "closed");
    return rejection;
  }
  let reserved = false,
    published = false;
  try {
    save(path.join(planDir, "started"), "submitted");
    const checked = review(store, plan.change, planDir);
    if (checked.source !== plan.source) changed();
    journal.append({ ...event, state: "pending" });
    reserved = true;
    if (operation === "import") {
      const data = read(seed);
      try {
        if (hash(data) !== plan.source) changed();
        fs.mkdirSync(staging, { mode: 0o700 });
        save(path.join(staging, "registry.json"), data);
      } finally {
        data.fill(0);
      }
    } else {
      const args = [operation, key, "--output", staging];
      if (input) args.push("--input", input);
      if (operation === "issue") {
        args.push("--permissions", permissions.join(","), "--ttl", minutes + "m");
        if (signed) args.push("--signed");
      }
      const outcome = run(binary, base, args);
      if (outcome.operation !== operation || outcome.id !== key) unsafe();
    }
    const file = path.join(folder(staging), "registry.json");
    const registry = hash(read(file));
    const keys = list(binary, base, file);
    const expected =
      operation === "import" ? checked.keys.length : view.keys.length + (operation === "issue" ? 1 : -1);
    if (keys.length !== expected || keys.some((row) => row.id === key) !== (operation === "issue")) unsafe();
    if (operation === "issue") read(path.join(staging, "client.json"), 4096).fill(0);
    const next = state(ctx);
    if (
      next.view.revision !== view.revision ||
      next.view.edition !== view.edition ||
      next.checksum !== store.checksum ||
      hash(read(file)) !== registry
    )
      changed();
    save(
      path.join(staging, "receipt.json"),
      JSON.stringify({
        review: id,
        edition,
        operation,
        registry,
        count: keys.length,
        at: new Date().toISOString(),
      }),
    );
    // One atomic publication for the registry, optional client and receipt.
    fs.renameSync(staging, destination);
    published = true;
  } catch {
    if (!published) {
      save(path.join(planDir, "rejected"), "closed");
      if (present(staging)) fs.rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    if (reserved)
      journal.append({
        ...event,
        state: published ? "complete" : "failed",
        ...(published && { status: 200 }),
      });
  }
  return receipt(planDir, state(ctx), id, plan);
}

module.exports = async function apiKeyOperator(ctx, body) {
  try {
    if (body.action === "list") {
      exact(body, "action");
      return state(ctx).view;
    }
    if (body.action === "review") {
      const store = state(ctx);
      const nonce = randomUUID();
      const dir = child(store.plans, nonce);
      try {
        const { keys, source } = review(store, body, dir);
        const expires = Date.now() + 5 * 60 * 1000;
        const plan = JSON.stringify({ nonce, owner: hash(ctx.root), expires, source, change: body });
        const id = hash(plan);
        save(path.join(dir, "review.json"), plan);
        fs.renameSync(dir, path.join(store.plans, id));
        return { review: id, expires, operation: body.operation, edition: body.edition + 1, keys };
      } catch (error) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw error;
      }
    }
    if (body.action !== "apply" && body.action !== "check") invalid();
    return await require("./operation-backups").exclusive(ctx.stateDir, () => submit(ctx, state(ctx), body));
  } catch (error) {
    if (error instanceof UserError) throw error;
    unsafe();
  }
};
